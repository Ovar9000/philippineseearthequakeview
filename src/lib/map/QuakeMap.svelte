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
	import type { Map as MlMap } from 'maplibre-gl';
	import type { MapboxOverlay } from '@deck.gl/mapbox';
	import type { Layer, PickingInfo } from '@deck.gl/core';
	import { depthBand, magRadius, PH_FIT, prettyRegion } from '#lib/quakes/region.js';
	import type { MapView, Quake } from '#lib/quakes/types.js';

	interface Props {
		quakes: Quake[];
		view: MapView;
		selectedId: string | null;
		/** Vertical exaggeration applied to depth in the tilted view. */
		exaggeration?: number;
		onselect: (id: string | null) => void;
	}

	let { quakes, view, selectedId, exaggeration = 2, onselect }: Props = $props();

	const BASEMAP = 'https://tiles.openfreemap.org/styles/dark';
	/** Basemap water colour, used as a "surface ring" so overlapping dots stay separable. */
	const SURFACE: [number, number, number] = [27, 27, 29];

	let container: HTMLDivElement;
	// Plain (non-reactive) handles: these are big imperative objects, never wrap them in $state.
	let map: MlMap | undefined;
	let overlay: MapboxOverlay | undefined;
	let layerKit: typeof import('@deck.gl/layers') | undefined;
	let ready = $state(false);

	const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

	/** Camera for each view: flat for the map, tilted to look under the islands for depth. */
	const CAMERA = {
		map: { pitch: 0, bearing: 0 },
		depth: { pitch: 58, bearing: -15 }
	} as const;

	/** Keep the archipelago clear of the floating control panel on wide screens. */
	function framePadding() {
		const wide = innerWidth > 720;
		return { top: 32, right: 48, bottom: 48, left: wide ? 400 : 24 };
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
					if (!info.object) onselect(null);
				},
				getTooltip: tooltip
			});
			map.addControl(overlay);
			map.on('load', () => (ready = true));
		})();

		return () => {
			disposed = true;
			map?.remove();
		};
	});

	// Push fresh layers to deck.gl whenever data, view or selection change.
	$effect(() => {
		const layers = buildLayers(quakes, view, selectedId, exaggeration);
		if (ready && overlay) overlay.setProps({ layers });
	});

	// Reframe the Philippines whenever the view changes: tilted for depth, flat for the map.
	$effect(() => {
		const camera = CAMERA[view];
		if (!ready || !map) return;
		map.fitBounds(PH_FIT, {
			...camera,
			padding: framePadding(),
			duration: reducedMotion() ? 0 : 1200
		});
	});

	function buildLayers(
		data: Quake[],
		mode: MapView,
		selected: string | null,
		exag: number
	): Layer[] {
		if (!layerKit) return [];
		const { ScatterplotLayer, LineLayer } = layerKit;
		const tilted = mode === 'depth';
		// deck.gl works in metres; depth is km below the surface, so z is negative.
		const z = (q: Quake) => (tilted ? -q.depth * 1000 * exag : 0);
		// Draw big quakes first so small ones stay visible on top.
		const sorted = [...data].sort((a, b) => b.mag - a.mag);

		const layers: Layer[] = [];

		if (tilted) {
			// Faint "drop lines" tie each underground quake to its spot on the map.
			layers.push(
				new LineLayer<Quake>({
					id: 'drop-lines',
					data: sorted,
					getSourcePosition: (q) => [q.lon, q.lat, 0],
					getTargetPosition: (q) => [q.lon, q.lat, z(q)],
					getColor: [255, 255, 255, 38],
					getWidth: 1,
					widthUnits: 'pixels'
				})
			);
		}

		layers.push(
			new ScatterplotLayer<Quake>({
				id: 'quakes',
				data: sorted,
				pickable: true,
				billboard: tilted, // face the camera when tilted, lie flat on the map otherwise
				stroked: true,
				radiusUnits: 'pixels',
				lineWidthUnits: 'pixels',
				getPosition: (q) => [q.lon, q.lat, z(q)],
				getRadius: (q) => magRadius(q.mag),
				getFillColor: (q) => {
					const [r, g, b] = depthBand(q.depth).rgb;
					return [r, g, b, tilted ? 200 : 225];
				},
				getLineColor: (q) => (q.id === selected ? [255, 255, 255, 255] : [...SURFACE, 255]),
				getLineWidth: (q) => (q.id === selected ? 2.5 : 1),
				onClick: (info) => {
					if (info.object) onselect(info.object.id);
					return true;
				},
				updateTriggers: {
					getPosition: [tilted, exag],
					getLineColor: selected,
					getLineWidth: selected
				}
			})
		);

		return layers;
	}

	function tooltip({ object }: PickingInfo) {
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

	/** Centre the camera on one quake (used when a quake is selected from the list). */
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
	}
</style>
