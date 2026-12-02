<!--
	QuakeMap: MapLibre draws the basemap, deck.gl draws the earthquakes on top.

	Why two libraries?
	- MapLibre is a fast vector-tile map (pan/zoom/tilt, labels, coastlines).
	- deck.gl is a GPU layer engine. It handles thousands of points at 60 fps and,
	  importantly for us, can place a point *below* the ground (negative z).

	deck.gl runs as an overlay (interleaved: false), i.e. its own canvas on top of
	the map. That is what lets quakes 600 km down stay visible "through" the map
	when the camera is tilted.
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
		DEPTH_BANDS,
		densityScale,
		depthBand,
		magRadius,
		PH_FIT,
		prettyRegion
	} from '#lib/quakes/region.js';
	import { swathPolygon, type LonLat, type Section } from '#lib/quakes/section.js';
	import type { MapView, Quake } from '#lib/quakes/types.js';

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
		exaggeration = 2,
		onselect,
		ondraw
	}: Props = $props();

	const BASEMAP = 'https://tiles.openfreemap.org/styles/dark';
	/** Basemap water colour, used as a "surface ring" so overlapping dots stay separable. */
	const SURFACE: [number, number, number] = [27, 27, 29];
	const INK: [number, number, number] = [236, 235, 232];
	const ACCENT: [number, number, number] = [134, 182, 239];
	/** How far down the section "curtain" reaches in the depth view, km. */
	const CURTAIN_KM = 700;

	let container: HTMLDivElement;
	// Plain (non-reactive) handles: these are big imperative objects, never wrap them in $state.
	let map: MlMap | undefined;
	let overlay: MapboxOverlay | undefined;
	let layerKit: typeof import('@deck.gl/layers') | undefined;
	let ready = $state(false);

	// While drawing: the first clicked point, and where the pointer is now.
	let drawStart = $state<LonLat | null>(null);
	let drawCursor = $state<LonLat | null>(null);

	// Draw order, computed once per data change: shallow quakes first and deep ones on
	// top (deep quakes are rarer and trace the sinking plates), and within each depth
	// class big quakes first so small ones stay visible. Keeping this array stable
	// means deck.gl doesn't re-upload the points to the GPU on every pointer move.
	const bandIndex = (q: Quake) => DEPTH_BANDS.indexOf(depthBand(q.depth));
	const sorted = $derived([...quakes].sort((a, b) => bandIndex(a) - bandIndex(b) || b.mag - a.mag));
	/** Look up quakes by id, for the highlight layer. */
	const byId = $derived(new Map(quakes.map((q) => [q.id, q])));

	const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

	/** Camera for each view: flat for the map, tilted to look under the islands for depth. */
	const CAMERA = {
		map: { pitch: 0, bearing: 0 },
		depth: { pitch: 58, bearing: -15 }
	} as const;

	/** Keep the archipelago clear of the floating panels on wide screens. */
	function framePadding() {
		const wide = innerWidth > 720;
		return { top: 32, right: 48, bottom: wide && section ? 320 : 48, left: wide ? 400 : 24 };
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
				style: BASEMAP,
				bounds: PH_FIT,
				fitBoundsOptions: { padding: framePadding() },
				maxPitch: 80,
				attributionControl: false,
				dragRotate: true
			});
			map.addControl(new NavigationControl({ visualizePitch: true }), 'bottom-right');
			map.addControl(new AttributionControl({ compact: true }), 'bottom-left');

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
		})();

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
	// tilted for depth, flat for the map; the whole section if there is one,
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
		map.fitBounds(bounds, {
			...camera,
			padding: framePadding(),
			duration: reducedMotion() ? 0 : 1100
		});
	});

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
		const sizeScale = densityScale(data.length);
		const dense = sizeScale < 1;
		if (!layerKit) return [];
		const { ScatterplotLayer, LineLayer, PathLayer, PolygonLayer, TextLayer } = layerKit;

		// deck.gl works in metres; depth is km below the surface, so z is negative.
		const zOf = (depthKm: number) => (tilted ? -depthKm * 1000 * exag : 0);
		const layers: Layer[] = [];

		if (active) {
			layers.push(
				new PolygonLayer<LonLat[]>({
					id: 'section-swath',
					data: [swathPolygon(active)],
					getPolygon: (p) => p,
					filled: true,
					stroked: true,
					getFillColor: [...ACCENT, 22],
					getLineColor: [...ACCENT, 110],
					getLineWidth: 1,
					lineWidthUnits: 'pixels'
				}),
				new PathLayer<LonLat[]>({
					id: 'section-line',
					data: [[active.a, active.b]],
					getPath: (p) => p,
					getColor: [...INK, 235],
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
						getColor: [...ACCENT, 90],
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
					getSize: 14,
					getColor: [18, 18, 20, 255],
					fontFamily: 'system-ui, sans-serif',
					fontWeight: 700,
					background: true,
					getBackgroundColor: [...INK, 255],
					backgroundPadding: [6, 3],
					backgroundBorderRadius: 4
				})
			);
		}

		if (tilted) {
			// Faint "drop lines" tie each underground quake to its spot on the map.
			layers.push(
				new LineLayer<Quake>({
					id: 'drop-lines',
					data,
					getSourcePosition: (q) => [q.lon, q.lat, 0],
					getTargetPosition: (q) => [q.lon, q.lat, zOf(q.depth)],
					getColor: (q) => [255, 255, 255, !inside || inside.has(q.id) ? 38 : 10],
					getWidth: 1,
					widthUnits: 'pixels',
					updateTriggers: { getTargetPosition: [tilted, exag], getColor: inside }
				})
			);
		}

		layers.push(
			new ScatterplotLayer<Quake>({
				id: 'quakes',
				data,
				pickable: !drawing,
				billboard: tilted, // face the camera when tilted, lie flat on the map otherwise
				// When thousands of quakes overlap, outlines turn into grey noise. Drop them and let
				// semi-transparent dots build up brightness where quakes cluster.
				stroked: !dense,
				radiusUnits: 'pixels',
				lineWidthUnits: 'pixels',
				// Applied on the GPU: changing it doesn't recompute any per-quake values.
				radiusScale: sizeScale,
				getPosition: (q) => [q.lon, q.lat, zOf(q.depth)],
				getRadius: (q) => magRadius(q.mag),
				getFillColor: (q) => {
					const [r, g, b] = depthBand(q.depth).rgb;
					// Outside the active cross-section, fade quakes back so the slice stands out.
					const dim = inside && !inside.has(q.id);
					return [r, g, b, dim ? 45 : dense ? 150 : tilted ? 200 : 225];
				},
				getLineColor: (q) => (inside && !inside.has(q.id) ? [...SURFACE, 60] : [...SURFACE, 255]),
				getLineWidth: 1,
				onClick: (info) => {
					if (info.object) onselect(info.object.id);
					return true;
				},
				updateTriggers: {
					getPosition: [tilted, exag],
					getFillColor: [tilted, inside, dense],
					getLineColor: inside
				}
			})
		);

		// Selected / hovered quakes get a white ring in a separate tiny layer. Putting the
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
					getRadius: (q) => magRadius(q.mag) * sizeScale + 1,
					getLineColor: [255, 255, 255, 255],
					getLineWidth: (q) => (q.id === selected ? 2.5 : 2),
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
					getColor: [...INK, 200],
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
					getFillColor: [...INK, 255]
				})
			);
		}

		return layers;
	}

	function tooltip({ object, layer }: PickingInfo) {
		if (layer?.id !== 'quakes') return null;
		const q = object as Quake | undefined;
		if (!q) return null;
		return {
			html: `<strong>M${q.mag.toFixed(1)}</strong> · ${q.depth.toFixed(0)} km deep<br>${prettyRegion(q.region)}`,
			style: {
				background: 'rgba(18,18,20,0.92)',
				color: '#ecebe8',
				font: '13px/1.4 system-ui, sans-serif',
				padding: '6px 9px',
				borderRadius: '6px',
				border: '1px solid rgba(255,255,255,0.12)'
			}
		};
	}

	/** Centre the camera on one quake (used when a quake is selected from a list or chart). */
	export function focus(q: Quake) {
		if (!map) return;
		// In the depth view the dot hangs far below its surface point, so zooming in
		// would push it off-screen. Only pan there; zoom in on the flat map.
		const zoom = view === 'depth' ? map.getZoom() : Math.max(map.getZoom(), 6.5);
		map.easeTo({ center: [q.lon, q.lat], zoom, duration: reducedMotion() ? 0 : 800 });
	}
</script>

<div
	class="map"
	bind:this={container}
	role="region"
	aria-label="Map of recent earthquakes in the Philippines"
></div>

<style>
	.map {
		position: absolute;
		inset: 0;
		background: #0c0c0c;
		/* deck.gl draws into MapLibre's control container (z-index 2). Without its own
		   stacking context, that would put the quake dots above the page's panels. */
		isolation: isolate;
	}
</style>
