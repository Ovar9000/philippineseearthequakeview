<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import type { PageProps } from './$types';
	import QuakeMap from '#lib/map/QuakeMap.svelte';
	import Filters from '#lib/ui/Filters.svelte';
	import Timeline from '#lib/ui/Timeline.svelte';
	import QuakeDetail from '#lib/ui/QuakeDetail.svelte';
	import NotableSpotlight from '#lib/ui/NotableSpotlight.svelte';
	import CrossSection from '#lib/ui/CrossSection.svelte';
	import { formatRelative } from '#lib/quakes/format.js';
	import {
		depthBand,
		DEPTH_MAX_KM,
		MAG_CLASSES,
		MAG_SLIDER,
		type DepthBand
	} from '#lib/quakes/region.js';
	import {
		CUSTOM_HALF_WIDTH_KM,
		projectOntoSection,
		SECTION_PRESETS,
		type LonLat,
		type Section
	} from '#lib/quakes/section.js';
	import { fromColumns } from '#lib/quakes/columns.js';
	import { currentDecade, decadesNewestFirst } from '#lib/quakes/history.js';
	import {
		findNotableForQuake,
		findQuakeForNotable,
		type NotableEvent,
		type NotableFile
	} from '#lib/quakes/notable.js';
	import type { Quake, QuakeFeed, TimeWindow } from '#lib/quakes/types.js';

	/** Short windows refresh every minute; a year or the full history barely changes. */
	const isLongWindow = (d: TimeWindow) => d === 'all' || d > 30;
	const refreshMs = (d: TimeWindow) => (isLongWindow(d) ? 15 * 60_000 : 60_000);
	const WINDOWS: { days: TimeWindow; label: string }[] = [
		{ days: 1, label: '24h' },
		{ days: 7, label: '7d' },
		{ days: 30, label: '30d' },
		{ days: 365, label: '1y' },
		{ days: 'all', label: 'All' }
	];
	const WINDOW_PHRASE: Record<string, string> = {
		1: 'last 24h',
		7: 'last 7d',
		30: 'last 30d',
		365: 'past year',
		all: 'since 1901'
	};

	/** Start of the "All" window: the catalogue's first quake is from December 1901. */
	const HISTORY_START = Date.UTC(1901, 0, 1);
	const DAY_MS = 86_400_000;

	let days = $state<TimeWindow>(30);
	/** Drone shot: the camera circles the islands until the user takes over. */
	let orbiting = $state(false);
	/** Smallest magnitude shown; MAG_SLIDER.min means "all sizes". */
	let magMin = $state<number>(MAG_SLIDER.min);
	/** Depth range shown, km; DEPTH_MAX_KM at the top includes anything deeper. */
	let depthRange = $state<[number, number]>([0, DEPTH_MAX_KM]);
	let showFaults = $state(true);
	let selectedId = $state<string | null>(null);

	// Panel state: open by default on desktop (collapsible for showcase), closed bottom sheet on mobile.
	let desktopOpen = $state(true);
	let mobileOpen = $state(false);
	let isCompact = $state(false);
	let panelTab = $state<'filters' | 'sections'>('filters');

	const controlsExpanded = $derived(isCompact ? mobileOpen : desktopOpen);

	function toggleControls() {
		if (isCompact) mobileOpen = !mobileOpen;
		else desktopOpen = !desktopOpen;
	}

	/** Notable Philippine earthquakes (NOAA NCEI + USGS + curated footage). */
	let notable = $state.raw<NotableEvent[]>([]);
	/** Spotlight pop-up triggered by timeline playback or clicking a notable marker. */
	let spotlight = $state<{ event: NotableEvent; fromPlayback: boolean; pinned: boolean } | null>(
		null
	);
	let holdSlow = $state(false);

	let { data }: PageProps = $props();

	const ssrFeed = untrack(() => data.initialFeed);
	const initialQuakes = ssrFeed ? fromColumns(ssrFeed.columns) : [];

	// $state.raw: the array is replaced wholesale on each refresh, never mutated,
	// so skip Svelte's deep proxy (which would be slow for thousands of rows).
	let quakes = $state.raw<Quake[]>(initialQuakes);
	let status = $state<'loading' | 'ok' | 'error'>(ssrFeed ? 'ok' : 'loading');
	let generated = $state(ssrFeed?.generated ?? 0);
	let now = $state(ssrFeed?.generated ?? Date.now());
	let usedInitialFeed = Boolean(ssrFeed);

	let mapRef: ReturnType<typeof QuakeMap> | undefined = $state();
	let timelineRef: ReturnType<typeof Timeline> | undefined = $state();

	onMount(() => {
		const mq = matchMedia('(max-width: 48rem)');
		const sync = () => (isCompact = mq.matches);
		sync();
		mq.addEventListener('change', sync);

		// Low-priority fetch: notable events are only needed for timeline markers & playback spotlights.
		fetch('/data/notable.json', { priority: 'low' } as RequestInit)
			.then((r) => (r.ok ? (r.json() as Promise<NotableFile>) : null))
			.then((file) => {
				if (file?.events) notable = file.events;
			})
			.catch(() => {});

		return () => mq.removeEventListener('change', sync);
	});

	// --- time ---------------------------------------------------------------------
	/** The loaded window, from the window buttons. */
	const domain = $derived<[number, number]>([
		days === 'all' ? HISTORY_START : now - days * DAY_MS,
		now
	]);
	/** A range picked on the timeline; null means "the whole window" (and follows it live). */
	let timeSelection = $state<[number, number] | null>(null);
	const timeRange = $derived<[number, number]>(
		timeSelection
			? [Math.max(timeSelection[0], domain[0]), Math.min(timeSelection[1], domain[1])]
			: domain
	);
	let playhead = $state<number | null>(null);
	let playing = $state(false);
	/** During playback the map shows the quakes of this much time before the playhead. */
	const trail = $derived(Math.max((timeRange[1] - timeRange[0]) / 15, 60 * 60_000));

	// --- filters --------------------------------------------------------------------
	const minMag = $derived(magMin <= MAG_SLIDER.min ? -Infinity : magMin);
	const inDepth = (q: Quake) =>
		q.depth >= depthRange[0] && (depthRange[1] >= DEPTH_MAX_KM || q.depth <= depthRange[1]);
	const inTime = (q: Quake) => q.time >= timeRange[0] && q.time <= timeRange[1];

	/** What the map gets: time is filtered on the GPU there, so the slider stays smooth. */
	const mapQuakes = $derived(quakes.filter((q) => q.mag >= minMag && inDepth(q)));
	/** Everything the text, counts and charts describe: all three filters. */
	const visible = $derived(mapQuakes.filter(inTime));

	// Legend counts, cross-filtered: each filter's counts respect the other filters only.
	const magCounts = $derived.by(() => {
		const c = MAG_CLASSES.map(() => 0);
		for (const q of quakes) {
			if (!inDepth(q) || !inTime(q)) continue;
			let i = MAG_CLASSES.length - 1;
			while (i > 0 && q.mag < MAG_CLASSES[i].min) i--;
			c[i]++;
		}
		return c;
	});
	const depthCounts = $derived.by(() => {
		const c: Record<DepthBand['key'], number> = { shallow: 0, intermediate: 0, deep: 0 };
		for (const q of quakes) if (q.mag >= minMag && inTime(q)) c[depthBand(q.depth).key]++;
		return c;
	});

	const rangeDate = new Intl.DateTimeFormat('en-PH', {
		year: 'numeric',
		month: 'short',
		day: 'numeric',
		timeZone: 'Asia/Manila'
	});
	const periodPhrase = $derived(
		timeSelection
			? `${rangeDate.format(timeRange[0])} – ${rangeDate.format(timeRange[1])}`
			: WINDOW_PHRASE[String(days)]
	);
	const selected = $derived(selectedId ? quakes.find((q) => q.id === selectedId) : undefined);
	/** If the selected quake matches a notable event, show the full spotlight instead of plain detail. */
	const selectedNotable = $derived(
		selected && notable.length > 0 ? findNotableForQuake(selected, notable) : null
	);
	/** Active notable spotlight: either playback/timeline-triggered or matched from the selected quake. */
	const activeSpotlight = $derived(
		spotlight
			? spotlight
			: selectedNotable
				? { event: selectedNotable, fromPlayback: false, pinned: true }
				: null
	);
	/** Quake object ringed on the map when a notable spotlight is active. */
	const spotlightQuake = $derived.by<Quake | null>(() => {
		if (!activeSpotlight) return null;
		const matched = findQuakeForNotable(activeSpotlight.event, quakes);
		if (matched) return matched;
		const e = activeSpotlight.event;
		return {
			id: e.id,
			source: e.usgsId ? `usgs:${e.usgsId}` : e.id,
			time: e.time,
			lat: e.lat,
			lon: e.lon,
			depth: e.depth ?? 15,
			mag: e.mag,
			magType: 'Mw',
			region: e.title,
			author: 'NOAA',
			updated: e.time
		};
	});
	const largest = $derived(
		visible.reduce<Quake | undefined>((a, q) => (!a || q.mag > a.mag ? q : a), undefined)
	);
	const deepest = $derived(
		visible.reduce<Quake | undefined>((a, q) => (!a || q.depth > a.depth ? q : a), undefined)
	);

	// Cross-section state: a preset id, or 'custom' for a line the user drew.
	let sectionId = $state<string | null>(null);
	let customSection = $state<Section | null>(null);
	let drawing = $state(false);
	let hoveredId = $state<string | null>(null);

	const section = $derived(
		sectionId === 'custom'
			? customSection
			: (SECTION_PRESETS.find((s) => s.id === sectionId) ?? null)
	);
	const hasActiveFilters = $derived(
		magMin > MAG_SLIDER.min ||
			depthRange[0] > 0 ||
			depthRange[1] < DEPTH_MAX_KM ||
			!showFaults ||
			!!section
	);
	const sectionPoints = $derived(section ? projectOntoSection(visible, section) : []);
	const inSection = $derived(section ? new Set(sectionPoints.map((p) => p.quake.id)) : null);

	function toggleSection(id: string) {
		drawing = false;
		sectionId = sectionId === id ? null : id;
		if (isCompact) mobileOpen = false;
	}

	function startDrawing() {
		sectionId = null;
		drawing = true;
		if (isCompact) mobileOpen = false;
	}

	function finishDrawing(a: LonLat, b: LonLat) {
		drawing = false;
		customSection = {
			id: 'custom',
			name: 'Your line',
			description:
				'A slice you drew. Try a line across a trench, at right angles to it, to see the sinking plate.',
			a,
			b,
			halfWidthKm: CUSTOM_HALF_WIDTH_KM
		};
		sectionId = 'custom';
	}

	let controller: AbortController | undefined;
	let origin = $state<QuakeFeed['origin'] | null>(ssrFeed?.origin ?? null);
	let errorMessage = $state('');
	/** While loading full history: how many decades have arrived. */
	let progress = $state<{ done: number; total: number } | null>(null);
	/** Full history, one entry per decade, so a refresh only re-fetches the current decade. */
	let decades = new Map<number, Quake[]>();

	async function getFeed(url: string, signal: AbortSignal): Promise<QuakeFeed> {
		const res = await fetch(url, { signal });
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as {
				message?: string;
				error?: string;
			} | null;
			throw new Error(body?.message ?? body?.error ?? `Request failed (${res.status})`);
		}
		return res.json();
	}

	const flattenDecades = () => [...decades.values()].flat();

	async function load(d: TimeWindow, refresh = false) {
		controller?.abort();
		controller = new AbortController();
		const { signal } = controller;
		try {
			if (d === 'all') {
				// Full history: one cacheable request per decade, newest first.
				// Coalesce rapid arrivals (~70 ms) so we don't re-sort & re-upload GPU buffers
				// 13 separate times when cached decades finish within milliseconds of each other.
				const wanted = refresh ? [currentDecade()] : decadesNewestFirst();
				if (!refresh) {
					decades = new Map();
					progress = { done: 0, total: wanted.length };
				}
				let flushTimer: ReturnType<typeof setTimeout> | null = null;
				const flush = () => {
					if (flushTimer) {
						clearTimeout(flushTimer);
						flushTimer = null;
					}
					if (!signal.aborted) quakes = flattenDecades();
				};
				await Promise.all(
					wanted.map(async (decade) => {
						const feed = await getFeed(`/api/history/${decade}`, signal);
						decades.set(decade, fromColumns(feed.columns));
						generated = feed.generated;
						origin = feed.origin;
						if (progress) progress = { ...progress, done: progress.done + 1 };
						if (!flushTimer) flushTimer = setTimeout(flush, 70);
					})
				);
				flush();
				progress = null;
			} else {
				const feed = await getFeed(`/api/quakes?days=${d}`, signal);
				quakes = fromColumns(feed.columns);
				generated = feed.generated;
				origin = feed.origin;
			}
			status = 'ok';
			errorMessage = '';
		} catch (err) {
			if ((err as Error).name === 'AbortError') return;
			status = 'error';
			errorMessage = (err as Error).message;
			progress = null;
		}
	}

	// Load when the time window changes, then refresh while the tab is visible.
	$effect(() => {
		const d = days;
		const skipInitial = usedInitialFeed && d === 30;
		if (skipInitial) {
			usedInitialFeed = false;
		} else {
			status = 'loading';
			timeSelection = null;
			playing = false;
			playhead = null;
			spotlight = null;
			holdSlow = false;
			load(d);
		}

		const every = refreshMs(d);
		const timer = setInterval(() => {
			now = Date.now();
			if (document.visibilityState === 'visible') load(d, true);
		}, every);

		const onVisible = () => {
			if (document.visibilityState === 'visible' && Date.now() - generated > every) load(d, true);
		};
		document.addEventListener('visibilitychange', onVisible);

		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisible);
			controller?.abort();
		};
	});

	function pick(q: Quake | undefined) {
		if (!q) return;
		spotlight = null;
		selectedId = q.id;
		mapRef?.focus(q);
	}

	function handleMapSelect(id: string | null) {
		spotlight = null;
		holdSlow = false;
		selectedId = id;
		if (id && isCompact) mobileOpen = false;
	}

	function handlePlaybackNotable(event: NotableEvent) {
		if (spotlight?.pinned) return;
		spotlight = { event, fromPlayback: true, pinned: false };
	}

	function handleSlowEnd() {
		if (spotlight && !spotlight.pinned && !holdSlow) {
			spotlight = null;
		}
	}

	function handlePickNotable(event: NotableEvent) {
		selectedId = null;
		if (isCompact) mobileOpen = false;
		spotlight = { event, fromPlayback: false, pinned: true };
		const matched = findQuakeForNotable(event, quakes);
		if (matched) {
			mapRef?.focus(matched);
		} else {
			mapRef?.focus({
				id: event.id,
				source: event.id,
				time: event.time,
				lat: event.lat,
				lon: event.lon,
				depth: event.depth ?? 15,
				mag: event.mag,
				magType: 'Mw',
				region: event.title,
				author: 'NOAA',
				updated: event.time
			});
		}
	}

	function closeSpotlight() {
		spotlight = null;
		selectedId = null;
		holdSlow = false;
		timelineRef?.resumeSpeed();
	}

	function handleWatchFootage() {
		if (spotlight) spotlight = { ...spotlight, pinned: true, fromPlayback: false };
		timelineRef?.pause();
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			if (drawing) drawing = false;
			else if (mobileOpen) mobileOpen = false;
		}
	}
</script>

<svelte:window {onkeydown} />

<svelte:head>
	<title>Philippine Earthquake Atlas</title>
	<meta
		name="description"
		content="Earthquakes in the Philippines on a chart map, showing how deep underground each one struck from 1901 to today."
	/>
</svelte:head>

<main class:has-section={!!section} class:rail-collapsed={!desktopOpen}>
	<QuakeMap
		bind:this={mapRef}
		quakes={mapQuakes}
		{selectedId}
		{hoveredId}
		{spotlightQuake}
		{section}
		{inSection}
		{drawing}
		{showFaults}
		time={{ origin: domain[0], range: timeRange }}
		play={playhead !== null ? { t: playhead, trail } : null}
		bind:orbiting
		onselect={handleMapSelect}
		ondraw={finishDrawing}
	/>

	<!-- Non-blurred wrapper keeps topbar + desktop rail stacked with zero overlap at any text size,
	     while still letting the mobile bottom sheet fix cleanly to the viewport. -->
	<div class="chrome-left">
		<!-- Compact persistent header: top-left card on desktop, single slim bar on mobile. -->
		<header class="panel topbar">
			<div class="brand">
				<h1>Philippine Earthquake Atlas</h1>
				<p class="summary" aria-live="polite">
					{#if status === 'loading' && quakes.length === 0}
						Loading…
					{:else if visible.length === 0}
						No matches ({periodPhrase})
					{:else}
						<strong>{visible.length.toLocaleString()}</strong>
						<span class="period"> · {periodPhrase}</span>
						{#if largest}
							·
							<button type="button" class="link" onclick={() => pick(largest)}>
								M{largest.mag.toFixed(1)}
							</button>
						{/if}
						{#if deepest}
							·
							<button type="button" class="link" onclick={() => pick(deepest)}>
								{deepest.depth.toFixed(0)} km
							</button>
						{/if}
					{/if}
					{#if progress}
						<span class="updating"> ({progress.done}/{progress.total})</span>
					{/if}
				</p>
			</div>

			<div class="top-actions">
				<button
					type="button"
					class="tool-btn"
					aria-pressed={orbiting}
					onclick={() => (orbiting = !orbiting)}
				>
					<svg viewBox="0 0 20 20" aria-hidden="true">
						<ellipse cx="10" cy="11" rx="7.5" ry="3.5" />
						<path d="M15.5 6.2 L17.6 8.3 L14.8 9" />
						<circle cx="10" cy="7" r="1.6" />
					</svg>
					<span>Orbit</span>
				</button>

				<button
					type="button"
					class="tool-btn controls-toggle"
					aria-expanded={controlsExpanded}
					aria-controls="controls-panel"
					onclick={toggleControls}
				>
					<svg viewBox="0 0 20 20" aria-hidden="true">
						<path d="M3 6h14M6 10h8M8 14h4" />
					</svg>
					<span>{controlsExpanded && !isCompact ? 'Hide' : 'Controls'}</span>
					{#if hasActiveFilters && !controlsExpanded}
						<span class="active-dot" aria-hidden="true"></span>
					{/if}
				</button>
			</div>
		</header>

		{#if mobileOpen}
			<button
				type="button"
				class="sheet-scrim"
				aria-label="Close controls"
				onclick={() => (mobileOpen = false)}
			></button>
		{/if}

		<!-- Organized controls: calm left rail on desktop, clean slide-up bottom sheet on mobile. -->
		<aside
			id="controls-panel"
			class="panel controls-sheet"
			class:desktop-closed={!desktopOpen}
			class:mobile-open={mobileOpen}
			aria-label="Earthquake filters and cross-sections"
		>
			<div class="sheet-head">
				<h2>Controls</h2>
				<button
					type="button"
					class="icon-close"
					aria-label="Close controls"
					onclick={() => (mobileOpen = false)}
				>
					<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
				</button>
			</div>

			<fieldset class="segmented">
				<legend>Time window</legend>
				<div class="options">
					{#each WINDOWS as w (w.days)}
						<label>
							<input type="radio" name="window" value={w.days} bind:group={days} />{w.label}
						</label>
					{/each}
				</div>
			</fieldset>

			<fieldset class="segmented tabs">
				<legend class="visually-hidden">Control section</legend>
				<div class="options">
					<label>
						<input type="radio" name="panel-tab" value="filters" bind:group={panelTab} />
						Filters
					</label>
					<label>
						<input type="radio" name="panel-tab" value="sections" bind:group={panelTab} />
						Cross-section{#if section}<span class="tab-dot" aria-hidden="true"></span>{/if}
					</label>
				</div>
			</fieldset>

			{#if panelTab === 'filters'}
				<div class="tab-pane">
					<Filters {magCounts} {depthCounts} bind:magMin bind:depthRange />

					<label class="switch">
						<input type="checkbox" role="switch" bind:checked={showFaults} />
						<span class="track" aria-hidden="true"></span>
						<span>
							Faults, trenches and volcanoes
							<span class="switch-note">Plate boundaries and active volcanic arc</span>
						</span>
					</label>
				</div>
			{:else}
				<div class="tab-pane sections" role="group" aria-labelledby="sections-label">
					<p id="sections-label" class="section-desc">
						Slice through the crust along a trench to view the sinking tectonic slab from the side.
					</p>
					<div class="section-buttons">
						{#each SECTION_PRESETS as s (s.id)}
							<button
								type="button"
								class="chip"
								aria-pressed={sectionId === s.id}
								onclick={() => toggleSection(s.id)}
							>
								{s.name}
							</button>
						{/each}
						<button
							type="button"
							class="chip"
							aria-pressed={drawing || sectionId === 'custom'}
							onclick={() => (drawing ? (drawing = false) : startDrawing())}
						>
							{drawing ? 'Cancel drawing' : 'Draw your own'}
						</button>
					</div>
				</div>
			{/if}

			<details class="credits">
				<summary>
					<span>Data sources &amp; notes</span>
					{#if status === 'error'}
						<span class="warn">Offline</span>
					{:else if generated}
						<span class="meta-time">{formatRelative(generated, now)}</span>
					{/if}
				</summary>
				<div class="credits-body">
					{#if status === 'error'}
						<p class="warn" role="status">
							{errorMessage || "Couldn't load earthquakes."}
							{#if quakes.length > 0}Showing cached data.{/if}
						</p>
					{:else if generated}
						<p>
							Updated {formatRelative(generated, now)}; refreshes every
							{isLongWindow(days) ? '15 minutes' : 'minute'}. Depth shown at 2× scale.
							{#if origin === 'emsc'}
								Live from EMSC (no database set up).
							{/if}
						</p>
					{/if}
					<p>
						Quakes from
						<a href="https://www.phivolcs.dost.gov.ph/" target="_blank" rel="noopener noreferrer">
							PHIVOLCS
						</a>
						via
						<a href="https://www.seismicportal.eu/" target="_blank" rel="noopener noreferrer">
							EMSC
						</a>,
						<a href="https://www.isc.ac.uk/" target="_blank" rel="noopener noreferrer">ISC</a> and
						<a href="https://earthquake.usgs.gov/" target="_blank" rel="noopener noreferrer">
							USGS
						</a>; impact from
						<a href="https://www.ngdc.noaa.gov/hazel/" target="_blank" rel="noopener noreferrer">
							NOAA NCEI
						</a>. Faults from
						<a
							href="https://github.com/GEMScienceTools/gem-global-active-faults"
							target="_blank"
							rel="noopener noreferrer"
						>
							GEM
						</a>
						(CC BY-SA 4.0); coastline from
						<a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener noreferrer">
							Natural Earth
						</a>. Not an official warning service.
					</p>
					<p>
						Made by
						<a href="https://masba.tech" target="_blank" rel="noopener">masba.tech</a>.
					</p>
				</div>
			</details>
		</aside>
	</div>

	{#if drawing}
		<div class="panel draw-banner" role="status">
			<span>Tap or click point A, then point B on the map.</span>
			<button type="button" class="link" onclick={() => (drawing = false)}>Cancel</button>
		</div>
	{/if}

	<div class="panel dock">
		<Timeline
			bind:this={timelineRef}
			quakes={mapQuakes}
			{notable}
			{domain}
			range={timeRange}
			bind:playhead
			bind:playing
			{holdSlow}
			onrange={(r) => (timeSelection = r[0] <= domain[0] && r[1] >= domain[1] ? null : r)}
			onnotable={handlePlaybackNotable}
			onslowend={handleSlowEnd}
			onpicknotable={handlePickNotable}
		/>
	</div>

	{#if section}
		<aside class="panel xsec" aria-label="Cross-section chart">
			<CrossSection
				{section}
				points={sectionPoints}
				{selectedId}
				{hoveredId}
				widenLabel={days === 'all'
					? null
					: days === 365
						? 'Show all years (since 1901)'
						: 'Show 1 year for a fuller picture'}
				onhover={(id) => (hoveredId = id)}
				onselect={(id) => handleMapSelect(id)}
				onwiden={() => (days = days === 365 ? 'all' : 365)}
				onclose={() => (sectionId = null)}
			/>
		</aside>
	{/if}

	{#if activeSpotlight}
		<aside
			class="panel detail spotlight-panel"
			aria-label="Notable earthquake spotlight"
			aria-live="polite"
		>
			<NotableSpotlight
				event={activeSpotlight.event}
				fromPlayback={activeSpotlight.fromPlayback}
				onwatch={handleWatchFootage}
				onfocus={spotlightQuake ? () => mapRef?.focus(spotlightQuake) : undefined}
				onhold={(h) => (holdSlow = h)}
				onclose={closeSpotlight}
			/>
		</aside>
	{:else if selected}
		<aside class="panel detail" aria-label="Earthquake details">
			<QuakeDetail quake={selected} onclose={() => (selectedId = null)} />
		</aside>
	{/if}
</main>

<style>
	main {
		position: fixed;
		inset: 0;
		--xsec-h: 20rem;
		--dock-h: 7.4rem;
		--edge: 0.75rem;
		--rail-w: 19.5rem;
		/* Room on the right of the timeline for the map's zoom/tilt buttons. */
		--controls-w: 3.4rem;
	}

	.panel {
		position: absolute;
		z-index: 1;
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: var(--radius);
		padding: 0.95rem 1.05rem;
		backdrop-filter: blur(14px) saturate(1.2);
		box-shadow: 0 18px 50px rgb(0 0 0 / 0.45);
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-width: thin;
		scrollbar-color: rgb(255 255 255 / 0.25) transparent;
	}

	.chrome-left {
		position: absolute;
		z-index: 2;
		inset-block-start: max(var(--edge), env(safe-area-inset-top, 0px));
		inset-inline-start: max(var(--edge), env(safe-area-inset-left, 0px));
		inline-size: min(var(--rail-w), calc(100dvw - 2 * var(--edge)));
		max-block-size: calc(100dvh - 2 * var(--edge));
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		pointer-events: none;
	}

	/* --- Topbar: calm masthead on desktop, single-row header on mobile --- */
	.topbar {
		position: static;
		pointer-events: auto;
		flex-shrink: 0;
		padding: 0.8rem 0.95rem;
		display: grid;
		gap: 0.5rem;
		overflow: visible;
	}
	.brand {
		display: grid;
		gap: 0.2rem;
		min-inline-size: 0;
	}
	h1 {
		margin: 0;
		font-size: 1.18rem;
		font-weight: 640;
		font-stretch: 118%;
		letter-spacing: -0.015em;
		line-height: 1.15;
		text-wrap: balance;
	}
	.summary {
		margin: 0;
		color: var(--ink-secondary);
		font-size: 0.84rem;
		line-height: 1.35;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.summary strong {
		color: var(--ink);
		font-weight: 600;
	}
	.updating {
		color: var(--ink-muted);
	}
	.top-actions {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}
	.tool-btn {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		min-block-size: var(--target-size);
		padding: 0.2rem 0.65rem;
		border: 1px solid var(--line);
		border-radius: 999px;
		background: transparent;
		color: var(--ink-secondary);
		font: inherit;
		font-size: 0.82rem;
		cursor: pointer;
	}
	.tool-btn svg {
		inline-size: 0.98rem;
		block-size: 0.98rem;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.5;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.tool-btn[aria-pressed='true'],
	.tool-btn[aria-expanded='true'] {
		background: var(--accent-soft);
		color: var(--ink);
		border-color: rgb(228 225 216 / 0.45);
	}
	@media (hover: hover) {
		.tool-btn:hover {
			color: var(--ink);
			border-color: var(--ink-muted);
		}
	}
	.active-dot {
		inline-size: 6px;
		block-size: 6px;
		border-radius: 50%;
		background: #fc69ab;
	}

	/* --- Controls panel: sits below topbar on desktop, slides up as a sheet on mobile --- */
	.controls-sheet {
		position: static;
		pointer-events: auto;
		min-block-size: 0;
		display: grid;
		gap: 0.85rem;
		align-content: start;
	}
	.controls-sheet.desktop-closed {
		display: none;
	}
	.sheet-head {
		display: none;
	}
	.sheet-scrim {
		display: none;
	}

	.draw-banner {
		z-index: 3;
		inset-block-start: max(var(--edge), env(safe-area-inset-top, 0px));
		inset-inline-start: 50%;
		translate: -50% 0;
		padding: 0.55rem 0.9rem;
		display: flex;
		align-items: center;
		gap: 0.75rem;
		font-size: 0.84rem;
		color: var(--ink);
		overflow: visible;
	}

	.detail {
		z-index: 2;
		inset-block-start: max(var(--edge), env(safe-area-inset-top, 0px));
		inset-inline-end: max(var(--edge), env(safe-area-inset-right, 0px));
		inline-size: min(20rem, calc(100dvw - 2 * var(--edge)));
		max-block-size: calc(100dvh - var(--dock-h) - 3 * var(--edge));
	}
	.spotlight-panel {
		inline-size: min(23rem, calc(100dvw - 2 * var(--edge)));
	}

	/* Timeline dock along the bottom, between the rail and the map controls. */
	.dock {
		inset-block-end: max(var(--edge), env(safe-area-inset-bottom, 0px));
		inset-inline-start: calc(var(--rail-w) + 2 * var(--edge));
		inset-inline-end: calc(var(--controls-w) + 2 * var(--edge));
		block-size: var(--dock-h);
		padding: 0.65rem 0.9rem 0.5rem;
		overflow: visible;
	}
	.rail-collapsed .dock,
	.rail-collapsed .xsec {
		inset-inline-start: max(var(--edge), env(safe-area-inset-left, 0px));
	}

	/* Cross-section chart sits above the timeline. */
	.xsec {
		inset-block-end: calc(var(--dock-h) + 2 * var(--edge));
		inset-inline-start: calc(var(--rail-w) + 2 * var(--edge));
		inset-inline-end: max(var(--edge), env(safe-area-inset-right, 0px));
		max-block-size: var(--xsec-h);
		padding-block: 0.8rem;
	}
	.has-section .detail {
		max-block-size: calc(100dvh - var(--xsec-h) - var(--dock-h) - 4 * var(--edge));
	}

	/* Medium screens: timeline and chart span full width; left rail stops above them. */
	@media (max-width: 64rem) and (min-width: 48.0625rem) {
		.dock,
		.xsec {
			inset-inline-start: max(var(--edge), env(safe-area-inset-left, 0px));
		}
		.chrome-left {
			max-block-size: calc(100dvh - var(--dock-h) - 3 * var(--edge));
		}
		.has-section .chrome-left {
			max-block-size: calc(100dvh - var(--xsec-h) - var(--dock-h) - 4 * var(--edge));
		}
	}

	/* Mobile & narrow tablets: slim single-row top bar + slide-up bottom sheet controls.
	   Leaves ~80% of the viewport open for the interactive 3D map. */
	@media (max-width: 48rem) {
		main {
			--edge: 0.5rem;
			--dock-h: 6.4rem;
			--xsec-h: 16.5rem;
		}
		.chrome-left {
			inset-inline: max(var(--edge), env(safe-area-inset-left, 0px));
			inline-size: auto;
			max-block-size: none;
		}
		.topbar {
			padding: 0.5rem 0.65rem;
			grid-template-columns: 1fr auto;
			align-items: center;
			gap: 0.4rem;
		}
		h1 {
			font-size: 0.92rem;
			font-stretch: 90%;
			letter-spacing: -0.02em;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}
		.summary {
			font-size: 0.78rem;
		}
		.summary .period {
			display: none;
		}
		.top-actions {
			gap: 0.3rem;
		}
		.tool-btn {
			padding: 0.2rem 0.48rem;
			font-size: 0.77rem;
		}

		.draw-banner {
			inset-block-start: calc(max(var(--edge), env(safe-area-inset-top, 0px)) + 4.1rem);
			inline-size: calc(100dvw - 2 * var(--edge));
			justify-content: space-between;
		}

		.sheet-scrim {
			display: block;
			pointer-events: auto;
			position: fixed;
			inset: 0;
			z-index: 3;
			border: 0;
			padding: 0;
			background: rgb(8 9 12 / 0.52);
			cursor: pointer;
		}
		.controls-sheet,
		.controls-sheet.desktop-closed {
			display: none;
		}
		.controls-sheet.mobile-open {
			display: grid;
			position: fixed;
			z-index: 4;
			inset-block-start: auto;
			inset-block-end: max(var(--edge), env(safe-area-inset-bottom, 0px));
			inset-inline: max(var(--edge), env(safe-area-inset-left, 0px));
			inline-size: auto;
			max-block-size: 74dvh;
			padding: 0.95rem 1rem 1.05rem;
			opacity: 1;
			translate: 0 0;
			transition:
				opacity 180ms cubic-bezier(0.22, 1, 0.36, 1),
				translate 200ms cubic-bezier(0.22, 1, 0.36, 1);
		}
		.sheet-head {
			display: flex;
			justify-content: space-between;
			align-items: center;
		}
		.sheet-head h2 {
			margin: 0;
			font-size: 0.98rem;
			font-weight: 620;
		}

		.dock {
			inset-inline: max(var(--edge), env(safe-area-inset-left, 0px));
			padding: 0.5rem 0.7rem 0.4rem;
		}
		.xsec {
			inset-inline: max(var(--edge), env(safe-area-inset-left, 0px));
		}
		.detail,
		.spotlight-panel {
			inset-block-start: auto;
			inset-block-end: calc(var(--dock-h) + 2 * var(--edge));
			inset-inline: max(var(--edge), env(safe-area-inset-left, 0px));
			inline-size: auto;
			/* Under half the screen, so the quake it describes stays in view above it. */
			max-block-size: 46dvh;
		}
		.has-section .detail {
			inset-block-end: calc(var(--xsec-h) + var(--dock-h) + 3 * var(--edge));
			max-block-size: 36dvh;
		}
	}

	@starting-style {
		@media (max-width: 48rem) {
			.controls-sheet.mobile-open {
				opacity: 0;
				translate: 0 18px;
			}
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.controls-sheet.mobile-open {
			translate: none;
			transition-duration: 80ms;
		}
	}

	.icon-close {
		display: grid;
		place-items: center;
		min-inline-size: var(--target-size);
		min-block-size: var(--target-size);
		padding: 0;
		border: 1px solid var(--line);
		border-radius: 8px;
		background: transparent;
		color: var(--ink-secondary);
		cursor: pointer;
	}
	.icon-close svg {
		inline-size: 1rem;
		block-size: 1rem;
		stroke: currentColor;
		stroke-width: 1.6;
		stroke-linecap: round;
	}

	.link {
		padding: 0;
		border: 0;
		background: none;
		color: var(--ink);
		font: inherit;
		font-weight: 600;
		text-decoration: underline;
		text-decoration-color: var(--accent);
		text-decoration-thickness: 1.5px;
		text-underline-offset: 2px;
		cursor: pointer;
	}
	@media (hover: hover) {
		.link:hover {
			color: var(--accent);
		}
	}

	.visually-hidden {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	.segmented input,
	.switch input {
		position: absolute;
		opacity: 0;
		pointer-events: none;
	}

	/* Segmented controls built from native radio buttons. */
	.segmented {
		margin: 0;
		padding: 0;
		border: 0;
		min-inline-size: 0;
	}
	.segmented legend {
		padding: 0;
		margin: 0 0 0.4rem;
		font-size: 0.8rem;
		font-weight: 600;
		color: var(--ink-secondary);
	}
	.segmented .options {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: 1fr;
		gap: 2px;
		padding: 2px;
		border-radius: 9px;
		background: var(--well);
	}
	.segmented label {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.35rem;
		min-block-size: var(--target-size);
		padding-inline: 0.3rem;
		white-space: nowrap;
		border-radius: 7px;
		font-size: 0.82rem;
		color: var(--ink-secondary);
		cursor: pointer;
		user-select: none;
	}
	.segmented label:has(input:checked) {
		background: var(--raised);
		color: var(--ink);
		font-weight: 600;
	}
	.segmented label:has(input:focus-visible) {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}
	@media (hover: hover) {
		.segmented label:hover:not(:has(input:checked)) {
			color: var(--ink);
		}
	}
	.tab-dot {
		inline-size: 6px;
		block-size: 6px;
		border-radius: 50%;
		background: #fc69ab;
	}

	.tab-pane {
		display: grid;
		gap: 0.9rem;
	}

	/* On/off switch on a native checkbox (role="switch"). */
	.switch {
		display: grid;
		grid-template-columns: auto 1fr;
		align-items: start;
		gap: 0.65rem;
		padding-block-start: 0.8rem;
		border-block-start: 1px solid var(--line);
		font-size: 0.85rem;
		cursor: pointer;
		user-select: none;
	}
	.track {
		position: relative;
		inline-size: 2.1rem;
		block-size: 1.2rem;
		margin-block-start: 0.1rem;
		border-radius: 999px;
		background: var(--well);
		box-shadow: inset 0 0 0 1px var(--line);
		transition: background 150ms ease;
	}
	.track::after {
		content: '';
		position: absolute;
		inset-block-start: 0.2rem;
		inset-inline-start: 0.2rem;
		inline-size: 0.8rem;
		block-size: 0.8rem;
		border-radius: 50%;
		background: var(--ink-muted);
		transition: translate 150ms ease;
	}
	.switch input:checked + .track {
		background: rgb(228 225 216 / 0.35);
	}
	.switch input:checked + .track::after {
		translate: 0.9rem 0;
		background: var(--ink);
	}
	.switch input:focus-visible + .track {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.switch-note {
		display: block;
		font-size: 0.75rem;
		color: var(--ink-muted);
	}

	.section-desc {
		margin: 0;
		font-size: 0.82rem;
		line-height: 1.45;
		color: var(--ink-secondary);
		text-wrap: pretty;
	}
	.section-buttons {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
	}
	.chip {
		min-block-size: var(--target-size);
		padding: 0.25rem 0.75rem;
		border: 1px solid var(--line);
		border-radius: 999px;
		background: transparent;
		color: var(--ink-secondary);
		font: inherit;
		font-size: 0.84rem;
		cursor: pointer;
	}
	.chip[aria-pressed='true'] {
		background: rgb(228 225 216 / 0.16);
		color: var(--ink);
		border-color: rgb(228 225 216 / 0.6);
	}
	@media (hover: hover) {
		.chip:hover {
			color: var(--ink);
			border-color: var(--ink-muted);
		}
	}

	/* Secondary credits tucked into native <details> so the panel stays clean. */
	.credits {
		padding-block-start: 0.7rem;
		border-block-start: 1px solid var(--line);
		font-size: 0.76rem;
		color: var(--ink-muted);
	}
	.credits summary {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		min-block-size: var(--target-size);
		cursor: pointer;
		color: var(--ink-secondary);
		list-style: none;
	}
	.credits summary::-webkit-details-marker {
		display: none;
	}
	.credits summary::before {
		content: '▸';
		color: var(--ink-muted);
		font-size: 0.72rem;
		transition: rotate 140ms ease;
	}
	.credits[open] summary::before {
		rotate: 90deg;
	}
	.credits summary > span:first-child {
		margin-inline-end: auto;
	}
	.meta-time {
		color: var(--ink-muted);
	}
	.credits-body {
		display: grid;
		gap: 0.35rem;
		padding-block-start: 0.45rem;
		line-height: 1.45;
	}
	.credits-body p {
		margin: 0;
		text-wrap: pretty;
	}
	.credits-body a {
		color: var(--ink-secondary);
		text-underline-offset: 2px;
	}
	.warn {
		color: #f0b37a;
	}

	@media (prefers-reduced-motion: reduce) {
		.track,
		.track::after,
		.credits summary::before {
			transition: none;
		}
	}
</style>
