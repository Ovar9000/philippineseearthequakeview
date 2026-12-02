<!--
	QuakeMap: MapLibre draws the basemap, deck.gl draws the earthquakes on top.

	Why two libraries?
	- MapLibre is a fast map engine (pan/zoom/tilt, labels, terrain shading).
	- deck.gl is a GPU layer engine. It handles thousands of points at 60 fps and,
	  importantly for us, can place a point *below* the ground (negative z).

	deck.gl runs as an overlay (interleaved: false), i.e. its own canvas on top of
	the map. That is what lets quakes 600 km down stay visible "through" the map
	when the camera is tilted, like an X-ray of the ground.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import 'maplibre-gl/dist/maplibre-gl.css';
	// MapLibre parses tiles in a Web Worker. Vite's dependency bundling breaks the
	// library's own worker lookup, so hand it the worker file's URL explicitly.
	import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
	import type { Map as MlMap, MapMouseEvent } from 'maplibre-gl';
	import type { MapboxOverlay } from '@deck.gl/mapbox';
	import type { Layer, PickingInfo } from '@deck.gl/core';
	import {
		BIG_MAG,
		densityScale,
		magClass,
		magRadius,
		MAX_BOUNDS,
		PH_BOUNDS,
		PH_FIT,
		prettyRegion,
		zoomScale
	} from '#lib/quakes/region.js';
	import { swathPolygon, type LonLat, type Section } from '#lib/quakes/section.js';
	import type { MapView, Quake } from '#lib/quakes/types.js';
	import type { FaultFile, FaultLine } from '#lib/geology/types.js';
	import { mapStyle } from './style.js';

	interface Props {
		quakes: Quake[];
		view: MapView;
		selectedId: string | null;
		/** Quake highlighted from elsewhere (e.g. hovering it in the cross-section chart). */
		hoveredId?: string | null;
		/** Active cross-section, drawn as a line + swath. */
		section?: Section | null;
		/** Ids of quakes inside the section's swath; everything else is dimmed. */
		inSection?: Set<string> | null;
		/** When true, the next two map clicks define a new section line. */
		drawing?: boolean;
		/** Show active faults and trenches. */
		showFaults?: boolean;
		/** Vertical exaggeration applied to depth in the tilted view. */
		exaggeration?: number;
		/**
		 * Time filter, in ms. Quakes outside `range` are hidden on the GPU, so moving the
		 * time slider never re-sends the points. `origin` is where filter values start
		 * counting (see `minutes` below).
		 */
		time: { origin: number; range: [number, number] };
		/**
		 * Playback: show only the quakes of the last `trail` ms before `t`, fading out with
		 * age, and ring each new arrival. Null when not playing.
		 */
		play?: { t: number; trail: number } | null;
		/**
		 * Drone shot: the camera circles slowly around the islands. Any drag, pinch, wheel
		 * or key on the map hands control back and sets this to false.
		 */
		orbiting?: boolean;
		/**
		 * Dive: the camera drops to just above the ground and looks sideways into it, with
		 * the surface turned see-through, so the quakes hang below like a wall of points.
		 */
		diving?: boolean;
		onselect: (id: string | null) => void;
		ondraw?: (a: LonLat, b: LonLat) => void;
	}

	let {
		quakes,
		view,
		selectedId,
		hoveredId = null,
		section = null,
		inSection = null,
		drawing = false,
		showFaults = true,
		exaggeration = 2,
		time,
		play = null,
		orbiting = $bindable(false),
		diving = false,
		onselect,
		ondraw
	}: Props = $props();

	/** Sea colour (style.ts ABYSS), as a "surface ring" so overlapping dots stay separable. */
	const SURFACE: [number, number, number] = [14, 15, 18];
	const INK: [number, number, number] = [236, 235, 230];
	/** UI accent (chalk), kept neutral so magnitude colours are the only colour. */
	const ACCENT: [number, number, number] = [228, 225, 216];
	/** Depth scaffold colour: a warm grey, like pencil lines on a chart. */
	const GRID: [number, number, number] = [190, 187, 178];
	/** Fewer quakes than this get a thin dark outline; more, and outlines turn to noise. */
	const OUTLINE_MAX = 800;
	/** How far down the section "curtain" reaches in the depth view, km. */
	const CURTAIN_KM = 700;
	/**
	 * Reference planes in the underground view: the two depth-class boundaries
	 * (70 km, 300 km) and a floor just below the deepest Philippine quakes.
	 */
	const DEPTH_PLANES = [70, 300, 650];
	const FONT = '"Archivo Variable", system-ui, sans-serif';

	let container: HTMLDivElement;
	// Plain (non-reactive) handles: these are big imperative objects, never wrap them in $state.
	let map: MlMap | undefined;
	let overlay: MapboxOverlay | undefined;
	let layerKit: typeof import('@deck.gl/layers') | undefined;
	/** GPU time filter, shared by the layers that draw quakes. Created once deck.gl loads. */
	let timeFilter: import('@deck.gl/core').LayerExtension[] = [];
	let ready = $state(false);
	let zoom = $state(5);
	let geology = $state.raw<FaultFile | null>(null);

	// While drawing: the first clicked point, and where the pointer is now.
	let drawStart = $state<LonLat | null>(null);
	let drawCursor = $state<LonLat | null>(null);

	// Draw order, computed once per data change: small quakes first, big ones on top,
	// so the strongest shaking is never buried. Keeping this array stable means deck.gl
	// doesn't re-upload the points to the GPU on every pointer move.
	const sorted = $derived([...quakes].sort((a, b) => a.mag - b.mag));
	/** The strongest quakes, which get a light ring (their colour is the darkest). */
	const big = $derived(sorted.filter((q) => q.mag >= BIG_MAG));
	/** Look up quakes by id, for the highlight layer. */
	const byId = $derived(new Map(quakes.map((q) => [q.id, q])));
	/** In time order, to find the quakes that just "arrived" during playback by binary search. */
	const byTime = $derived([...quakes].sort((a, b) => a.time - b.time));

	/**
	 * Filter values are minutes since `time.origin` (the start of the loaded window).
	 * The GPU compares them as 32-bit floats; minutes since 1900 would lose precision,
	 * minutes since the window start stay exact enough even for 125 years.
	 */
	const minutes = (ms: number) => (ms - time.origin) / 60_000;

	/** Index of the first quake at or after `t` in `byTime`. */
	function firstAtOrAfter(t: number): number {
		let lo = 0;
		let hi = byTime.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (byTime[mid].time < t) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	}

	const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
	/** Until this time (performance.now), a planned camera move runs and the orbit waits. */
	let cameraBusyUntil = 0;
	/** Run a camera move's duration through the orbit's pause, and return it. */
	function cameraMove(ms: number): number {
		const duration = reducedMotion() ? 0 : ms;
		cameraBusyUntil = performance.now() + duration;
		return duration;
	}

	/**
	 * Camera for each view: flat for the surface; for the underground, tilted and looking
	 * north along the Philippine Trench, so the plate sinking westward under the islands
	 * is seen in profile.
	 */
	const CAMERA = {
		map: { pitch: 0, bearing: 0 },
		depth: { pitch: 60, bearing: 0 }
	} as const;
	/**
	 * The dive: the camera sinks below the surface, among the quakes, looking north from
	 * under Mindanao so the westward-sinking plate is seen side on.
	 *
	 * MapLibre keeps its own camera at or above sea level, so only deck.gl's camera goes
	 * down: it is lowered by DIVE_DEPTH_M (deck.gl's viewState `position`) while the
	 * basemap fades out, and deck.gl draws the coastline, faults and trenches overhead
	 * as the "ceiling". MapLibre's camera still takes the drags, pinches and orbit, and
	 * deck.gl follows it, just lower down.
	 */
	const DIVE = { pitch: 78, bearing: 0 } as const;
	/** How far the camera sinks, in deck.gl metres (depth is drawn 2×, so ~350 km true). */
	const DIVE_DEPTH_M = 700_000;
	/**
	 * Extra upward tilt for deck.gl's camera once fully down (degrees past MapLibre's pitch),
	 * so the coastline overhead comes into view. MapLibre stops at 85°; with the basemap
	 * hidden, deck.gl's camera can look up past the horizon.
	 */
	const DIVE_LOOK_UP = 14;
	/** How long the descent (and the climb back) takes. */
	const DIVE_MS = 2200;
	const DIVE_CENTER: [number, number] = [124, 9];
	/** Dive zoom on a desktop-width map (about 1000 px clear of the panels). */
	const DIVE_ZOOM = 5.35;
	/** Orbit speed: one full turn every 80 seconds, slow enough to read the map as it turns. */
	const ORBIT_DEG_PER_MS = 360 / 80_000;
	/** Orbiting the flat map, tilt it at least this much so the turn shows depth. */
	const ORBIT_MIN_PITCH = 45;

	/**
	 * What the camera frames. Tilted, things underground appear lower on screen, like
	 * ground nearer the camera, so the frame reaches south of the islands to leave room
	 * for the quakes hanging beneath them.
	 */
	function frameBounds(
		base: [[number, number], [number, number]]
	): [[number, number], [number, number]] {
		if (view !== 'depth' || diving) return base;
		const [[w, s], [e, n]] = base;
		return [
			[w, s - (n - s) * 0.6],
			[e, n]
		];
	}

	/**
	 * Keep the archipelago clear of the floating panels: the rail on the left on wider
	 * screens, the top sheet on phones (the 40rem breakpoint in +page.svelte).
	 */
	function framePadding() {
		const phone = innerWidth <= 640;
		/** The timeline dock along the bottom (about 7.6rem), plus a margin. */
		const dock = 135;
		return {
			top: phone ? Math.round(innerHeight * 0.42) : 24,
			right: phone ? 16 : 48,
			bottom: dock + (!phone && section ? 320 : 16),
			left: phone ? 16 : 380
		};
	}

	onMount(() => {
		let disposed = false;

		(async () => {
			// Load the heavy WebGL libraries only in the browser, after first paint.
			const [
				{ Map, NavigationControl, AttributionControl, setWorkerUrl },
				{ MapboxOverlay },
				layers,
				{ DataFilterExtension }
			] = await Promise.all([
				import('maplibre-gl'),
				import('@deck.gl/mapbox'),
				import('@deck.gl/layers'),
				import('@deck.gl/extensions')
			]);
			if (disposed) return;
			setWorkerUrl(workerUrl);
			layerKit = layers;
			timeFilter = [new DataFilterExtension({ filterSize: 1 })];

			map = new Map({
				container,
				style: mapStyle,
				bounds: frameBounds(PH_FIT),
				fitBoundsOptions: { padding: framePadding(), ...CAMERA[view] },
				maxBounds: MAX_BOUNDS,
				maxPitch: 85,
				attributionControl: false,
				// 'linear': a sideways drag turns the map the same way anywhere on screen.
				// The default 'circular' turns it like a wheel around the centre, which
				// spins fast and flips direction above vs below the centre.
				dragRotate: { around: 'center', movement: 'linear' }
			});
			// Half MapLibre's default zoom speed for mouse wheels and trackpads: at country
			// scale one notch was jumping a whole region in or out.
			map.scrollZoom.setWheelZoomRate(1 / 900);
			map.scrollZoom.setZoomRate(1 / 200);
			map.addControl(new NavigationControl({ visualizePitch: true }), 'bottom-right');
			map.addControl(new AttributionControl({ compact: true }), 'bottom-right');
			map.on('zoom', () => (zoom = map?.getZoom() ?? zoom));

			overlay = new MapboxOverlay({
				interleaved: false,
				pickingRadius: 6, // hit target bigger than the mark
				layers: [],
				onClick: (info: PickingInfo) => {
					if (!info.object && !drawing) onselect(null);
				},
				getTooltip: tooltip
			});
			map.addControl(overlay);
			// During a dive deck.gl's camera sits below MapLibre's. Registered after the
			// overlay's own 'render' handler, which copies MapLibre's camera, so it wins.
			map.on('render', syncDeckCamera);
			map.on('click', onMapClick);
			map.on('mousemove', (e: MapMouseEvent) => {
				if (drawing && drawStart) drawCursor = [e.lngLat.lng, e.lngLat.lat];
			});
			map.on('load', () => (ready = true));
			// The compact attribution unfolds itself once the tile sources report their
			// credits; fold it back behind its (i) button so it doesn't sit across the map.
			map.once('idle', () =>
				container
					.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show')
					?.classList.remove('maplibregl-compact-show')
			);
		})();

		// Faults are a small static file (see scripts/build-geology.ts); the map works without them.
		fetch('/geology/faults.json')
			.then((r) => (r.ok ? (r.json() as Promise<FaultFile>) : null))
			.then((g) => {
				if (!disposed) geology = g;
			})
			.catch(() => {});

		return () => {
			disposed = true;
			map?.remove();
		};
	});

	/** How far below MapLibre's camera deck.gl's camera is, metres; animated by the dive. */
	let sunk = 0;

	/** Copy MapLibre's camera to deck.gl, lowered by `sunk`. At 0 the overlay's own copy stands. */
	function syncDeckCamera() {
		if (!map || !overlay || sunk === 0) return;
		const deck = (overlay as unknown as { _deck?: { setProps(p: object): void } })._deck;
		const { lng, lat } = map.getCenter();
		deck?.setProps({
			viewState: {
				longitude: lng,
				latitude: lat,
				zoom: map.getZoom(),
				bearing: map.getBearing(),
				pitch: map.getPitch() + DIVE_LOOK_UP * (sunk / DIVE_DEPTH_M),
				padding: map.getPadding(),
				position: [0, 0, -sunk]
			}
		});
	}

	/** Two clicks make a section: the first sets A, the second sets B. */
	function onMapClick(e: MapMouseEvent) {
		if (!drawing) return;
		const point: LonLat = [e.lngLat.lng, e.lngLat.lat];
		if (!drawStart) {
			drawStart = point;
			drawCursor = point;
			return;
		}
		const a = drawStart;
		drawStart = null;
		drawCursor = null;
		ondraw?.(a, point);
	}

	// Leaving draw mode (finished or cancelled) clears any half-drawn line,
	// and the cursor shows a crosshair while drawing.
	$effect(() => {
		const active = drawing;
		if (!active) {
			drawStart = null;
			drawCursor = null;
		}
		if (ready && map) map.getCanvas().style.cursor = active ? 'crosshair' : '';
	});

	// Push fresh layers to deck.gl whenever anything they depend on changes.
	$effect(() => {
		const layers = buildLayers();
		if (ready && overlay) overlay.setProps({ layers });
	});

	// Reframe the camera when the view or the section changes:
	// tilted underground, flat on the surface; the whole section if there is one,
	// otherwise the whole archipelago.
	$effect(() => {
		const camera = diving ? DIVE : CAMERA[view];
		const s = section;
		if (!ready || !map) return;
		if (diving && !s) {
			// Zoom out on narrower screens, one level per halving of the clear width.
			const pad = framePadding();
			const clear = Math.max(innerWidth - pad.left - pad.right, 200);
			map.easeTo({
				...camera,
				center: DIVE_CENTER,
				zoom: Math.max(4, DIVE_ZOOM + Math.log2(clear / 1000)),
				// Shift the centre clear of the panels (padding would stick to the camera).
				offset: [(pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2],
				duration: cameraMove(DIVE_MS)
			});
			return;
		}
		const bounds: [[number, number], [number, number]] = s
			? [
					[Math.min(s.a[0], s.b[0]) - 1, Math.min(s.a[1], s.b[1]) - 1.5],
					[Math.max(s.a[0], s.b[0]) + 1, Math.max(s.a[1], s.b[1]) + 1.5]
				]
			: PH_FIT;
		map.fitBounds(frameBounds(bounds), {
			...camera,
			padding: framePadding(),
			duration: cameraMove(1100)
		});
	});

	// Diving: sink deck.gl's camera (eased, alongside MapLibre's own camera move) and fade
	// the basemap out, since it can't be drawn from below.
	$effect(() => {
		const target = diving ? DIVE_DEPTH_M : 0;
		if (!ready || !map) return;
		const m = map;
		m.getCanvas().style.opacity = diving ? '0' : '1';
		const from = sunk;
		const duration = reducedMotion() ? 0 : DIVE_MS;
		const start = performance.now();
		let frame = 0;
		const step = (now: number) => {
			const k = duration ? Math.min((now - start) / duration, 1) : 1;
			const eased = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
			sunk = from + (target - from) * eased;
			if (k < 1) {
				syncDeckCamera();
				frame = requestAnimationFrame(step);
			} else {
				// Back at the surface the overlay's own camera copy takes over on the next render.
				syncDeckCamera();
				m.triggerRepaint();
			}
		};
		frame = requestAnimationFrame(step);
		return () => cancelAnimationFrame(frame);
	});

	// Orbit: turn the camera a little every frame. Frames are skipped while a planned camera
	// move (reframing, a dive) is still running, so the two never fight.
	$effect(() => {
		if (!ready || !map || !orbiting) return;
		const m = map;
		if (m.getPitch() < ORBIT_MIN_PITCH)
			m.easeTo({ pitch: ORBIT_MIN_PITCH, duration: cameraMove(900) });
		let frame = 0;
		let last = performance.now();
		const step = (now: number) => {
			// Clamp the step so a background tab doesn't jump the camera when it comes back.
			const dt = Math.min(now - last, 50);
			last = now;
			if (now >= cameraBusyUntil) m.setBearing(m.getBearing() + dt * ORBIT_DEG_PER_MS);
			frame = requestAnimationFrame(step);
		};
		frame = requestAnimationFrame(step);
		// Any hands-on input stops the drone shot.
		const stop = () => (orbiting = false);
		const el = m.getCanvasContainer();
		const events = ['pointerdown', 'wheel', 'keydown'] as const;
		for (const e of events) el.addEventListener(e, stop, { passive: true });
		return () => {
			cancelAnimationFrame(frame);
			for (const e of events) el.removeEventListener(e, stop);
		};
	});

	/** A horizontal rectangle around the quake box at a given depth. */
	function plane(z: number): [number, number, number][] {
		const { minLon: w, maxLon: e, minLat: s, maxLat: n } = PH_BOUNDS;
		return [
			[w, s, z],
			[e, s, z],
			[e, n, z],
			[w, n, z],
			[w, s, z]
		];
	}

	function buildLayers(): Layer[] {
		// Read every reactive input up front so the effect above tracks them.
		const data = sorted;
		const strong = big;
		const under = diving;
		const tilted = view === 'depth';
		const exag = exaggeration;
		const selected = selectedId;
		const hovered = hoveredId;
		const active = section;
		const inside = inSection;
		const start = drawStart;
		const cursor = drawCursor;
		const lookup = byId;
		const geo = showFaults ? geology : null;
		const origin = time.origin;
		const range = time.range;
		const playing = play;
		const sizeScale = densityScale(data.length) * zoomScale(zoom);
		const dense = data.length > OUTLINE_MAX;
		if (!layerKit) return [];
		const { ScatterplotLayer, LineLayer, PathLayer, PolygonLayer, TextLayer } = layerKit;

		// Time filtering happens on the GPU: only these two small ranges change while the
		// slider moves or playback runs. During playback the window trails the playhead,
		// and quakes fade out (dimmer and smaller) over the older half of the window.
		const timeProps = {
			extensions: timeFilter,
			getFilterValue: (q: Quake) => minutes(q.time),
			filterRange: (playing
				? [minutes(playing.t - playing.trail), minutes(playing.t)]
				: [minutes(range[0]), minutes(range[1])]) as [number, number],
			filterSoftRange: playing
				? ([minutes(playing.t - playing.trail * 0.55), minutes(playing.t)] as [number, number])
				: null,
			filterTransformSize: true,
			filterTransformColor: true
		};

		// deck.gl works in metres; depth is km below the surface, so z is negative.
		const zOf = (depthKm: number) => (tilted ? -depthKm * 1000 * exag : 0);
		const layers: Layer[] = [];

		if (tilted) {
			// The underground "volume": reference planes at the depth-class boundaries,
			// tied together by corner posts, so depth reads as a place, not just a number.
			const { minLon: w, maxLon: e, minLat: s, maxLat: n } = PH_BOUNDS;
			const floor = zOf(DEPTH_PLANES[DEPTH_PLANES.length - 1]);
			layers.push(
				new PathLayer<[number, number, number][]>({
					id: 'depth-planes',
					data: DEPTH_PLANES.map((d) => plane(zOf(d))),
					getPath: (p) => p,
					getColor: [...GRID, under ? 120 : 70],
					getWidth: 1,
					widthUnits: 'pixels',
					updateTriggers: { getPath: exag, getColor: under }
				}),
				new PathLayer<[number, number, number][]>({
					id: 'depth-posts',
					data: [
						[w, s],
						[e, s],
						[e, n],
						[w, n]
					].map(([lon, lat]) => [
						[lon, lat, 0],
						[lon, lat, floor]
					]),
					getPath: (p) => p,
					getColor: [...GRID, 55],
					getWidth: 1,
					widthUnits: 'pixels',
					updateTriggers: { getPath: exag }
				}),
				new TextLayer<number>({
					id: 'depth-plane-labels',
					data: DEPTH_PLANES,
					getPosition: (d) => [w, s, zOf(d)],
					getText: (d) => `${d} km`,
					getSize: 11,
					getColor: [...GRID, 200],
					getTextAnchor: 'end',
					getPixelOffset: [-8, 0],
					fontFamily: FONT,
					updateTriggers: { getPosition: exag }
				})
			);
		}

		if (under) {
			// The ceiling: with the basemap gone, deck.gl draws the surface itself, as the
			// coastline and the edge of the quake box, so you can tell where you are.
			layers.push(
				new PathLayer<[number, number, number][]>({
					id: 'surface-edge',
					data: [plane(0)],
					getPath: (p) => p,
					getColor: [...GRID, 150],
					getWidth: 1,
					widthUnits: 'pixels'
				}),
				new TextLayer<number>({
					id: 'surface-label',
					data: [0],
					getPosition: () => [PH_BOUNDS.minLon, PH_BOUNDS.minLat, 0],
					getText: () => 'Surface',
					getSize: 11,
					getColor: [...GRID, 220],
					getTextAnchor: 'end',
					getPixelOffset: [-8, 0],
					fontFamily: FONT
				})
			);
			if (geology?.coast)
				layers.push(
					new PathLayer<[number, number][]>({
						id: 'coast',
						data: geology.coast,
						getPath: (p) => p,
						getColor: [...INK, 120],
						getWidth: 1,
						widthUnits: 'pixels'
					})
				);
		}

		if (geo) {
			layers.push(
				new PathLayer<FaultLine>({
					id: 'faults',
					data: geo.faults,
					pickable: !drawing,
					getPath: (f) => f.path,
					getColor: [200, 196, 186, 95],
					getWidth: 1.2,
					widthUnits: 'pixels',
					widthMinPixels: 1
				}),
				new PathLayer<FaultLine>({
					id: 'trenches',
					data: geo.trenches,
					pickable: !drawing,
					getPath: (f) => f.path,
					getColor: [232, 229, 220, 125],
					getWidth: 1.8,
					widthUnits: 'pixels'
				}),
				new TextLayer<{ name: string; at: [number, number] }>({
					id: 'trench-labels',
					data: geo.labels,
					getPosition: (l) => l.at,
					getText: (l) => l.name,
					getSize: 12,
					getColor: [236, 235, 230, 210],
					getTextAnchor: 'start',
					getPixelOffset: [10, 0],
					fontFamily: FONT,
					fontWeight: 600,
					outlineWidth: 3,
					outlineColor: [...SURFACE, 230],
					fontSettings: { sdf: true }
				})
			);
		}

		if (active) {
			layers.push(
				new PolygonLayer<LonLat[]>({
					id: 'section-swath',
					data: [swathPolygon(active)],
					getPolygon: (p) => p,
					filled: true,
					stroked: true,
					getFillColor: [...ACCENT, 22],
					getLineColor: [...ACCENT, 120],
					getLineWidth: 1,
					lineWidthUnits: 'pixels'
				}),
				new PathLayer<LonLat[]>({
					id: 'section-line',
					data: [[active.a, active.b]],
					getPath: (p) => p,
					getColor: [...ACCENT, 240],
					getWidth: 2,
					widthUnits: 'pixels'
				})
			);
			if (tilted) {
				// Outline of the vertical slice beneath the line: down at A, along the bottom, up at B.
				const bottom = zOf(CURTAIN_KM);
				layers.push(
					new PathLayer<[number, number, number][]>({
						id: 'section-curtain',
						data: [
							[
								[...active.a, 0],
								[...active.a, bottom],
								[...active.b, bottom],
								[...active.b, 0]
							]
						],
						getPath: (p) => p,
						getColor: [...ACCENT, 110],
						getWidth: 1,
						widthUnits: 'pixels'
					})
				);
			}
			layers.push(
				new TextLayer<{ label: string; at: LonLat }>({
					id: 'section-labels',
					data: [
						{ label: 'A', at: active.a },
						{ label: 'B', at: active.b }
					],
					getPosition: (d) => d.at,
					getText: (d) => d.label,
					getSize: 13,
					getColor: [...SURFACE, 255],
					fontFamily: FONT,
					fontWeight: 700,
					background: true,
					getBackgroundColor: [...ACCENT, 255],
					backgroundPadding: [6, 3],
					backgroundBorderRadius: 4
				})
			);
		}

		if (tilted && !under) {
			// Faint "drop lines" tie each underground quake to its spot on the surface.
			// Not when diving: from below, thousands of them read as a haze.
			layers.push(
				new LineLayer<Quake>({
					id: 'drop-lines',
					data,
					getSourcePosition: (q) => [q.lon, q.lat, 0],
					getTargetPosition: (q) => [q.lon, q.lat, zOf(q.depth)],
					getColor: (q) => [...GRID, !inside || inside.has(q.id) ? (dense ? 14 : 30) : 8],
					getWidth: 1,
					widthUnits: 'pixels',
					...timeProps,
					updateTriggers: {
						getTargetPosition: [tilted, exag],
						getColor: [inside, dense],
						getFilterValue: origin
					}
				})
			);
		}

		layers.push(
			new ScatterplotLayer<Quake>({
				id: 'quakes',
				data,
				pickable: !drawing,
				billboard: tilted, // face the camera when tilted, lie flat on the map otherwise
				// When thousands of quakes overlap, outlines turn into noise. Drop them and let
				// semi-transparent dots build up brightness where quakes cluster.
				stroked: !dense,
				...timeProps,
				radiusUnits: 'pixels',
				lineWidthUnits: 'pixels',
				// Applied on the GPU: changing it doesn't recompute any per-quake values.
				radiusScale: sizeScale,
				getPosition: (q) => [q.lon, q.lat, zOf(q.depth)],
				getRadius: (q) => magRadius(q.mag),
				getFillColor: (q) => {
					const [r, g, b] = magClass(q.mag).rgb;
					// Outside the active cross-section, fade quakes back so the slice stands out.
					const dim = inside && !inside.has(q.id);
					return [r, g, b, dim ? 40 : dense ? 150 : 235];
				},
				getLineColor: (q) => (inside && !inside.has(q.id) ? [...SURFACE, 60] : [...SURFACE, 230]),
				getLineWidth: 1,
				onClick: (info) => {
					if (info.object) onselect(info.object.id);
					return true;
				},
				updateTriggers: {
					getPosition: [tilted, exag],
					getFillColor: [inside, dense],
					getLineColor: inside,
					getFilterValue: origin
				}
			})
		);

		// A light ring around each M6+: the strongest quakes are the darkest colour, and the ring
		// keeps them from sinking into the land. Few enough that it costs nothing.
		layers.push(
			new ScatterplotLayer<Quake>({
				id: 'big-rings',
				data: strong,
				billboard: tilted,
				filled: false,
				stroked: true,
				...timeProps,
				radiusUnits: 'pixels',
				lineWidthUnits: 'pixels',
				radiusScale: sizeScale,
				getPosition: (q) => [q.lon, q.lat, zOf(q.depth)],
				getRadius: (q) => magRadius(q.mag) + 1.6 / sizeScale,
				getLineColor: (q) => [...INK, inside && !inside.has(q.id) ? 40 : 190],
				getLineWidth: 1,
				updateTriggers: {
					getPosition: [tilted, exag],
					getRadius: sizeScale,
					getLineColor: inside,
					getFilterValue: origin
				}
			})
		);

		if (playing && !reducedMotion()) {
			// Arrivals: each quake the playhead has just passed gets a ring that expands and
			// fades, so new activity catches the eye. Found by binary search in the
			// time-sorted list, so it's a handful of points per frame, not the whole set.
			const ripple = Math.max(playing.trail * 0.2, 1);
			const arrived = byTime.slice(firstAtOrAfter(playing.t - ripple), firstAtOrAfter(playing.t));
			const age = (q: Quake) => Math.min(1, Math.max(0, (playing.t - q.time) / ripple));
			layers.push(
				new ScatterplotLayer<Quake>({
					id: 'arrivals',
					data: arrived,
					billboard: tilted,
					filled: false,
					stroked: true,
					radiusUnits: 'pixels',
					lineWidthUnits: 'pixels',
					getPosition: (q) => [q.lon, q.lat, zOf(q.depth)],
					getRadius: (q) => magRadius(q.mag) * sizeScale + 2 + age(q) * (6 + q.mag * 2.5),
					getLineColor: (q) => [...magClass(q.mag).rgb, Math.round(230 * (1 - age(q)))],
					getLineWidth: 1.5,
					updateTriggers: {
						getPosition: [tilted, exag],
						getRadius: [playing.t, sizeScale],
						getLineColor: playing.t
					}
				})
			);
		}

		// Selected / hovered quakes get a ring in a separate tiny layer. Putting the
		// ring into the main layer would make deck.gl recompute colours for every quake
		// (tens of thousands) on each hover; this way only one or two points change.
		const highlighted = [selected, hovered]
			.map((id) => (id ? lookup.get(id) : undefined))
			.filter((q): q is Quake => !!q);
		if (highlighted.length > 0) {
			layers.push(
				new ScatterplotLayer<Quake>({
					id: 'highlight',
					data: highlighted,
					billboard: tilted,
					filled: false,
					stroked: true,
					radiusUnits: 'pixels',
					lineWidthUnits: 'pixels',
					getPosition: (q) => [q.lon, q.lat, zOf(q.depth)],
					getRadius: (q) => magRadius(q.mag) * sizeScale + 3,
					getLineColor: [...INK, 255],
					getLineWidth: (q) => (q.id === selected ? 2 : 1.5),
					updateTriggers: {
						getPosition: [tilted, exag],
						getRadius: sizeScale,
						getLineWidth: selected
					}
				})
			);
		}

		if (start && cursor) {
			// Rubber-band line while the user picks point B.
			layers.push(
				new LineLayer<null>({
					id: 'draw-line',
					data: [null],
					getSourcePosition: () => start,
					getTargetPosition: () => cursor,
					getColor: [...ACCENT, 220],
					getWidth: 2,
					widthUnits: 'pixels',
					updateTriggers: { getTargetPosition: cursor }
				}),
				new ScatterplotLayer<LonLat>({
					id: 'draw-start',
					data: [start],
					getPosition: (p) => p,
					getRadius: 5,
					radiusUnits: 'pixels',
					getFillColor: [...ACCENT, 255]
				})
			);
		}

		return layers;
	}

	const TOOLTIP_STYLE = {
		background: 'rgba(19, 20, 23, 0.96)',
		color: '#ecebe6',
		font: '13px/1.45 "Archivo Variable", system-ui, sans-serif',
		padding: '7px 10px',
		borderRadius: '8px',
		border: '1px solid rgba(255, 255, 255, 0.12)',
		maxWidth: '16rem'
	};

	const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

	function tooltip({ object, layer }: PickingInfo) {
		if (!object) return null;
		if (layer?.id === 'quakes') {
			const q = object as Quake;
			return {
				html: `<strong>M${q.mag.toFixed(1)}</strong>, ${q.depth.toFixed(0)} km deep<br>${escapeHtml(prettyRegion(q.region))}`,
				style: TOOLTIP_STYLE
			};
		}
		if (layer?.id === 'faults' || layer?.id === 'trenches') {
			const f = object as FaultLine;
			const name = f.name || (layer.id === 'trenches' ? 'Subduction trench' : 'Unnamed fault');
			return {
				html: `<strong>${escapeHtml(name)}</strong>${f.slip ? `<br>${escapeHtml(f.slip)}` : ''}`,
				style: TOOLTIP_STYLE
			};
		}
		return null;
	}

	/** Centre the camera on one quake (used when a quake is selected from a list or chart). */
	export function focus(q: Quake) {
		if (!map) return;
		// In the underground view the dot hangs far below its surface point, so zooming in
		// would push it off-screen. Only pan there; zoom in on the flat map.
		const zoom = view === 'depth' ? map.getZoom() : Math.max(map.getZoom(), 6.5);
		map.easeTo({ center: [q.lon, q.lat], zoom, duration: cameraMove(800) });
	}
</script>

<div
	class="map"
	bind:this={container}
	role="region"
	aria-label="Map of earthquakes in the Philippines"
></div>

<style>
	.map {
		position: absolute;
		inset: 0;
		background: #0e0f12;
		/* deck.gl draws into MapLibre's control container (z-index 2). Without its own
		   stacking context, that would put the quake dots above the page's panels. */
		isolation: isolate;
	}
	/* The basemap fades out as the camera dives below it, and back in on the way up. */
	.map :global(.maplibregl-canvas) {
		transition: opacity 1.4s ease;
	}
	@media (prefers-reduced-motion: reduce) {
		.map :global(.maplibregl-canvas) {
			transition: none;
		}
	}
</style>
