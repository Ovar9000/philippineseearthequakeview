<!--
	QuakeMap: MapLibre draws the bathymetric basemap & surface geology (faults, trenches,
	volcanoes, cross-section swath), and our single-context WebGL2 custom layer (quake-gl.ts)
	draws 50,000+ 3D underground earthquakes, drop-lines, depth planes, and playback ripples
	directly inside MapLibre's GPU context—zero second WebGL context, zero shader-link stall,
	and zero frame lag between map and quakes.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import 'maplibre-gl/dist/maplibre-gl.css';
	// MapLibre parses tiles in a Web Worker. Vite's dependency bundling breaks the
	// library's own worker lookup, so hand it the worker file's URL explicitly.
	import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
	import type { FeatureCollection } from 'geojson';
	import type { GeoJSONSource, Map as MlMap, MapMouseEvent } from 'maplibre-gl';

	// Start downloading maplibre-gl as soon as this module evaluates in the browser
	// (eliminates ~200ms hydration -> onMount waterfall while staying SSR-safe).
	const mapLibPromise = typeof window !== 'undefined' ? import('maplibre-gl') : null;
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
	import type { Slab } from '#lib/geology/slabs.js';
	import { createMapStyle } from './style.js';
	import {
		lngLatDepthToMercator,
		packFilterMinutes,
		packQuakeColors,
		packQuakeGeometry,
		pickQuakeAtPoint,
		projectMercatorToScreen
	} from './gpu-buffers.js';
	import { offsetKm } from './geo.js';
	import { QuakeWebGLLayer, type CirclePassData, type LinePassData } from './quake-gl.js';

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
		/** Show active faults, trenches, volcanoes and the sinking plates below them. */
		showFaults?: boolean;
		/** The sinking plates, once downloaded. */
		slabs?: Slab[];
		/** Lines of equal shaking around the open quake; `estimated` ones are dashed. */
		shaking?: FeatureCollection | null;
		/** A place someone searched for, circled at 100 km. */
		place?: { name: string; lat: number; lon: number } | null;
		/** The latest quake, marked with a ring when it is fresh. */
		newest?: Quake | null;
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
		slabs = [],
		shaking = null,
		place = null,
		newest = null,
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
	/** Light around M6+ quakes: their violet, lifted so it shows on the dark sea. */
	const GLOW: [number, number, number] = [168, 122, 240];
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

	let container: HTMLDivElement;
	let labelOverlayEl: HTMLDivElement;
	let map: MlMap | undefined;
	let quakeLayer: QuakeWebGLLayer | undefined;
	let styleReady = $state(false);
	let mapReady = $state(false);
	/** Cached zoomScale factor (only changes above zoom 6.5, avoiding wasted layer rebuilds). */
	let zoomFactor = $state(1);
	let geology = $state.raw<FaultFile | null>(null);

	// While drawing: the first clicked point, and where the pointer is now.
	let drawStart = $state<LonLat | null>(null);
	let drawCursor = $state<LonLat | null>(null);

	// Lightweight hover tooltip state (updated via rAF on mousemove, zero GPU stalls)
	let hoverTip = $state<{ x: number; y: number; html: string } | null>(null);

	// Draw order, computed once per data change: small quakes first, big ones on top.
	const sorted = $derived([...quakes].sort((a, b) => a.mag - b.mag));
	/** The strongest quakes, which get a light ring (their colour is the darkest). */
	const big = $derived(sorted.filter((q) => q.mag >= BIG_MAG));
	/** Look up quakes by id, for the highlight layer. */
	const byId = $derived(new Map(quakes.map((q) => [q.id, q])));
	/** In time order, to find the quakes that just "arrived" during playback by binary search. */
	const byTime = $derived([...quakes].sort((a, b) => a.time - b.time));

	/**
	 * Filter values are minutes since `time.origin` (the start of the loaded window).
	 * Minutes since window start stay exact in 32-bit float even across 125 years.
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
	const MAX_PITCH = 76;
	const ORBIT_DEG_PER_MS = 360 / 90_000;
	const ORBIT_MIN_PITCH = 45;

	let pitch = $state(INITIAL_PITCH);
	function smoothstep(a: number, b: number, x: number) {
		const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
		return t * t * (3 - 2 * t);
	}

	// Pre-packed GPU TypedArray buffers in Mercator space: uploaded directly via gl.bufferData.
	const tiltedState = $derived(pitch >= 1);
	const denseState = $derived(sorted.length > OUTLINE_MAX);
	const gpuGeometry = $derived(packQuakeGeometry(sorted, tiltedState, exaggeration));
	const gpuColors = $derived(packQuakeColors(sorted, inSection, denseState));
	const gpuFilter = $derived(packFilterMinutes(sorted, time.origin));
	const bigGeometry = $derived(packQuakeGeometry(big, tiltedState, exaggeration));
	const bigFilter = $derived(packFilterMinutes(big, time.origin));

	const currentFilterRange = $derived<[number, number]>(
		play
			? [minutes(play.t - play.trail), minutes(play.t)]
			: [minutes(time.range[0]), minutes(time.range[1])]
	);
	const currentSoftRange = $derived<[number, number] | null>(
		play ? [minutes(play.t - play.trail * 0.55), minutes(play.t)] : null
	);

	function frameBounds(
		base: [[number, number], [number, number]],
		targetPitch = pitch
	): [[number, number], [number, number]] {
		if (targetPitch < 15) return base;
		const [[w, s], [e, n]] = base;
		const widen = compactScreen() ? (e - w) * 0.14 : 0;
		return [
			[w - widen, s - (n - s) * 0.55],
			[e + widen, n]
		];
	}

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

	/** Build a crisp 2x canvas triangle icon for active volcanoes (exact #ebc692 fill + dark outline). */
	function createVolcanoIcon(): { width: number; height: number; data: Uint8Array } {
		const size = 24;
		const c = document.createElement('canvas');
		c.width = size;
		c.height = size;
		const ctx = c.getContext('2d')!;
		ctx.beginPath();
		ctx.moveTo(size / 2, 3);
		ctx.lineTo(size - 3, size - 4);
		ctx.lineTo(3, size - 4);
		ctx.closePath();
		ctx.lineJoin = 'round';
		ctx.lineWidth = 3.5;
		ctx.strokeStyle = 'rgba(14, 15, 18, 0.94)';
		ctx.stroke();
		ctx.fillStyle = 'rgba(235, 198, 146, 0.92)';
		ctx.fill();
		const img = ctx.getImageData(0, 0, size, size);
		return { width: size, height: size, data: new Uint8Array(img.data.buffer) };
	}

	function emptyFC(): FeatureCollection {
		return { type: 'FeatureCollection', features: [] };
	}

	function setupMapLayers(m: MlMap) {
		if (!m.hasImage('volcano-tri')) {
			m.addImage('volcano-tri', createVolcanoIcon(), { pixelRatio: 2 });
		}
		if (!m.getSource('geology-faults')) {
			m.addSource('geology-faults', { type: 'geojson', data: emptyFC() });
			m.addSource('geology-trenches', { type: 'geojson', data: emptyFC() });
			m.addSource('geology-labels', { type: 'geojson', data: emptyFC() });
			m.addSource('geology-volcanoes', { type: 'geojson', data: emptyFC() });
			m.addSource('section-swath-src', { type: 'geojson', data: emptyFC() });
			m.addSource('section-line-src', { type: 'geojson', data: emptyFC() });

			m.addLayer({
				id: 'faults',
				type: 'line',
				source: 'geology-faults',
				paint: { 'line-color': 'rgba(200, 196, 186, 0.37)', 'line-width': 1.2 }
			});
			m.addLayer({
				id: 'trenches',
				type: 'line',
				source: 'geology-trenches',
				paint: { 'line-color': 'rgba(232, 229, 220, 0.49)', 'line-width': 1.8 }
			});
			m.addLayer({
				id: 'trench-labels',
				type: 'symbol',
				source: 'geology-labels',
				layout: {
					'text-field': ['get', 'name'],
					'text-font': ['Noto Sans Regular'],
					'text-size': 12,
					'text-anchor': 'left',
					'text-offset': [0.85, 0],
					'text-allow-overlap': true
				},
				paint: {
					'text-color': 'rgba(236, 235, 230, 0.82)',
					'text-halo-color': 'rgba(14, 15, 18, 0.9)',
					'text-halo-width': 1.5
				}
			});
			m.addLayer({
				id: 'volcanoes',
				type: 'symbol',
				source: 'geology-volcanoes',
				layout: {
					'icon-image': 'volcano-tri',
					'icon-size': 1,
					'icon-allow-overlap': true,
					'icon-ignore-placement': true
				}
			});
			m.addSource('place', { type: 'geojson', data: emptyFC() });
			m.addLayer({
				id: 'place-circle',
				type: 'line',
				source: 'place',
				filter: ['==', ['geometry-type'], 'Polygon'],
				paint: { 'line-color': '#e4e1d8', 'line-width': 1.2, 'line-opacity': 0.55 }
			});
			m.addLayer({
				id: 'place-dot',
				type: 'circle',
				source: 'place',
				filter: ['==', ['geometry-type'], 'Point'],
				paint: {
					'circle-radius': 4.5,
					'circle-color': '#0e0f12',
					'circle-stroke-color': '#ecebe6',
					'circle-stroke-width': 2,
					'circle-pitch-alignment': 'viewport'
				}
			});
			m.addLayer({
				id: 'place-label',
				type: 'symbol',
				source: 'place',
				filter: ['==', ['geometry-type'], 'Point'],
				layout: {
					'text-field': ['get', 'name'],
					'text-font': ['Noto Sans Regular'],
					'text-size': 14,
					'text-anchor': 'bottom',
					'text-offset': [0, -0.8],
					'text-allow-overlap': true
				},
				paint: {
					'text-color': '#ecebe6',
					'text-halo-color': 'rgba(14, 15, 18, 0.95)',
					'text-halo-width': 2.5
				}
			});
			m.addSource('shaking', { type: 'geojson', data: emptyFC() });
			for (const estimated of [false, true])
				m.addLayer({
					id: estimated ? 'shaking-estimated' : 'shaking-measured',
					type: 'line',
					source: 'shaking',
					filter: ['==', ['get', 'estimated'], estimated],
					layout: { 'line-join': 'round' },
					paint: {
						'line-color': '#e4e1d8',
						// Stronger shaking, stronger line.
						'line-width': ['interpolate', ['linear'], ['get', 'mmi'], 3, 0.8, 8, 2.4],
						'line-opacity': ['interpolate', ['linear'], ['get', 'mmi'], 3, 0.32, 8, 0.85],
						...(estimated ? { 'line-dasharray': [3, 2.5] } : {})
					}
				});
			m.addLayer({
				id: 'shaking-labels',
				type: 'symbol',
				source: 'shaking',
				layout: {
					'symbol-placement': 'line',
					'symbol-spacing': 320,
					'text-field': ['get', 'label'],
					'text-font': ['Noto Sans Regular'],
					'text-size': 12,
					'text-rotation-alignment': 'viewport',
					'text-pitch-alignment': 'viewport'
				},
				paint: {
					'text-color': '#ecebe6',
					'text-halo-color': 'rgba(14, 15, 18, 0.95)',
					'text-halo-width': 2.5
				}
			});
			m.addLayer({
				id: 'section-swath-fill',
				type: 'fill',
				source: 'section-swath-src',
				paint: { 'fill-color': 'rgba(228, 225, 216, 0.086)' }
			});
			m.addLayer({
				id: 'section-swath-outline',
				type: 'line',
				source: 'section-swath-src',
				paint: { 'line-color': 'rgba(228, 225, 216, 0.47)', 'line-width': 1 }
			});
			m.addLayer({
				id: 'section-line',
				type: 'line',
				source: 'section-line-src',
				paint: { 'line-color': 'rgba(228, 225, 216, 0.94)', 'line-width': 2 }
			});
		}

		// Attach our single-context 3D WebGL2 layer on top of everything.
		if (!m.getLayer('quakes-3d')) {
			quakeLayer = new QuakeWebGLLayer();
			m.addLayer(quakeLayer);
		}
		styleReady = true;
	}

	/** Keep the 3 depth labels + 2 section badges glued to 3D world coords on every WebGL frame. */
	let depthLabelEls: HTMLSpanElement[] = [];
	let secLabelEls: HTMLSpanElement[] = [];
	let newestEl = $state<HTMLSpanElement | null>(null);

	function updateProjectedLabels(matrix: Float32Array, width: number, height: number) {
		if (!labelOverlayEl) return;
		const tiltAlpha = smoothstep(1, 14, pitch);
		const tilted = pitch >= 1;
		const { minLon: w, minLat: s } = PH_BOUNDS;

		for (let i = 0; i < DEPTH_PLANES.length; i++) {
			const el = depthLabelEls[i];
			if (!el) continue;
			if (tiltAlpha <= 0.01) {
				el.style.display = 'none';
				continue;
			}
			const [mx, my, mz] = lngLatDepthToMercator(w, s, DEPTH_PLANES[i], tilted, exaggeration);
			const pt = projectMercatorToScreen(matrix, mx, my, mz, width, height);
			if (!pt) {
				el.style.display = 'none';
			} else {
				el.style.display = '';
				el.style.opacity = String(tiltAlpha * 0.78);
				el.style.transform = `translate3d(${(pt[0] - 8).toFixed(1)}px, ${pt[1].toFixed(1)}px, 0) translate(-100%, -50%)`;
			}
		}

		if (newestEl && newest) {
			const [mx, my, mz] = lngLatDepthToMercator(
				newest.lon,
				newest.lat,
				newest.depth,
				tilted,
				exaggeration
			);
			const pt = projectMercatorToScreen(matrix, mx, my, mz, width, height);
			newestEl.style.display = pt ? '' : 'none';
			if (pt)
				newestEl.style.transform = `translate3d(${pt[0].toFixed(1)}px, ${pt[1].toFixed(1)}px, 0)`;
		}

		const activeSec = section;
		const ends = activeSec ? [activeSec.a, activeSec.b] : null;
		for (let i = 0; i < 2; i++) {
			const el = secLabelEls[i];
			if (!el) continue;
			if (!ends) {
				el.style.display = 'none';
				continue;
			}
			const [mx, my] = lngLatDepthToMercator(ends[i][0], ends[i][1], 0, false, exaggeration);
			const pt = projectMercatorToScreen(matrix, mx, my, 0, width, height);
			if (!pt) {
				el.style.display = 'none';
			} else {
				el.style.display = '';
				el.style.transform = `translate3d(${pt[0].toFixed(1)}px, ${pt[1].toFixed(1)}px, 0) translate(-50%, -50%)`;
			}
		}
	}

	onMount(() => {
		let disposed = false;
		let hoverRaf = 0;
		let pendingHover: { x: number; y: number } | null = null;

		// Faults & volcanoes are preloaded via <link rel="preload">; parse immediately in parallel.
		fetch('/geology/faults.json')
			.then((r) => (r.ok ? (r.json() as Promise<FaultFile>) : null))
			.then((g) => {
				if (!disposed) geology = g;
			})
			.catch(() => {});

		(async () => {
			const { Map, NavigationControl, AttributionControl, setWorkerUrl } = await (mapLibPromise ??
				import('maplibre-gl'));
			if (disposed) return;
			setWorkerUrl(workerUrl);

			map = new Map({
				container,
				style: createMapStyle(window.location.origin),
				bounds: frameBounds(PH_FIT, INITIAL_PITCH),
				fitBoundsOptions: { padding: framePadding(), pitch: INITIAL_PITCH, bearing: 0 },
				maxBounds: compactScreen() ? MAX_BOUNDS_COMPACT : MAX_BOUNDS,
				minZoom: compactScreen() ? 3.3 : 4.1,
				maxZoom: 10.5,
				maxPitch: MAX_PITCH,
				bearingSnap: 8,
				clickTolerance: 5,
				attributionControl: false,
				dragPan: { linearity: 0.12, maxSpeed: 360, deceleration: 4600 },
				dragRotate: { around: 'center', movement: 'linear' }
			});
			map.scrollZoom.setWheelZoomRate(1 / 1500);
			map.scrollZoom.setZoomRate(1 / 380);
			map.touchZoomRotate.setZoomRate(0.65);
			map.touchZoomRotate.setZoomThreshold(0.22);
			map.addControl(new NavigationControl({ visualizePitch: true }), 'bottom-right');
			map.addControl(new AttributionControl({ compact: true }), 'bottom-right');

			map.on('zoom', () => {
				if (!map) return;
				const next = zoomScale(map.getZoom());
				if (Math.abs(next - zoomFactor) > 0.005) zoomFactor = next;
			});
			map.on('pitch', onPitch);
			map.on('click', onMapClick);
			map.on('mousemove', (e: MapMouseEvent) => {
				if (drawing && drawStart) {
					drawCursor = [e.lngLat.lng, e.lngLat.lat];
					hoverTip = null;
					return;
				}
				pendingHover = { x: e.point.x, y: e.point.y };
				if (!hoverRaf) {
					hoverRaf = requestAnimationFrame(() => {
						hoverRaf = 0;
						if (pendingHover) updateHoverTooltip(pendingHover.x, pendingHover.y);
					});
				}
			});
			map.getCanvas().addEventListener('mouseleave', () => {
				hoverTip = null;
			});

			const foldAttrib = () => {
				const el = container.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show');
				if (!el) return;
				el.classList.remove('maplibregl-compact-show');
				el.removeAttribute('open');
			};
			foldAttrib();

			const ensureLayers = () => {
				if (map && !styleReady && map.isStyleLoaded()) setupMapLayers(map);
				foldAttrib();
			};
			// Add custom WebGL2 + geology layers on the earliest 'style.load' event — do NOT wait
			// for all network tiles ('load') before drawing earthquakes and 3D depth planes!
			map.once('style.load', () => {
				if (map && !disposed) {
					setupMapLayers(map);
					onPitch();
					foldAttrib();
				}
			});
			map.once('styledata', ensureLayers);
			map.once('load', foldAttrib);
			map.once('idle', foldAttrib);
			mapReady = true;
		})();

		return () => {
			disposed = true;
			if (hoverRaf) cancelAnimationFrame(hoverRaf);
			map?.remove();
		};
	});

	function onPitch() {
		if (!map) return;
		const p = map.getPitch();
		// Soften the seafloor/land relief at steep grazing tilts (64°–76°) so deep slabs read cleanly.
		const graze = smoothstep(64, MAX_PITCH, p);
		const reliefOpacity = 1 - graze * 0.4;
		if (map.isStyleLoaded() && map.getLayer('relief')) {
			try {
				map.setPaintProperty('relief', 'color-relief-opacity', reliefOpacity);
			} catch {
				// ignore if style still initializing
			}
		}
		const inConstantZone = p >= 14 && p <= 70 && pitch >= 14 && pitch <= 70;
		if (!inConstantZone && Math.abs(p - pitch) > 0.2) pitch = p;
	}

	function hitTestQuake(px: number, py: number): Quake | null {
		if (!map || !quakeLayer || sorted.length === 0) return null;
		const canvas = map.getCanvas();
		const dpr = window.devicePixelRatio || 1;
		const idx = pickQuakeAtPoint(
			px,
			py,
			gpuGeometry,
			gpuFilter,
			currentFilterRange,
			quakeLayer.getMatrix(),
			canvas.width / dpr,
			canvas.height / dpr,
			densityScale(sorted.length) * zoomFactor,
			6
		);
		return idx >= 0 ? sorted[idx] : null;
	}

	const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

	function updateHoverTooltip(x: number, y: number) {
		if (!map || drawing) {
			hoverTip = null;
			return;
		}
		const q = hitTestQuake(x, y);
		if (q) {
			map.getCanvas().style.cursor = 'pointer';
			hoverTip = {
				x,
				y,
				html: `<strong>M${q.mag.toFixed(1)}</strong>, ${q.depth.toFixed(0)} km deep<br>${escapeHtml(prettyRegion(q.region))}`
			};
			return;
		}
		if (showFaults && styleReady) {
			const feats = map.queryRenderedFeatures([x, y], {
				layers: ['volcanoes', 'trenches', 'faults'].filter((id) => map!.getLayer(id))
			});
			const f = feats[0];
			if (f) {
				map.getCanvas().style.cursor = 'pointer';
				const p = f.properties ?? {};
				if (f.layer.id === 'volcanoes') {
					hoverTip = {
						x,
						y,
						html: `<strong>${escapeHtml(String(p.name ?? ''))}</strong> · active volcano<br>${Number(p.elevationM ?? 0).toLocaleString()} m, ${escapeHtml(String(p.province ?? ''))}`
					};
					return;
				}
				const name =
					String(p.name ?? '') ||
					(f.layer.id === 'trenches' ? 'Subduction trench' : 'Unnamed fault');
				const slip = p.slip ? `<br>${escapeHtml(String(p.slip))}` : '';
				hoverTip = { x, y, html: `<strong>${escapeHtml(name)}</strong>${slip}` };
				return;
			}
		}
		map.getCanvas().style.cursor = '';
		hoverTip = null;
	}

	/** Click selects a quake (or defines points A and B while drawing a cross-section). */
	function onMapClick(e: MapMouseEvent) {
		if (drawing) {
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
			return;
		}
		const q = hitTestQuake(e.point.x, e.point.y);
		onselect(q ? q.id : null);
	}

	// Sync geology GeoJSON sources & visibility into MapLibre native layers.
	$effect(() => {
		const geo = geology;
		if (!styleReady || !map || !geo) return;
		const toLineFC = (items: FaultLine[]): FeatureCollection => ({
			type: 'FeatureCollection',
			features: items.map((f) => ({
				type: 'Feature',
				properties: { name: f.name, slip: f.slip ?? '' },
				geometry: { type: 'LineString', coordinates: f.path }
			}))
		});
		(map.getSource('geology-faults') as GeoJSONSource | undefined)?.setData(toLineFC(geo.faults));
		(map.getSource('geology-trenches') as GeoJSONSource | undefined)?.setData(
			toLineFC(geo.trenches)
		);
		(map.getSource('geology-labels') as GeoJSONSource | undefined)?.setData({
			type: 'FeatureCollection',
			features: geo.labels.map((l) => ({
				type: 'Feature',
				properties: { name: l.name },
				geometry: { type: 'Point', coordinates: l.at }
			}))
		});
		(map.getSource('geology-volcanoes') as GeoJSONSource | undefined)?.setData({
			type: 'FeatureCollection',
			features: (geo.volcanoes ?? []).map((v: Volcano) => ({
				type: 'Feature',
				properties: { name: v.name, elevationM: v.elevationM, province: v.province },
				geometry: { type: 'Point', coordinates: v.at }
			}))
		});
	});

	$effect(() => {
		const at = place;
		if (!styleReady || !map) return;
		const data: FeatureCollection = !at
			? emptyFC()
			: {
					type: 'FeatureCollection',
					features: [
						{
							type: 'Feature',
							properties: { name: at.name },
							geometry: { type: 'Point', coordinates: [at.lon, at.lat] }
						},
						{
							type: 'Feature',
							properties: {},
							geometry: {
								type: 'Polygon',
								coordinates: [Array.from({ length: 73 }, (_, i) => offsetKm(at, 100, i * 5))]
							}
						}
					]
				};
		(map.getSource('place') as GeoJSONSource | undefined)?.setData(data);
	});

	$effect(() => {
		const data = shaking;
		if (!styleReady || !map) return;
		(map.getSource('shaking') as GeoJSONSource | undefined)?.setData(data ?? emptyFC());
	});

	$effect(() => {
		if (!styleReady || !quakeLayer || slabs.length === 0) return;
		quakeLayer.setSlabs(slabs, exaggeration, !reducedMotion());
	});

	$effect(() => {
		const vis = showFaults ? 'visible' : 'none';
		if (!styleReady || !map) return;
		for (const id of ['faults', 'trenches', 'trench-labels', 'volcanoes']) {
			if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
		}
	});

	// Sync cross-section 2D swath & line into MapLibre native layers.
	$effect(() => {
		const s = section;
		if (!styleReady || !map) return;
		const swathSrc = map.getSource('section-swath-src') as GeoJSONSource | undefined;
		const lineSrc = map.getSource('section-line-src') as GeoJSONSource | undefined;
		if (!s) {
			swathSrc?.setData(emptyFC());
			lineSrc?.setData(emptyFC());
			return;
		}
		swathSrc?.setData({
			type: 'FeatureCollection',
			features: [
				{
					type: 'Feature',
					properties: {},
					geometry: { type: 'Polygon', coordinates: [swathPolygon(s)] }
				}
			]
		});
		lineSrc?.setData({
			type: 'FeatureCollection',
			features: [
				{
					type: 'Feature',
					properties: {},
					geometry: { type: 'LineString', coordinates: [s.a, s.b] }
				}
			]
		});
	});

	$effect(() => {
		const active = drawing;
		if (!active) {
			drawStart = null;
			drawCursor = null;
		}
		if (mapReady && map) map.getCanvas().style.cursor = active ? 'crosshair' : '';
	});

	// Build & push 3D scene buffers to our single-context WebGL2 layer.
	$effect(() => {
		if (!styleReady || !quakeLayer) return;
		const data = sorted;
		const strong = big;
		const geom = gpuGeometry;
		const colors = gpuColors;
		const filterVals = gpuFilter;
		const currentPitch = pitch;
		const tilted = tiltedState;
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
		const playing = play;
		const sizeScale = densityScale(data.length) * zoomFactor;
		const dense = denseState;
		const filterRange = currentFilterRange;
		const filterSoftRange = currentSoftRange;
		const faultsShown = showFaults;

		// 1. 3D scaffold lines: depth planes (3x4=12 segs) + 4 vertical posts + optional 3-seg section curtain
		const segSrc: number[] = [];
		const segDst: number[] = [];
		const segCol: number[] = [];
		const pushSeg = (
			a: [number, number, number],
			b: [number, number, number],
			rgb: [number, number, number],
			alpha: number
		) => {
			segSrc.push(a[0], a[1], a[2]);
			segDst.push(b[0], b[1], b[2]);
			segCol.push(rgb[0], rgb[1], rgb[2], Math.round(alpha));
		};

		if (tiltAlpha > 0.01) {
			const { minLon: w, maxLon: e, minLat: s, maxLat: n } = PH_BOUNDS;
			for (const d of DEPTH_PLANES) {
				const sw = lngLatDepthToMercator(w, s, d, true, exag);
				const se = lngLatDepthToMercator(e, s, d, true, exag);
				const ne = lngLatDepthToMercator(e, n, d, true, exag);
				const nw = lngLatDepthToMercator(w, n, d, true, exag);
				const a = 62 * tiltAlpha;
				pushSeg(sw, se, GRID, a);
				pushSeg(se, ne, GRID, a);
				pushSeg(ne, nw, GRID, a);
				pushSeg(nw, sw, GRID, a);
			}
			const floorKm = DEPTH_PLANES[DEPTH_PLANES.length - 1];
			const postAlpha = 42 * tiltAlpha;
			for (const [lon, lat] of [
				[w, s],
				[e, s],
				[e, n],
				[w, n]
			] as [number, number][]) {
				pushSeg(
					lngLatDepthToMercator(lon, lat, 0, false, exag),
					lngLatDepthToMercator(lon, lat, floorKm, true, exag),
					GRID,
					postAlpha
				);
			}
		}

		if (active && tilted) {
			const aTop = lngLatDepthToMercator(active.a[0], active.a[1], 0, false, exag);
			const aBot = lngLatDepthToMercator(active.a[0], active.a[1], CURTAIN_KM, true, exag);
			const bBot = lngLatDepthToMercator(active.b[0], active.b[1], CURTAIN_KM, true, exag);
			const bTop = lngLatDepthToMercator(active.b[0], active.b[1], 0, false, exag);
			pushSeg(aTop, aBot, ACCENT, 110);
			pushSeg(aBot, bBot, ACCENT, 110);
			pushSeg(bBot, bTop, ACCENT, 110);
		}

		const scaffoldLines: LinePassData | null =
			segSrc.length > 0
				? {
						count: segSrc.length / 3,
						src: new Float32Array(segSrc),
						dst: new Float32Array(segDst),
						colors: new Uint8Array(segCol),
						widthPx: 1,
						opacity: 1,
						filterEnabled: false
					}
				: null;

		// 2. M6+ light rings
		let bigRings: CirclePassData | null = null;
		if (strong.length > 0) {
			const strokeColors = new Uint8Array(strong.length * 4);
			for (let i = 0; i < strong.length; i++) {
				const o = i * 4;
				strokeColors[o] = INK[0];
				strokeColors[o + 1] = INK[1];
				strokeColors[o + 2] = INK[2];
				strokeColors[o + 3] = inside && !inside.has(strong[i].id) ? 40 : 190;
			}
			bigRings = {
				count: strong.length,
				positions: bigGeometry.positions,
				radii: bigGeometry.radii,
				fillColors: strokeColors,
				strokeColors,
				filterVals: bigFilter,
				radiusScale: sizeScale,
				radiusAdd: 1.6,
				lineWidthPx: 1,
				filled: false,
				stroked: true,
				filterEnabled: true
			};
		}

		// 2b. Soft light: around the strongest quakes, and brighter around the open one
		const glows: CirclePassData[] = [];
		const glow = (
			positions: Float32Array,
			radii: Float32Array,
			colors: Uint8Array,
			radiusScale: number,
			filterVals: Float32Array | null
		): CirclePassData => ({
			count: radii.length,
			positions,
			radii,
			fillColors: colors,
			strokeColors: colors,
			filterVals,
			radiusScale,
			radiusAdd: 6,
			lineWidthPx: 0,
			filled: true,
			stroked: false,
			filterEnabled: filterVals !== null,
			glow: true
		});
		if (strong.length > 0) {
			const light = new Uint8Array(strong.length * 4);
			for (let i = 0; i < strong.length; i++) {
				const dim = inside && !inside.has(strong[i].id);
				light.set([...GLOW, dim ? 10 : dense ? 60 : 110], i * 4);
			}
			glows.push(glow(bigGeometry.positions, bigGeometry.radii, light, sizeScale * 6, bigFilter));
		}
		const lit = (selected ? lookup.get(selected) : undefined) ?? spotlight;
		if (lit)
			glows.push(
				glow(
					new Float32Array(lngLatDepthToMercator(lit.lon, lit.lat, lit.depth, tilted, exag)),
					new Float32Array([magRadius(lit.mag)]),
					new Uint8Array([...magClass(lit.mag).rgb, 170]),
					sizeScale * 12,
					null
				)
			);

		// 3. Playback arrival ripple rings
		let arrivals: CirclePassData | null = null;
		if (playing && !reducedMotion()) {
			const ripple = Math.max(playing.trail * 0.2, 1);
			const arrived = byTime.slice(firstAtOrAfter(playing.t - ripple), firstAtOrAfter(playing.t));
			if (arrived.length > 0) {
				const pos = new Float32Array(arrived.length * 3);
				const rad = new Float32Array(arrived.length);
				const col = new Uint8Array(arrived.length * 4);
				for (let i = 0; i < arrived.length; i++) {
					const q = arrived[i];
					const [mx, my, mz] = lngLatDepthToMercator(q.lon, q.lat, q.depth, tilted, exag);
					pos[i * 3] = mx;
					pos[i * 3 + 1] = my;
					pos[i * 3 + 2] = mz;
					const age = Math.min(1, Math.max(0, (playing.t - q.time) / ripple));
					rad[i] = magRadius(q.mag) * sizeScale + 2 + age * (6 + q.mag * 2.5);
					const [r, g, b] = magClass(q.mag).rgb;
					col[i * 4] = r;
					col[i * 4 + 1] = g;
					col[i * 4 + 2] = b;
					col[i * 4 + 3] = Math.round(230 * (1 - age));
				}
				arrivals = {
					count: arrived.length,
					positions: pos,
					radii: rad,
					fillColors: col,
					strokeColors: col,
					radiusScale: 1,
					radiusAdd: 0,
					lineWidthPx: 1.5,
					filled: false,
					stroked: true,
					filterEnabled: false
				};
				glows.push(
					glow(
						pos,
						new Float32Array(arrived.map((q) => magRadius(q.mag))),
						col,
						sizeScale * 7,
						null
					)
				);
			}
		}

		// 4. Overlay lines (spotlight tether + rubber-band draw line)
		const ovSrc: number[] = [];
		const ovDst: number[] = [];
		const ovCol: number[] = [];
		let ovWidth = 1.5;
		if (spotlight && tilted && spotlight.depth > 0) {
			const top = lngLatDepthToMercator(spotlight.lon, spotlight.lat, 0, false, exag);
			const bot = lngLatDepthToMercator(spotlight.lon, spotlight.lat, spotlight.depth, true, exag);
			ovSrc.push(top[0], top[1], top[2]);
			ovDst.push(bot[0], bot[1], bot[2]);
			ovCol.push(INK[0], INK[1], INK[2], 180);
		}
		if (start && cursor) {
			const p0 = lngLatDepthToMercator(start[0], start[1], 0, false, exag);
			const p1 = lngLatDepthToMercator(cursor[0], cursor[1], 0, false, exag);
			ovSrc.push(p0[0], p0[1], p0[2]);
			ovDst.push(p1[0], p1[1], p1[2]);
			ovCol.push(ACCENT[0], ACCENT[1], ACCENT[2], 220);
			ovWidth = 2;
		}
		const overlayLines: LinePassData | null =
			ovSrc.length > 0
				? {
						count: ovSrc.length / 3,
						src: new Float32Array(ovSrc),
						dst: new Float32Array(ovDst),
						colors: new Uint8Array(ovCol),
						widthPx: ovWidth,
						opacity: 1,
						filterEnabled: false
					}
				: null;

		// 5. Top rings: spotlight halo/ring, selected/hovered highlight, draw-start dot
		const topRings: CirclePassData[] = [];
		const singleCircle = (
			merc: [number, number, number],
			radiusPx: number,
			rgba: [number, number, number, number],
			filled: boolean,
			lineWidthPx: number
		): CirclePassData => {
			const col = new Uint8Array(rgba);
			return {
				count: 1,
				positions: new Float32Array(merc),
				radii: new Float32Array([radiusPx]),
				fillColors: col,
				strokeColors: col,
				radiusScale: 1,
				radiusAdd: 0,
				lineWidthPx,
				filled,
				stroked: !filled,
				filterEnabled: false
			};
		};

		if (spotlight) {
			const merc = lngLatDepthToMercator(
				spotlight.lon,
				spotlight.lat,
				spotlight.depth,
				tilted,
				exag
			);
			const r = magRadius(spotlight.mag) * sizeScale + 10;
			topRings.push(
				singleCircle(merc, r, [...SURFACE, 220], false, 5),
				singleCircle(merc, r, [...ACCENT, 255], false, 2)
			);
		}

		for (const id of [selected, hovered]) {
			const q = id ? lookup.get(id) : undefined;
			if (!q) continue;
			const merc = lngLatDepthToMercator(q.lon, q.lat, q.depth, tilted, exag);
			topRings.push(
				singleCircle(
					merc,
					magRadius(q.mag) * sizeScale + 3,
					[...INK, 255],
					false,
					q.id === selected ? 2 : 1.5
				)
			);
		}

		if (start && cursor) {
			topRings.push(
				singleCircle(
					lngLatDepthToMercator(start[0], start[1], 0, false, exag),
					5,
					[...ACCENT, 255],
					true,
					0
				)
			);
		}

		quakeLayer.setScene({
			geom,
			colors,
			filterVals,
			dense,
			sizeScale,
			dropAlpha,
			tiltAlpha,
			slabAlpha: faultsShown ? 1 : 0,
			exaggeration: exag,
			glows,
			filterRange,
			filterSoftRange,
			scaffoldLines,
			overlayLines,
			bigRings,
			arrivals,
			topRings,
			onFrameMatrix: updateProjectedLabels
		});
	});

	// Reframe the camera when the active cross-section changes (or closes).
	let hadSection = false;
	$effect(() => {
		const s = section;
		if (!mapReady || !map) return;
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

	// Orbit: turn the camera a little every frame.
	$effect(() => {
		if (!mapReady || !map || !orbiting) return;
		const m = map;
		// Unless a flight is under way, which would be cut short (and tilts the camera itself).
		if (m.getPitch() < ORBIT_MIN_PITCH && performance.now() >= cameraBusyUntil)
			m.easeTo({ pitch: ORBIT_MIN_PITCH, duration: cameraMove(900) });
		let frame = 0;
		let last = performance.now();
		const step = (now: number) => {
			const dt = Math.min(now - last, 50);
			last = now;
			if (now >= cameraBusyUntil) m.setBearing(m.getBearing() + dt * ORBIT_DEG_PER_MS);
			frame = requestAnimationFrame(step);
		};
		frame = requestAnimationFrame(step);
		const stop = () => (orbiting = false);
		const el = m.getCanvasContainer();
		const events = ['pointerdown', 'wheel', 'keydown'] as const;
		for (const e of events) el.addEventListener(e, stop, { passive: true });
		return () => {
			cancelAnimationFrame(frame);
			for (const e of events) el.removeEventListener(e, stop);
		};
	});

	/** Centre the camera on one quake (used when a quake is selected from a list or chart). */
	export function focus(q: Quake) {
		if (!map) return;
		const compact = compactScreen();
		const targetZoom =
			map.getPitch() >= 15
				? Math.max(map.getZoom(), compact ? 5.4 : 0)
				: Math.max(map.getZoom(), 6.5);
		const offset: [number, number] = compact ? [0, -Math.round(innerHeight * 0.24)] : [0, 0];
		map.easeTo({
			center: centreFor(q),
			zoom: targetZoom,
			offset,
			duration: cameraMove(800)
		});
	}

	/**
	 * Where to point the camera for a quake. In a tilted view a deep quake appears well below
	 * its spot on the surface, so aim part of the way there: both ends of its drop-line show.
	 */
	function centreFor(
		q: { lon: number; lat: number; depth?: number },
		bearing = map?.getBearing() ?? 0
	): LonLat {
		if (!map || map.getPitch() < 15) return [q.lon, q.lat];
		const seenBelow = (q.depth ?? 0) * exaggeration * Math.tan((map.getPitch() * Math.PI) / 180);
		return offsetKm(q, Math.min(seenBelow * 0.55, 380), bearing + 180);
	}

	/** Travel to a quake or place, for the tour and for search. */
	export function flyTo(at: { lon: number; lat: number; depth?: number }, zoom: number, ms = 2600) {
		if (!map) return;
		const compact = compactScreen();
		// While orbiting, keep turning during the flight, so it flows into the next slow circle.
		const bearing = map.getBearing() + (orbiting ? 14 : 0);
		map.easeTo({
			center: centreFor(at, bearing),
			bearing,
			zoom: compact ? zoom - 0.8 : zoom,
			pitch: orbiting ? Math.max(map.getPitch(), ORBIT_MIN_PITCH) : map.getPitch(),
			offset: compact ? [0, -Math.round(innerHeight * 0.2)] : [0, 0],
			duration: cameraMove(ms),
			easing: (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)
		});
	}

	/** Send P and S waves out from a quake. Nothing moves for people who asked for less motion. */
	export function startWaves(q: Pick<Quake, 'lon' | 'lat' | 'depth' | 'mag'>) {
		if (reducedMotion()) return;
		quakeLayer?.startWaves({
			lon: q.lon,
			lat: q.lat,
			depth: q.depth,
			mag: q.mag,
			rgb: magClass(q.mag).rgb
		});
	}

	export function stopWaves() {
		quakeLayer?.stopWaves();
	}
</script>

<svelte:head>
	<link rel="preload" href={workerUrl} as="script" crossorigin="anonymous" />
</svelte:head>

<div
	class="map"
	bind:this={container}
	role="region"
	aria-label="Map of earthquakes in the Philippines"
>
	<div class="map-labels" bind:this={labelOverlayEl} aria-hidden="true">
		{#if newest}
			{#key newest.id}
				<span class="newest" bind:this={newestEl} style="display:none"><i></i><i></i></span>
			{/key}
		{/if}
		{#each DEPTH_PLANES as d, i (d)}
			<span class="depth-label" bind:this={depthLabelEls[i]} style="display:none">{d} km</span>
		{/each}
		<span class="section-badge" bind:this={secLabelEls[0]} style="display:none">A</span>
		<span class="section-badge" bind:this={secLabelEls[1]} style="display:none">B</span>
	</div>

	{#if hoverTip}
		<div class="map-tooltip" style:left="{hoverTip.x + 14}px" style:top="{hoverTip.y + 14}px">
			{@html hoverTip.html}
		</div>
	{/if}
</div>

<style>
	.map {
		position: absolute;
		inset: 0;
		background: #0e0f12;
		isolation: isolate;
	}
	.map-labels {
		position: absolute;
		inset: 0;
		pointer-events: none;
		overflow: hidden;
		z-index: 1;
	}
	/* Two rings leave the newest quake a few times, then stop: enough to catch the eye. */
	.newest {
		position: absolute;
		top: 0;
		left: 0;
	}
	.newest i {
		position: absolute;
		inline-size: 56px;
		block-size: 56px;
		inset: -28px auto auto -28px;
		border: 1.5px solid #ecebe6;
		border-radius: 50%;
		opacity: 0;
		animation: newest 1.6s cubic-bezier(0.22, 1, 0.36, 1) 3;
	}
	.newest i + i {
		animation-delay: 0.35s;
	}
	@keyframes newest {
		from {
			transform: scale(0.12);
			opacity: 0.9;
		}
		to {
			transform: scale(1);
			opacity: 0;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.newest i {
			animation: none;
			opacity: 0.8;
			transform: scale(0.45);
		}
		.newest i + i {
			display: none;
		}
	}
	.depth-label {
		position: absolute;
		top: 0;
		left: 0;
		color: rgb(190 187 178);
		font-size: 11px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		will-change: transform;
	}
	.section-badge {
		position: absolute;
		top: 0;
		left: 0;
		background: #e4e1d8;
		color: #0e0f12;
		font-size: 13px;
		font-weight: 700;
		line-height: 1;
		padding: 3px 6px;
		border-radius: 4px;
		will-change: transform;
	}
	.map-tooltip {
		position: absolute;
		z-index: 3;
		pointer-events: none;
		background: rgba(19, 20, 23, 0.96);
		color: #ecebe6;
		font:
			13px/1.45 'Archivo Variable',
			system-ui,
			sans-serif;
		padding: 7px 10px;
		border-radius: 8px;
		border: 1px solid rgba(255, 255, 255, 0.12);
		max-width: 16rem;
	}
</style>
