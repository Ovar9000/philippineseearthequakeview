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
		densityScale,
		magClass,
		magRadius,
		MAX_BOUNDS,
		PH_BOUNDS,
		PH_FIT,
		prettyRegion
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
		onselect,
		ondraw
	}: Props = $props();

	/** Ocean colour (style.ts ABYSS), as a "surface ring" so overlapping dots stay separable. */
	const SURFACE: [number, number, number] = [10, 20, 32];
	const INK: [number, number, number] = [232, 238, 242];
	/** UI accent (cool), kept apart from the warm magnitude colours. */
	const ACCENT: [number, number, number] = [124, 196, 228];
	/** Depth scaffold colour: the cool blue of the chart lines. */
	const GRID: [number, number, number] = [130, 172, 205];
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
	let ready = $state(false);
	let geology = $state.raw<FaultFile | null>(null);

	// While drawing: the first clicked point, and where the pointer is now.
	let drawStart = $state<LonLat | null>(null);
	let drawCursor = $state<LonLat | null>(null);

	// Draw order, computed once per data change: small quakes first, big ones on top,
	// so the strongest shaking is never buried. Keeping this array stable means deck.gl
	// doesn't re-upload the points to the GPU on every pointer move.
	const sorted = $derived([...quakes].sort((a, b) => a.mag - b.mag));
	/** Look up quakes by id, for the highlight layer. */
	const byId = $derived(new Map(quakes.map((q) => [q.id, q])));

	const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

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
	 * What the camera frames. Tilted, things underground appear lower on screen, like
	 * ground nearer the camera, so the frame reaches south of the islands to leave room
	 * for the quakes hanging beneath them.
	 */
	function frameBounds(
		base: [[number, number], [number, number]]
	): [[number, number], [number, number]] {
		if (view !== 'depth') return base;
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
		return {
			top: phone ? Math.round(innerHeight * 0.5) : 24,
			right: phone ? 16 : 48,
			bottom: !phone && section ? 320 : 48,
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
				layers
			] = await Promise.all([
				import('maplibre-gl'),
				import('@deck.gl/mapbox'),
				import('@deck.gl/layers')
			]);
			if (disposed) return;
			setWorkerUrl(workerUrl);
			layerKit = layers;

			map = new Map({
				container,
				style: mapStyle,
				bounds: frameBounds(PH_FIT),
				fitBoundsOptions: { padding: framePadding(), ...CAMERA[view] },
				maxBounds: MAX_BOUNDS,
				maxPitch: 80,
				attributionControl: false,
				dragRotate: true
			});
			map.addControl(new NavigationControl({ visualizePitch: true }), 'bottom-right');
			map.addControl(new AttributionControl({ compact: true }), 'bottom-right');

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
		const camera = CAMERA[view];
		const s = section;
		if (!ready || !map) return;
		const bounds: [[number, number], [number, number]] = s
			? [
					[Math.min(s.a[0], s.b[0]) - 1, Math.min(s.a[1], s.b[1]) - 1.5],
					[Math.max(s.a[0], s.b[0]) + 1, Math.max(s.a[1], s.b[1]) + 1.5]
				]
			: PH_FIT;
		map.fitBounds(frameBounds(bounds), {
			...camera,
			padding: framePadding(),
			duration: reducedMotion() ? 0 : 1100
		});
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
		const sizeScale = densityScale(data.length);
		const dense = sizeScale < 1;
		if (!layerKit) return [];
		const { ScatterplotLayer, LineLayer, PathLayer, PolygonLayer, TextLayer } = layerKit;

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
					getColor: [...GRID, 70],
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

		if (geo) {
			layers.push(
				new PathLayer<FaultLine>({
					id: 'faults',
					data: geo.faults,
					pickable: !drawing,
					getPath: (f) => f.path,
					getColor: [214, 204, 186, 110],
					getWidth: 1.2,
					widthUnits: 'pixels',
					widthMinPixels: 1
				}),
				new PathLayer<FaultLine>({
					id: 'trenches',
					data: geo.trenches,
					pickable: !drawing,
					getPath: (f) => f.path,
					getColor: [200, 220, 236, 120],
					getWidth: 1.8,
					widthUnits: 'pixels'
				}),
				new TextLayer<{ name: string; at: [number, number] }>({
					id: 'trench-labels',
					data: geo.labels,
					getPosition: (l) => l.at,
					getText: (l) => l.name,
					getSize: 12,
					getColor: [226, 236, 244, 210],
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

		if (tilted) {
			// Faint "drop lines" tie each underground quake to its spot on the surface.
			layers.push(
				new LineLayer<Quake>({
					id: 'drop-lines',
					data,
					getSourcePosition: (q) => [q.lon, q.lat, 0],
					getTargetPosition: (q) => [q.lon, q.lat, zOf(q.depth)],
					getColor: (q) => [...GRID, !inside || inside.has(q.id) ? (dense ? 14 : 30) : 8],
					getWidth: 1,
					widthUnits: 'pixels',
					updateTriggers: { getTargetPosition: [tilted, exag], getColor: [inside, dense] }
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
					return [r, g, b, dim ? 40 : dense ? 190 : 240];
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
					getLineColor: inside
				}
			})
		);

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
		background: 'rgba(10, 20, 32, 0.95)',
		color: '#e8eef2',
		font: '13px/1.45 "Archivo Variable", system-ui, sans-serif',
		padding: '7px 10px',
		borderRadius: '8px',
		border: '1px solid rgba(160, 195, 225, 0.18)',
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
		map.easeTo({ center: [q.lon, q.lat], zoom, duration: reducedMotion() ? 0 : 800 });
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
		background: #0a1420;
		/* deck.gl draws into MapLibre's control container (z-index 2). Without its own
		   stacking context, that would put the quake dots above the page's panels. */
		isolation: isolate;
	}
</style>
