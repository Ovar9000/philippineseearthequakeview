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
		MAX_BOUNDS_COMPACT,
		PH_BOUNDS,
		PH_FIT,
		prettyRegion,
		zoomScale
	} from '#lib/quakes/region.js';
	import { swathPolygon, type LonLat, type Section } from '#lib/quakes/section.js';
	import type { Quake } from '#lib/quakes/types.js';
	import type { FaultFile, FaultLine, Volcano } from '#lib/geology/types.js';
	import { mapStyle } from './style.js';

	interface Props {
		quakes: Quake[];
		selectedId: string | null;
		/** Quake highlighted from elsewhere (e.g. hovering it in the cross-section chart). */
		hoveredId?: string | null;
		/** Notable earthquake currently spotlighted during timeline playback. */
		spotlightQuake?: Quake | null;
		/** Active cross-section, drawn as a line + swath. */
		section?: Section | null;
		/** Ids of quakes inside the section's swath; everything else is dimmed. */
		inSection?: Set<string> | null;
		/** When true, the next two map clicks define a new section line. */
		drawing?: boolean;
		/** Show active faults, trenches and volcanoes. */
		showFaults?: boolean;
		/** Vertical exaggeration applied to depth in the 3D view. */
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
		onselect: (id: string | null) => void;
		ondraw?: (a: LonLat, b: LonLat) => void;
	}

	let {
		quakes,
		selectedId,
		hoveredId = null,
		spotlightQuake = null,
		section = null,
		inSection = null,
		drawing = false,
		showFaults = true,
		exaggeration = 2,
		time,
		play = null,
		orbiting = $bindable(false),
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

	/** Default landing pitch: tilted to show underground slabs immediately, no mode needed. */
	const INITIAL_PITCH = 56;
	/**
	 * Cap pitch at 76°: still looks steeply under the islands to show 0–650 km slabs,
	 * while avoiding the horizon projection explosion at 82–85° that makes panning hypersensitive.
	 */
	const MAX_PITCH = 76;
	/** Orbit speed: one full turn every 90 seconds, calm enough to read the map as it turns. */
	const ORBIT_DEG_PER_MS = 360 / 90_000;
	/** Orbiting a nearly flat map tilts it gently so the rotation shows 3D depth. */
	const ORBIT_MIN_PITCH = 45;

	let pitch = $state(INITIAL_PITCH);
	function smoothstep(a: number, b: number, x: number) {
		const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
		return t * t * (3 - 2 * t);
	}

	/**
	 * What the camera frames. Tilted, things underground appear lower on screen, like
	 * ground nearer the camera, so the frame reaches south of the islands to leave room
	 * for the quakes hanging beneath them.
	 */
	function frameBounds(
		base: [[number, number], [number, number]],
		targetPitch = pitch
	): [[number, number], [number, number]] {
		if (targetPitch < 15) return base;
		const [[w, s], [e, n]] = base;
		// Tilted, the southern edge comes nearer and spreads wider on screen than the fit
		// allows for. On narrow screens that cut off Mindanao's east coast, so widen the
		// frame there.
		const widen = compactScreen() ? (e - w) * 0.14 : 0;
		return [
			[w - widen, s - (n - s) * 0.55],
			[e + widen, n]
		];
	}

	/**
	 * Keep the archipelago clear of the floating panels: the slim left rail on desktop,
	 * and the compact single-row top bar + bottom timeline dock on phones/tablets.
	 */
	/** Phones and narrow tablets (matches the page's 48rem layout breakpoint). */
	const compactScreen = () => innerWidth <= 768;

	function framePadding() {
		const compact = compactScreen();
		const dock = compact ? 112 : 132;
		return {
			top: compact ? 76 : 24,
			right: compact ? 16 : 48,
			bottom: dock + (!compact && section ? 310 : 16),
			left: compact ? 16 : 344
		};
	}

	onMount(() => {
		let disposed = false;

		(async () => {
			// Load the heavy WebGL libraries only in the browser, after first paint.
			const [
				{ Map, NavigationControl, AttributionControl, setWorkerUrl },
				{ MapView },
				{ MapboxOverlay },
				layers,
				{ DataFilterExtension }
			] = await Promise.all([
				import('maplibre-gl'),
				import('@deck.gl/core'),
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
				bounds: frameBounds(PH_FIT, INITIAL_PITCH),
				fitBoundsOptions: { padding: framePadding(), pitch: INITIAL_PITCH, bearing: 0 },
				// A phone needs to zoom out further to fit the islands across its narrow width,
				// and MapLibre won't zoom out past the edges of maxBounds, so both loosen there.
				maxBounds: compactScreen() ? MAX_BOUNDS_COMPACT : MAX_BOUNDS,
				minZoom: compactScreen() ? 3.3 : 4.1,
				maxZoom: 10.5,
				maxPitch: MAX_PITCH,
				bearingSnap: 8,
				clickTolerance: 5,
				attributionControl: false,
				// Calm, weighted drag inertia so a short flick never flings the archipelago off-screen.
				dragPan: { linearity: 0.12, maxSpeed: 360, deceleration: 4600 },
				// 'linear': a sideways drag turns the map the same way anywhere on screen.
				dragRotate: { around: 'center', movement: 'linear' }
			});
			// Gentle zoom rates for mouse wheels, trackpads, and two-finger mobile pinch gestures.
			map.scrollZoom.setWheelZoomRate(1 / 1500);
			map.scrollZoom.setZoomRate(1 / 380);
			map.touchZoomRotate.setZoomRate(0.65);
			map.touchZoomRotate.setZoomThreshold(0.22);
			map.addControl(new NavigationControl({ visualizePitch: true }), 'bottom-right');
			map.addControl(new AttributionControl({ compact: true }), 'bottom-right');
			map.on('zoom', () => (zoom = map?.getZoom() ?? zoom));

			// Extend the far clip plane (default farZMultiplier ~1.01 clips deep -600 km
			// hypocentres at low pitch or close zoom) while staying 100% locked to MapLibre's camera.
			// MapboxOverlayProps omits DeckProps's ViewsT generic (defaults to null), though
			// MapboxOverlay._getViews explicitly supports a custom 'mapbox' MapView at runtime.
			overlay = new MapboxOverlay({
				interleaved: false,
				views: new MapView({ id: 'mapbox', nearZMultiplier: 0.05, farZMultiplier: 6 }) as never,
				pickingRadius: 6, // hit target bigger than the mark
				layers: [],
				onClick: (info: PickingInfo) => {
					if (!info.object && !drawing) onselect(null);
				},
				getTooltip: tooltip
			});
			map.addControl(overlay);
			map.on('pitch', onPitch);
			map.on('click', onMapClick);
			map.on('mousemove', (e: MapMouseEvent) => {
				if (drawing && drawStart) drawCursor = [e.lngLat.lng, e.lngLat.lat];
			});
			const foldAttrib = () => {
				const el = container.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show');
				if (!el) return;
				el.classList.remove('maplibregl-compact-show');
				el.removeAttribute('open');
			};
			map.on('load', () => {
				ready = true;
				onPitch();
				foldAttrib();
			});
			// The compact attribution unfolds itself once tile sources report credits; fold it
			// behind its (i) button right away so it never peeks behind the timeline dock.
			foldAttrib();
			map.once('styledata', foldAttrib);
			map.once('idle', foldAttrib);
		})();

		// Faults & volcanoes are a small static file (see scripts/build-geology.ts); the map works without them.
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

	function onPitch() {
		if (!map) return;
		const p = map.getPitch();
		// Soften the basemap slightly at steep grazing tilts (64°–76°) so the slabs underneath
		// read cleanly through the seafloor, while staying locked to the coastline.
		const graze = smoothstep(64, MAX_PITCH, p);
		map.getCanvas().style.opacity = String(1 - graze * 0.4);
		if (Math.abs(p - pitch) > 0.1) pitch = p;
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

	// Reframe the camera when the active cross-section changes (or closes).
	let hadSection = false;
	$effect(() => {
		const s = section;
		if (!ready || !map) return;
		if (!s && !hadSection) return;
		hadSection = !!s;
		const targetPitch = s ? Math.min(map.getPitch(), 62) : map.getPitch();
		const bounds: [[number, number], [number, number]] = s
			? [
					[Math.min(s.a[0], s.b[0]) - 1, Math.min(s.a[1], s.b[1]) - 1.5],
					[Math.max(s.a[0], s.b[0]) + 1, Math.max(s.a[1], s.b[1]) + 1.5]
				]
			: PH_FIT;
		map.fitBounds(frameBounds(bounds, targetPitch), {
			pitch: targetPitch,
			padding: framePadding(),
			duration: cameraMove(1000)
		});
	});

	// Orbit: turn the camera a little every frame. Frames are skipped while a planned camera
	// move (reframing, focusing a quake) is still running, so the two never fight.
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
		const currentPitch = pitch;
		const flat = currentPitch < 1;
		const tilted = !flat;
		const tiltAlpha = smoothstep(1, 14, currentPitch);
		const dropAlpha = tiltAlpha * (1 - smoothstep(70, MAX_PITCH, currentPitch) * 0.65);
		const exag = exaggeration;
		const selected = selectedId;
		const hovered = hoveredId;
		const spotlight = spotlightQuake;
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
		// Constant across 1°–85° so tilting never re-uploads 75,000+ positions.
		const zOf = (depthKm: number) => (tilted ? -depthKm * 1000 * exag : 0);
		const layers: Layer[] = [];

		if (tiltAlpha > 0.01) {
			// The underground "volume": reference planes at the depth-class boundaries,
			// tied together by corner posts, so depth reads as a place, not just a number.
			const { minLon: w, maxLon: e, minLat: s, maxLat: n } = PH_BOUNDS;
			const floor = zOf(DEPTH_PLANES[DEPTH_PLANES.length - 1]);
			layers.push(
				new PathLayer<[number, number, number][]>({
					id: 'depth-planes',
					data: DEPTH_PLANES.map((d) => plane(zOf(d))),
					opacity: tiltAlpha,
					getPath: (p) => p,
					getColor: [...GRID, 85],
					getWidth: 1,
					widthUnits: 'pixels',
					updateTriggers: { getPath: exag }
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
					opacity: tiltAlpha,
					getPath: (p) => p,
					getColor: [...GRID, 55],
					getWidth: 1,
					widthUnits: 'pixels',
					updateTriggers: { getPath: exag }
				}),
				new TextLayer<number>({
					id: 'depth-plane-labels',
					data: DEPTH_PLANES,
					opacity: tiltAlpha,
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
			if (geo.volcanoes?.length) {
				layers.push(
					new TextLayer<Volcano>({
						id: 'volcanoes',
						data: geo.volcanoes,
						pickable: !drawing,
						characterSet: ['▲'],
						getPosition: (v) => [v.at[0], v.at[1], 0],
						getText: () => '▲',
						getSize: 11,
						getColor: [235, 198, 146, 230],
						outlineWidth: 2,
						outlineColor: [...SURFACE, 240],
						fontFamily: 'system-ui, sans-serif',
						fontSettings: { sdf: true }
					})
				);
			}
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

		if (dropAlpha > 0.01) {
			// Faint "drop lines" tie each underground quake to its spot on the surface.
			// Faded via layer-level opacity (single GPU uniform) as the camera dives underground.
			layers.push(
				new LineLayer<Quake>({
					id: 'drop-lines',
					data,
					opacity: dropAlpha,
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

		// Spotlight beacon for notable earthquakes triggered during timeline playback:
		// bright double ring + surface tether so you locate the hypocentre immediately.
		if (spotlight) {
			if (tilted && spotlight.depth > 0) {
				layers.push(
					new LineLayer<Quake>({
						id: 'spotlight-tether',
						data: [spotlight],
						getSourcePosition: (q) => [q.lon, q.lat, 0],
						getTargetPosition: (q) => [q.lon, q.lat, zOf(q.depth)],
						getColor: [...INK, 180],
						getWidth: 1.5,
						widthUnits: 'pixels',
						updateTriggers: { getTargetPosition: [tilted, exag] }
					})
				);
			}
			// Chalk, not a magnitude colour, on a dark halo: it marks a UI state, and has to
			// stand out even among thousands of pink dots in the full history.
			const ring = (id: string, extra: number, color: number[], width: number) =>
				new ScatterplotLayer<Quake>({
					id,
					data: [spotlight],
					billboard: tilted,
					filled: false,
					stroked: true,
					radiusUnits: 'pixels',
					lineWidthUnits: 'pixels',
					getPosition: (q) => [q.lon, q.lat, zOf(q.depth)],
					getRadius: (q) => magRadius(q.mag) * sizeScale + extra,
					getLineColor: color as [number, number, number, number],
					getLineWidth: width,
					// Always on top: nearer dots must not hide the marker of what's being shown.
					parameters: { depthCompare: 'always' },
					updateTriggers: { getPosition: [tilted, exag], getRadius: sizeScale }
				});
			layers.push(
				ring('spotlight-halo', 10, [...SURFACE, 220], 5),
				ring('spotlight-ring', 10, [...ACCENT, 255], 2)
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
					parameters: { depthCompare: 'always' },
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
		if (layer?.id === 'volcanoes') {
			const v = object as Volcano;
			return {
				html: `<strong>${escapeHtml(v.name)}</strong> · active volcano<br>${v.elevationM.toLocaleString()} m, ${escapeHtml(v.province)}`,
				style: TOOLTIP_STYLE
			};
		}
		return null;
	}

	/** Centre the camera on one quake (used when a quake is selected from a list or chart). */
	export function focus(q: Quake) {
		if (!map) return;
		// When tilted the dot hangs below its surface point, so zooming in too tightly
		// pushes it off-screen. Only zoom in closely on a flat map.
		const compact = compactScreen();
		// On phones the quake's card rises from the bottom, so bring the quake to the upper
		// part of the map instead of the middle, where the card would hide it. Zoom in a
		// step too: zoomed all the way out, the map's bounds won't let the camera move far
		// enough to do that, and a closer look suits the small screen.
		const targetZoom =
			map.getPitch() >= 15
				? Math.max(map.getZoom(), compact ? 5.4 : 0)
				: Math.max(map.getZoom(), 6.5);
		const offset: [number, number] = compact ? [0, -Math.round(innerHeight * 0.24)] : [0, 0];
		map.easeTo({ center: [q.lon, q.lat], zoom: targetZoom, offset, duration: cameraMove(800) });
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
</style>
