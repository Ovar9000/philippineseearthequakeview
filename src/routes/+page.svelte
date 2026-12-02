<script lang="ts">
	import QuakeMap from '#lib/map/QuakeMap.svelte';
	import Legend from '#lib/ui/Legend.svelte';
	import QuakeDetail from '#lib/ui/QuakeDetail.svelte';
	import CrossSection from '#lib/ui/CrossSection.svelte';
	import { formatRelative } from '#lib/quakes/format.js';
	import {
		CUSTOM_HALF_WIDTH_KM,
		projectOntoSection,
		SECTION_PRESETS,
		type LonLat,
		type Section
	} from '#lib/quakes/section.js';
	import type { MapView, Quake, QuakeFeed, TimeWindow } from '#lib/quakes/types.js';

	/** A year of data barely changes minute to minute, so refresh it less often. */
	const refreshMs = (d: TimeWindow) => (d > 30 ? 15 * 60_000 : 60_000);
	const WINDOWS: { days: TimeWindow; label: string }[] = [
		{ days: 1, label: '24 h' },
		{ days: 7, label: '7 days' },
		{ days: 30, label: '30 days' },
		{ days: 365, label: '1 year' }
	];
	const VIEWS: { value: MapView; label: string }[] = [
		{ value: 'map', label: 'Map' },
		{ value: 'depth', label: 'Depth 3D' }
	];

	let days = $state<TimeWindow>(30);
	let view = $state<MapView>('map');
	let minMag = $state(0);
	let selectedId = $state<string | null>(null);

	// $state.raw: the array is replaced wholesale on each refresh, never mutated,
	// so skip Svelte's deep proxy (which would be slow for thousands of rows).
	let quakes = $state.raw<Quake[]>([]);
	let status = $state<'loading' | 'ok' | 'error'>('loading');
	let generated = $state(0);
	let now = $state(Date.now());

	let mapRef: ReturnType<typeof QuakeMap> | undefined = $state();

	const visible = $derived(quakes.filter((q) => q.mag >= minMag));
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

	async function load(d: TimeWindow) {
		controller?.abort();
		controller = new AbortController();
		try {
			const res = await fetch(`/api/quakes?days=${d}`, { signal: controller.signal });
			if (!res.ok) throw new Error(String(res.status));
			const feed = (await res.json()) as QuakeFeed;
			quakes = feed.quakes;
			generated = feed.generated;
			status = 'ok';
		} catch (err) {
			if ((err as Error).name === 'AbortError') return;
			// Keep showing the last good data; just flag that refresh failed.
			status = 'error';
		}
	}

	// Load when the time window changes, then refresh every minute while the tab is visible.
	$effect(() => {
		const d = days;
		status = 'loading';
		load(d);

		const every = refreshMs(d);
		const timer = setInterval(() => {
			now = Date.now();
			if (document.visibilityState === 'visible') load(d);
		}, every);

		const onVisible = () => {
			if (document.visibilityState === 'visible' && Date.now() - generated > every) load(d);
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
		quakes={visible}
		{view}
		{selectedId}
		{hoveredId}
		{section}
		{inSection}
		{drawing}
		onselect={(id) => (selectedId = id)}
		ondraw={finishDrawing}
	/>

	<aside class="panel controls" aria-label="Earthquake filters and legend">
		<header>
			<h1>Philippine Earthquake Atlas</h1>
			<p class="sub">Where the ground shook, and how deep it started.</p>
		</header>

		<p class="stats" aria-live="polite">
			{#if status === 'loading' && quakes.length === 0}
				Loading earthquakes…
			{:else}
				<strong>{visible.length.toLocaleString()}</strong> earthquakes
				{#if largest}
					· largest
					<button type="button" class="link" onclick={() => pick(largest)}>
						M{largest.mag.toFixed(1)}
					</button>
				{/if}
				{#if deepest}
					· deepest
					<button type="button" class="link" onclick={() => pick(deepest)}>
						{deepest.depth.toFixed(0)} km
					</button>
				{/if}
				{#if status === 'loading'}<span class="updating"> · updating…</span>{/if}
			{/if}
		</p>

		<fieldset class="segmented">
			<legend>Time window</legend>
			{#each WINDOWS as w (w.days)}
				<label>
					<input type="radio" name="window" value={w.days} bind:group={days} />{w.label}
				</label>
			{/each}
		</fieldset>

		<fieldset class="segmented">
			<legend>View</legend>
			{#each VIEWS as v (v.value)}
				<label><input type="radio" name="view" value={v.value} bind:group={view} />{v.label}</label>
			{/each}
		</fieldset>

		<div class="field">
			<label for="min-mag">
				Minimum magnitude <output for="min-mag">M{minMag.toFixed(1)}+</output>
			</label>
			<input
				id="min-mag"
				type="range"
				min="0"
				max="6"
				step="0.5"
				bind:value={minMag}
				aria-valuetext="Magnitude {minMag.toFixed(1)} and above"
			/>
		</div>

		{#if view === 'depth'}
			<p class="hint">
				Depth shown at 2× scale. Drag with right mouse button or two fingers to orbit.
			</p>
		{/if}

		<div class="sections" role="group" aria-labelledby="sections-label">
			<p id="sections-label" class="label">Cross-section</p>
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

		<details open>
			<summary>Legend</summary>
			<Legend quakes={visible} />
		</details>

		<footer>
			{#if status === 'error'}
				<p class="warn" role="status">Couldn't refresh. Showing the last data we had.</p>
			{:else if generated}
				<p>
					Updated {formatRelative(generated, now)} · refreshes every
					{days > 30 ? '15 minutes' : 'minute'}
				</p>
			{/if}
			<p>
				Data: <a href="https://www.phivolcs.dost.gov.ph/" target="_blank" rel="noopener noreferrer">
					PHIVOLCS
				</a>
				and other agencies via
				<a href="https://www.seismicportal.eu/" target="_blank" rel="noopener noreferrer">EMSC</a>.
				Not an official warning service.
			</p>
		</footer>
	</aside>

	{#if section}
		<aside class="panel xsec" aria-label="Cross-section chart">
			<CrossSection
				{section}
				points={sectionPoints}
				{selectedId}
				{hoveredId}
				canWiden={days !== 365}
				onhover={(id) => (hoveredId = id)}
				onselect={(id) => (selectedId = id)}
				onwiden={() => (days = 365)}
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
	}

	.panel {
		position: absolute;
		z-index: 1;
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: 14px;
		padding: 1rem 1.1rem;
		backdrop-filter: blur(10px);
		box-shadow: 0 8px 30px rgb(0 0 0 / 0.35);
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	.controls {
		inset-block-start: max(0.75rem, env(safe-area-inset-top, 0px));
		inset-inline-start: max(0.75rem, env(safe-area-inset-left, 0px));
		inline-size: min(22rem, calc(100vw - 1.5rem));
		max-block-size: calc(100dvh - 1.5rem);
		display: grid;
		gap: 0.85rem;
	}

	.detail {
		z-index: 2; /* above the other panels when they overlap on small screens */
		inset-block-start: max(0.75rem, env(safe-area-inset-top, 0px));
		inset-inline-end: max(0.75rem, env(safe-area-inset-right, 0px));
		inline-size: min(20rem, calc(100vw - 1.5rem));
	}

	/* Cross-section dock along the bottom. --xsec-h is reused to keep other panels clear of it. */
	main {
		--xsec-h: 23rem;
		--edge: 0.75rem;
	}
	.xsec {
		inset-block-end: max(var(--edge), env(safe-area-inset-bottom, 0px));
		inset-inline-start: calc(22rem + 2 * var(--edge));
		inset-inline-end: max(var(--edge), env(safe-area-inset-right, 0px));
		max-block-size: var(--xsec-h);
		padding-block: 0.8rem;
	}
	.has-section .detail {
		max-block-size: calc(100dvh - var(--xsec-h) - 3 * var(--edge));
	}

	/* Medium screens: the chart spans the full width, the controls stop above it. */
	@media (max-width: 60rem) {
		.xsec {
			inset-inline-start: max(var(--edge), env(safe-area-inset-left, 0px));
		}
		.has-section .controls {
			max-block-size: calc(100dvh - var(--xsec-h) - 3 * var(--edge));
		}
	}

	/* Phones: controls become a compact top sheet, details a bottom sheet. */
	@media (max-width: 40rem) {
		.controls {
			max-block-size: 55dvh;
			inline-size: auto;
			inset-inline-end: max(var(--edge), env(safe-area-inset-right, 0px));
		}
		.detail {
			inset-block-start: auto;
			inset-block-end: max(var(--edge), env(safe-area-inset-bottom, 0px));
			inset-inline: max(var(--edge), env(safe-area-inset-left, 0px));
			inline-size: auto;
		}
		/* With a cross-section open, details sit on top of the chart. */
		.has-section .detail {
			inset-block-end: calc(var(--xsec-h) + 2 * var(--edge));
			max-block-size: 40dvh;
		}
	}

	h1 {
		margin: 0;
		font-size: 1.15rem;
		font-weight: 650;
		letter-spacing: -0.01em;
		text-wrap: balance;
	}
	.sub {
		margin: 0.2rem 0 0;
		color: var(--ink-secondary);
		font-size: 0.9rem;
	}

	.stats {
		margin: 0;
		font-variant-numeric: tabular-nums;
	}
	.link {
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent);
		font: inherit;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}

	/* Segmented control built from native radio buttons:
	   arrow keys, single tab stop and screen-reader semantics come for free. */
	.segmented {
		margin: 0;
		padding: 0;
		border: 0;
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: 1fr;
		gap: 2px;
		padding: 2px;
		border-radius: 9px;
		background: var(--well);
	}
	.segmented legend {
		float: left;
		inline-size: 100%;
		margin-block-end: 0.35rem;
		font-size: 0.8rem;
		color: var(--ink-muted);
	}
	.segmented label {
		display: grid;
		place-items: center;
		min-block-size: var(--target-size);
		padding-inline: 0.5rem;
		border-radius: 7px;
		font-size: 0.88rem;
		color: var(--ink-secondary);
		cursor: pointer;
		user-select: none;
	}
	.segmented input {
		position: absolute;
		opacity: 0;
		pointer-events: none;
	}
	.segmented label:has(input:checked) {
		background: var(--raised);
		color: var(--ink);
		box-shadow: inset 0 0 0 1px var(--ink-muted);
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

	.field {
		display: grid;
		gap: 0.2rem;
	}
	.field label {
		display: flex;
		justify-content: space-between;
		font-size: 0.8rem;
		color: var(--ink-muted);
	}
	.field output {
		color: var(--ink);
		font-variant-numeric: tabular-nums;
	}
	input[type='range'] {
		inline-size: 100%;
		min-block-size: var(--target-size);
		margin: 0;
		accent-color: var(--accent);
	}
	input[type='range']:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}

	.updating {
		color: var(--ink-muted);
	}

	.sections {
		display: grid;
		gap: 0.4rem;
	}
	.label {
		margin: 0;
		font-size: 0.8rem;
		color: var(--ink-muted);
	}
	.section-buttons {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
	}
	.chip {
		min-block-size: var(--target-size);
		padding: 0.3rem 0.7rem;
		border: 1px solid var(--line);
		border-radius: 999px;
		background: transparent;
		color: var(--ink-secondary);
		font: inherit;
		font-size: 0.85rem;
		cursor: pointer;
	}
	.chip[aria-pressed='true'] {
		background: var(--raised);
		color: var(--ink);
		border-color: var(--ink-muted);
	}
	@media (hover: hover) {
		.chip:hover {
			color: var(--ink);
			border-color: var(--ink-muted);
		}
	}

	.hint {
		margin: 0;
		font-size: 0.82rem;
		color: var(--ink-secondary);
	}

	details summary {
		cursor: pointer;
		font-size: 0.8rem;
		color: var(--ink-muted);
		min-block-size: var(--target-size);
		display: flex;
		align-items: center;
	}

	footer {
		display: grid;
		gap: 0.3rem;
		font-size: 0.78rem;
		color: var(--ink-muted);
	}
	footer p {
		margin: 0;
		text-wrap: pretty;
	}
	footer a {
		color: var(--ink-secondary);
	}
	.warn {
		color: #f0b37a;
	}
</style>
