<script lang="ts">
	import QuakeMap from '#lib/map/QuakeMap.svelte';
	import Filters from '#lib/ui/Filters.svelte';
	import Timeline from '#lib/ui/Timeline.svelte';
	import QuakeDetail from '#lib/ui/QuakeDetail.svelte';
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
	import type { MapView, Quake, QuakeFeed, TimeWindow } from '#lib/quakes/types.js';

	/** Short windows refresh every minute; a year or the full history barely changes. */
	const isLongWindow = (d: TimeWindow) => d === 'all' || d > 30;
	const refreshMs = (d: TimeWindow) => (isLongWindow(d) ? 15 * 60_000 : 60_000);
	const WINDOWS: { days: TimeWindow; label: string }[] = [
		{ days: 1, label: '24 h' },
		{ days: 7, label: '7 days' },
		{ days: 30, label: '30 days' },
		{ days: 365, label: '1 year' },
		{ days: 'all', label: 'All' }
	];
	const VIEWS: { value: MapView; label: string; note: string }[] = [
		{ value: 'depth', label: 'Underground', note: 'Each quake at its true depth' },
		{ value: 'map', label: 'Surface', note: 'Where it shook, seen from above' }
	];
	/** "216 earthquakes in the last 30 days…" */
	const WINDOW_PHRASE: Record<string, string> = {
		1: 'in the last 24 hours',
		7: 'in the last 7 days',
		30: 'in the last 30 days',
		365: 'in the past year',
		all: 'since 1901'
	};

	/** Start of the "All" window: the catalogue's first quake is from December 1901. */
	const HISTORY_START = Date.UTC(1901, 0, 1);
	const DAY_MS = 86_400_000;

	let days = $state<TimeWindow>(30);
	// The underground view is the point of the atlas, so it's where you land.
	let view = $state<MapView>('depth');
	/** Drone shot: the camera circles the islands until the user takes over. */
	let orbiting = $state(false);
	/** Dive: the camera drops level with the ground to look sideways into it. */
	let diving = $state(false);

	function toggleDive() {
		diving = !diving;
		if (diving) view = 'depth';
	}
	/** Smallest magnitude shown; MAG_SLIDER.min means "all sizes". */
	let magMin = $state<number>(MAG_SLIDER.min);
	/** Depth range shown, km; DEPTH_MAX_KM at the top includes anything deeper. */
	let depthRange = $state<[number, number]>([0, DEPTH_MAX_KM]);
	let showFaults = $state(true);
	let selectedId = $state<string | null>(null);

	// $state.raw: the array is replaced wholesale on each refresh, never mutated,
	// so skip Svelte's deep proxy (which would be slow for thousands of rows).
	let quakes = $state.raw<Quake[]>([]);
	let status = $state<'loading' | 'ok' | 'error'>('loading');
	let generated = $state(0);
	let now = $state(Date.now());

	let mapRef: ReturnType<typeof QuakeMap> | undefined = $state();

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

	/** "in the last 30 days", or the dates of a range picked on the timeline. */
	const rangeDate = new Intl.DateTimeFormat('en-PH', {
		year: 'numeric',
		month: 'short',
		day: 'numeric',
		timeZone: 'Asia/Manila'
	});
	const periodPhrase = $derived(
		timeSelection
			? `between ${rangeDate.format(timeRange[0])} and ${rangeDate.format(timeRange[1])}`
			: WINDOW_PHRASE[String(days)]
	);
	const selected = $derived(selectedId ? quakes.find((q) => q.id === selectedId) : undefined);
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
	const sectionPoints = $derived(section ? projectOntoSection(visible, section) : []);
	const inSection = $derived(section ? new Set(sectionPoints.map((p) => p.quake.id)) : null);

	function toggleSection(id: string) {
		drawing = false;
		sectionId = sectionId === id ? null : id;
	}

	function startDrawing() {
		sectionId = null;
		drawing = true;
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
	let origin = $state<QuakeFeed['origin'] | null>(null);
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
				// Full history: one cacheable request per decade, newest first, shown as each arrives.
				const wanted = refresh ? [currentDecade()] : decadesNewestFirst();
				if (!refresh) {
					decades = new Map();
					progress = { done: 0, total: wanted.length };
				}
				await Promise.all(
					wanted.map(async (decade) => {
						const feed = await getFeed(`/api/history/${decade}`, signal);
						decades.set(decade, fromColumns(feed.columns));
						quakes = flattenDecades();
						generated = feed.generated;
						origin = feed.origin;
						if (progress) progress = { ...progress, done: progress.done + 1 };
					})
				);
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
			// Keep showing the last good data; just flag that loading failed.
			status = 'error';
			errorMessage = (err as Error).message;
			progress = null;
		}
	}

	// Load when the time window changes, then refresh while the tab is visible.
	$effect(() => {
		const d = days;
		status = 'loading';
		// A new window starts with its whole range selected and playback stopped.
		timeSelection = null;
		playing = false;
		playhead = null;
		load(d);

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
		selectedId = q.id;
		mapRef?.focus(q);
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && drawing) drawing = false;
	}
</script>

<svelte:window {onkeydown} />

<svelte:head>
	<title>Philippine Earthquake Atlas</title>
	<meta
		name="description"
		content="Recent earthquakes in the Philippines on a map, including how deep underground each one struck."
	/>
</svelte:head>

<main class:has-section={!!section}>
	<QuakeMap
		bind:this={mapRef}
		quakes={mapQuakes}
		{view}
		{selectedId}
		{hoveredId}
		{section}
		{inSection}
		{drawing}
		{showFaults}
		time={{ origin: domain[0], range: timeRange }}
		play={playhead !== null ? { t: playhead, trail } : null}
		bind:orbiting
		{diving}
		onselect={(id) => (selectedId = id)}
		ondraw={finishDrawing}
	/>

	<aside class="panel rail" aria-label="Earthquake view and filters">
		<header class="masthead">
			<h1>Philippine Earthquake Atlas</h1>
			<p class="summary" aria-live="polite">
				{#if status === 'loading' && quakes.length === 0}
					Loading earthquakes…
				{:else if visible.length === 0}
					No earthquakes match these filters {periodPhrase}. Try a longer time range, a smaller
					magnitude or a wider depth range.
				{:else}
					<strong>{visible.length.toLocaleString()}</strong>
					{visible.length === 1 ? 'earthquake' : 'earthquakes'}
					{periodPhrase}.
					{#if largest && deepest}
						The strongest was
						<button type="button" class="link" onclick={() => pick(largest)}>
							M{largest.mag.toFixed(1)}
						</button>; the deepest began
						<button type="button" class="link" onclick={() => pick(deepest)}>
							{deepest.depth.toFixed(0)} km down
						</button>.
					{/if}
				{/if}
				{#if progress}
					<span class="updating">
						Loading history, {progress.done} of {progress.total} decades…
					</span>
				{:else if status === 'loading' && quakes.length > 0}
					<span class="updating">Updating…</span>
				{/if}
			</p>
		</header>

		<fieldset class="views">
			<legend class="visually-hidden">View</legend>
			{#each VIEWS as v (v.value)}
				<label>
					<input
						type="radio"
						name="view"
						value={v.value}
						bind:group={view}
						onchange={() => (diving = false)}
					/>
					<svg class="view-icon" viewBox="0 0 40 28" aria-hidden="true">
						{#if v.value === 'depth'}
							<!-- A tilted ground plane with quakes hanging below it -->
							<path class="plane" d="M4 9 L22 4 L36 9 L18 14 Z" />
							<path class="drop" d="M13 11 V19 M22 9 V24 M28 10 V16" />
							<circle class="quake" cx="13" cy="19" r="1.8" />
							<circle class="quake" cx="22" cy="24" r="2.2" />
							<circle class="quake" cx="28" cy="16" r="1.5" />
						{:else}
							<!-- A flat map with quakes on it -->
							<rect class="plane" x="5" y="5" width="30" height="18" rx="2" />
							<circle class="quake" cx="14" cy="12" r="1.8" />
							<circle class="quake" cx="22" cy="16" r="2.2" />
							<circle class="quake" cx="28" cy="10" r="1.5" />
						{/if}
					</svg>
					<span class="view-label">{v.label}</span>
					<span class="view-note">{v.note}</span>
				</label>
			{/each}
		</fieldset>

		<div class="camera" role="group" aria-label="Camera moves">
			<button
				type="button"
				class="chip"
				aria-pressed={orbiting}
				onclick={() => (orbiting = !orbiting)}
			>
				<svg viewBox="0 0 20 20" aria-hidden="true">
					<ellipse cx="10" cy="11" rx="7.5" ry="3.5" />
					<path d="M15.5 6.2 L17.6 8.3 L14.8 9" />
					<circle cx="10" cy="7" r="1.6" />
				</svg>
				{orbiting ? 'Stop orbit' : 'Orbit'}
			</button>
			<button type="button" class="chip" aria-pressed={diving} onclick={toggleDive}>
				<svg viewBox="0 0 20 20" aria-hidden="true">
					<path d="M2 7 H18" />
					<path d="M10 3 V15 M6.5 11.5 L10 15 L13.5 11.5" />
				</svg>
				{diving ? 'Back up' : 'Dive below the surface'}
			</button>
		</div>

		{#if diving}
			<p class="hint">
				You're about 350 km below the islands, looking north. The coastline and faults are overhead;
				depth is drawn 2× deeper. Right-drag, or drag with two fingers, to look around.
			</p>
		{:else if view === 'depth'}
			<p class="hint">
				Depth is drawn 2× deeper than true scale. Right-drag, or drag with two fingers, to look
				around.
			</p>
		{/if}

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

		<div class="group">
			<Filters {magCounts} {depthCounts} bind:magMin bind:depthRange />
		</div>

		<label class="switch">
			<input type="checkbox" role="switch" bind:checked={showFaults} />
			<span class="track" aria-hidden="true"></span>
			<span>
				Active faults and trenches
				<span class="switch-note">Where the plates meet and the crust breaks</span>
			</span>
		</label>

		<div class="group sections" role="group" aria-labelledby="sections-label">
			<p id="sections-label" class="label">
				Slice through the ground <span class="aside">cross-section</span>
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
			{#if drawing}
				<p class="hint" role="status">Click two points on the map: A, then B. Esc cancels.</p>
			{/if}
		</div>

		<footer>
			{#if status === 'error'}
				<p class="warn" role="status">
					{errorMessage || "Couldn't load earthquakes."}
					{#if quakes.length > 0}Showing the last data we had.{/if}
				</p>
			{:else if generated}
				<p>
					Updated {formatRelative(generated, now)}; refreshes every
					{isLongWindow(days) ? '15 minutes' : 'minute'}.
					{#if origin === 'emsc'}
						Live from EMSC, as no database is set up.
					{/if}
				</p>
			{/if}
			<p>
				Earthquakes from
				<a href="https://www.phivolcs.dost.gov.ph/" target="_blank" rel="noopener noreferrer">
					PHIVOLCS
				</a>
				and other agencies via
				<a href="https://www.seismicportal.eu/" target="_blank" rel="noopener noreferrer">EMSC</a>,
				and
				<a href="https://earthquake.usgs.gov/" target="_blank" rel="noopener noreferrer">USGS</a>
				for history since 1901. Faults from the
				<a
					href="https://github.com/GEMScienceTools/gem-global-active-faults"
					target="_blank"
					rel="noopener noreferrer"
				>
					GEM Global Active Faults Database
				</a>
				(CC BY-SA 4.0); coastline from
				<a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener noreferrer">
					Natural Earth
				</a>. Not an official warning service.
			</p>
		</footer>
	</aside>

	<div class="panel dock">
		<Timeline
			quakes={mapQuakes}
			{domain}
			range={timeRange}
			bind:playhead
			bind:playing
			onrange={(r) => (timeSelection = r[0] <= domain[0] && r[1] >= domain[1] ? null : r)}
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
				onselect={(id) => (selectedId = id)}
				onwiden={() => (days = days === 365 ? 'all' : 365)}
				onclose={() => (sectionId = null)}
			/>
		</aside>
	{/if}

	{#if selected}
		<aside class="panel detail" aria-label="Earthquake details">
			<QuakeDetail quake={selected} onclose={() => (selectedId = null)} />
		</aside>
	{/if}
</main>

<style>
	main {
		position: fixed;
		inset: 0;
		--xsec-h: 21rem;
		--dock-h: 7.6rem;
		--edge: 0.75rem;
		--rail-w: 21rem;
		/* Room on the right of the timeline for the map's zoom/tilt buttons. */
		--controls-w: 3.4rem;
	}

	.panel {
		position: absolute;
		z-index: 1;
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: var(--radius);
		padding: 1.1rem 1.15rem;
		backdrop-filter: blur(14px) saturate(1.2);
		box-shadow: 0 18px 50px rgb(0 0 0 / 0.45);
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-width: thin;
		scrollbar-color: rgb(255 255 255 / 0.25) transparent;
	}

	/* The rail: one quiet column of controls, grouped by hairlines rather than boxes. */
	.rail {
		inset-block-start: max(var(--edge), env(safe-area-inset-top, 0px));
		inset-inline-start: max(var(--edge), env(safe-area-inset-left, 0px));
		inline-size: min(var(--rail-w), calc(100vw - 2 * var(--edge)));
		max-block-size: calc(100dvh - 2 * var(--edge));
		display: grid;
		gap: 1rem;
	}
	.group {
		display: grid;
		gap: 1rem;
		padding-block-start: 1rem;
		border-block-start: 1px solid var(--line);
	}

	.detail {
		z-index: 2; /* above the other panels when they overlap on small screens */
		inset-block-start: max(var(--edge), env(safe-area-inset-top, 0px));
		inset-inline-end: max(var(--edge), env(safe-area-inset-right, 0px));
		inline-size: min(20rem, calc(100vw - 2 * var(--edge)));
	}

	/* Timeline dock along the bottom, between the rail and the map controls. */
	.dock {
		inset-block-end: max(var(--edge), env(safe-area-inset-bottom, 0px));
		inset-inline-start: calc(var(--rail-w) + 2 * var(--edge));
		inset-inline-end: calc(var(--controls-w) + 2 * var(--edge));
		block-size: var(--dock-h);
		padding: 0.7rem 0.95rem 0.55rem;
		overflow: visible;
	}

	/* Cross-section chart sits above the timeline. */
	.xsec {
		inset-block-end: calc(var(--dock-h) + 2 * var(--edge));
		inset-inline-start: calc(var(--rail-w) + 2 * var(--edge));
		inset-inline-end: max(var(--edge), env(safe-area-inset-right, 0px));
		max-block-size: var(--xsec-h);
		padding-block: 0.85rem;
	}
	.detail {
		max-block-size: calc(100dvh - var(--dock-h) - 3 * var(--edge));
	}
	.has-section .detail {
		max-block-size: calc(100dvh - var(--xsec-h) - var(--dock-h) - 4 * var(--edge));
	}

	/* Medium screens: timeline and chart span the full width; the rail stops above them. */
	@media (max-width: 60rem) {
		.dock,
		.xsec {
			inset-inline-start: max(var(--edge), env(safe-area-inset-left, 0px));
		}
		.rail {
			max-block-size: calc(100dvh - var(--dock-h) - 3 * var(--edge));
		}
		.has-section .rail {
			max-block-size: calc(100dvh - var(--xsec-h) - var(--dock-h) - 4 * var(--edge));
		}
	}

	/* Phones: the rail becomes a compact top sheet, details a bottom sheet. */
	@media (max-width: 40rem) {
		main {
			--edge: 0.5rem;
			--xsec-h: 17rem;
		}
		.rail {
			max-block-size: 40dvh;
			inline-size: auto;
			inset-inline-end: max(var(--edge), env(safe-area-inset-right, 0px));
			padding: 0.9rem 0.95rem;
			gap: 0.85rem;
		}
		/* The timeline spans the width; the map's zoom buttons give way (pinch zooms). */
		.dock {
			inset-inline-end: max(var(--edge), env(safe-area-inset-right, 0px));
		}
		/* A top sheet has little room: keep the controls, drop the secondary notes. */
		h1 {
			font-size: 1.12rem;
		}
		.view-note,
		.switch-note,
		.rail > .hint {
			display: none;
		}
		.views label {
			grid-template-columns: auto 1fr;
			align-items: center;
			column-gap: 0.5rem;
			padding-block: 0.45rem;
		}
		.view-icon {
			inline-size: 2rem;
			block-size: 1.4rem;
			margin: 0;
		}
		.detail {
			inset-block-start: auto;
			inset-block-end: calc(var(--dock-h) + 2 * var(--edge));
			inset-inline: max(var(--edge), env(safe-area-inset-left, 0px));
			inline-size: auto;
			max-block-size: 40dvh;
		}
		/* With a cross-section open, details sit on top of the chart. */
		.has-section .detail {
			inset-block-end: calc(var(--xsec-h) + var(--dock-h) + 3 * var(--edge));
			max-block-size: 30dvh;
		}
	}

	/* Masthead: the title set wide, like the title block of a printed chart. */
	.masthead {
		display: grid;
		gap: 0.55rem;
	}
	h1 {
		margin: 0;
		font-size: 1.32rem;
		font-weight: 640;
		font-stretch: 122%;
		letter-spacing: -0.015em;
		line-height: 1.1;
		text-wrap: balance;
	}
	.summary {
		margin: 0;
		color: var(--ink-secondary);
		font-size: 0.92rem;
		line-height: 1.5;
		text-wrap: pretty;
	}
	.summary strong {
		color: var(--ink);
		font-weight: 600;
	}
	.updating {
		display: block;
		margin-block-start: 0.2rem;
		color: var(--ink-muted);
		font-size: 0.82rem;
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
		text-underline-offset: 3px;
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

	/* View switch: two tiles with a small drawing of each view. Native radios underneath. */
	.views {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.4rem;
		margin: 0;
		padding: 0;
		border: 0;
		min-inline-size: 0;
	}
	.views label {
		position: relative;
		display: grid;
		gap: 0.1rem;
		padding: 0.6rem 0.65rem 0.55rem;
		border-radius: 10px;
		background: var(--well);
		box-shadow: inset 0 0 0 1px transparent;
		cursor: pointer;
		user-select: none;
	}
	.views label:has(input:checked) {
		background: var(--raised);
		box-shadow: inset 0 0 0 1px rgb(228 225 216 / 0.55);
	}
	.views label:has(input:focus-visible) {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	@media (hover: hover) {
		.views label:hover:not(:has(input:checked)) {
			background: rgb(255 255 255 / 0.11);
		}
	}
	.views input,
	.segmented input,
	.switch input {
		position: absolute;
		opacity: 0;
		pointer-events: none;
	}
	.view-icon {
		inline-size: 2.5rem;
		block-size: 1.75rem;
		margin-block-end: 0.25rem;
		overflow: visible;
	}
	.view-icon .plane {
		fill: rgb(255 255 255 / 0.12);
		stroke: rgb(255 255 255 / 0.55);
		stroke-width: 1;
	}
	.view-icon .drop {
		stroke: rgb(255 255 255 / 0.4);
		stroke-width: 1;
		stroke-dasharray: 1.5 1.5;
	}
	.view-icon .quake {
		fill: #fc69ab;
	}
	.views label:not(:has(input:checked)) .view-icon {
		opacity: 0.6;
	}
	.view-label {
		font-weight: 600;
		font-size: 0.92rem;
	}
	.view-note {
		font-size: 0.76rem;
		line-height: 1.3;
		color: var(--ink-muted);
	}

	/* Segmented control built from native radio buttons:
	   arrow keys, single tab stop and screen-reader semantics come for free. */
	.segmented {
		margin: 0;
		padding: 0;
		border: 0;
		min-inline-size: 0;
	}
	.segmented legend,
	.label {
		padding: 0;
		margin: 0 0 0.5rem;
		font-size: 0.85rem;
		font-weight: 600;
		color: var(--ink);
	}
	.aside {
		font-weight: 400;
		color: var(--ink-muted);
		margin-inline-start: 0.3rem;
	}
	/* The options sit in their own grid: a <legend> can't be a grid item of its fieldset. */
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
		display: grid;
		place-items: center;
		min-block-size: var(--target-size);
		padding-inline: 0.3rem;
		white-space: nowrap;
		border-radius: 7px;
		font-size: 0.84rem;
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

	/* On/off switch on a native checkbox (role="switch" so it's announced as one). */
	.switch {
		display: grid;
		grid-template-columns: auto 1fr;
		align-items: start;
		gap: 0.7rem;
		padding-block-start: 1rem;
		border-block-start: 1px solid var(--line);
		font-size: 0.88rem;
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
		font-size: 0.76rem;
		color: var(--ink-muted);
	}

	.sections {
		gap: 0;
	}
	.camera {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
	}
	.camera .chip {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
	}
	.camera svg {
		inline-size: 1.05rem;
		block-size: 1.05rem;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.4;
		stroke-linecap: round;
		stroke-linejoin: round;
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

	.hint {
		margin: -0.4rem 0 0;
		font-size: 0.8rem;
		color: var(--ink-muted);
		text-wrap: pretty;
	}
	.sections .hint {
		margin-block-start: 0.5rem;
	}

	footer {
		display: grid;
		gap: 0.35rem;
		padding-block-start: 1rem;
		border-block-start: 1px solid var(--line);
		font-size: 0.75rem;
		line-height: 1.45;
		color: var(--ink-muted);
	}
	footer p {
		margin: 0;
		text-wrap: pretty;
	}
	footer a {
		color: var(--ink-secondary);
		text-underline-offset: 2px;
	}
	.warn {
		color: #f0b37a;
	}

	@media (prefers-reduced-motion: reduce) {
		.track,
		.track::after {
			transition: none;
		}
	}
</style>
