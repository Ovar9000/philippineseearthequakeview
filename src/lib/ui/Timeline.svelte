<!--
	Timeline: choose a precise time range inside the loaded window, and play it back.

	- The bars are a histogram of quakes over the whole window (after the magnitude and
	  depth filters), so you can see bursts of activity and drag the range around them.
	- Play sweeps a playhead from the start of the range to the end in about 30 seconds
	  (adjustable speed). The map shows only the quakes of a short window trailing the
	  playhead, fading with age, and rings each new arrival.
	- The animation runs on requestAnimationFrame and only updates `playhead`; the map
	  turns that into two GPU filter values, so playback stays smooth with 45,000 quakes.
-->
<script lang="ts">
	import type { Quake } from '#lib/quakes/types.js';
	import DualRange from './DualRange.svelte';

	interface Props {
		quakes: Quake[];
		/** The loaded window, ms. */
		domain: [number, number];
		/** The chosen range inside it, ms. */
		range: [number, number];
		/** Current playback position, ms; null when not in playback. */
		playhead: number | null;
		playing: boolean;
		onrange: (range: [number, number]) => void;
	}

	let {
		quakes,
		domain,
		range,
		playhead = $bindable(),
		playing = $bindable(),
		onrange
	}: Props = $props();

	const BINS = 120;
	/** A full sweep of the range at 1× speed. */
	const SWEEP_MS = 30_000;
	const SPEEDS = [0.5, 1, 2, 4];
	let speed = $state(1);

	const span = $derived(Math.max(domain[1] - domain[0], 1));
	/** Slider resolution: 1,000 steps across the window (about 1.4 minutes in a day). */
	const step = $derived(span / 1000);

	/** Quake counts per bin, scaled by square root so one huge burst doesn't flatten the rest. */
	const bins = $derived.by(() => {
		const counts = new Array<number>(BINS).fill(0);
		for (const q of quakes) {
			const i = Math.floor(((q.time - domain[0]) / span) * BINS);
			if (i >= 0 && i < BINS) counts[i]++;
		}
		const top = Math.sqrt(Math.max(1, ...counts));
		return counts.map((c) => ({ c, h: Math.sqrt(c) / top }));
	});
	const binActive = (i: number) => {
		const t0 = domain[0] + (i / BINS) * span;
		const t1 = t0 + span / BINS;
		return t1 > range[0] && t0 < range[1];
	};

	// Dates in Philippine time, with the precision the window needs.
	const fmt = $derived.by(() => {
		const opts: Intl.DateTimeFormatOptions =
			span > 3 * 365 * 86_400_000
				? { year: 'numeric', month: 'short' }
				: span > 3 * 86_400_000
					? { year: 'numeric', month: 'short', day: 'numeric' }
					: { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
		return new Intl.DateTimeFormat('en-PH', { ...opts, timeZone: 'Asia/Manila' });
	});
	const fmtLong = new Intl.DateTimeFormat('en-PH', {
		year: 'numeric',
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
		timeZone: 'Asia/Manila'
	});
	const isFull = $derived(range[0] <= domain[0] && range[1] >= domain[1]);
	const pct = (t: number) => ((t - domain[0]) / span) * 100;

	// --- playback -----------------------------------------------------------------
	let frame = 0;
	let last = 0;

	function tick(now: number) {
		// Playback can be switched off from outside (e.g. picking another time window).
		if (!playing) return;
		const dt = last ? now - last : 0;
		last = now;
		const rate = ((range[1] - range[0]) / SWEEP_MS) * speed;
		const next = (playhead ?? range[0]) + dt * rate;
		if (next >= range[1]) {
			// Reached the end: stop and show the whole range again.
			stop();
			return;
		}
		playhead = next;
		frame = requestAnimationFrame(tick);
	}

	function play() {
		if (playhead === null || playhead >= range[1] || playhead < range[0]) playhead = range[0];
		playing = true;
		last = 0;
		frame = requestAnimationFrame(tick);
	}
	function pause() {
		playing = false;
		cancelAnimationFrame(frame);
	}
	function stop() {
		pause();
		playhead = null;
	}
	function cycleSpeed() {
		speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
	}

	// Stop the loop if the component goes away mid-playback.
	$effect(() => () => cancelAnimationFrame(frame));

	function onkeydown(e: KeyboardEvent) {
		// Space toggles playback, unless focus is in a control that uses Space itself.
		const t = e.target as HTMLElement;
		if (e.key !== ' ' || t.closest('input, button, select, textarea, [contenteditable]')) return;
		e.preventDefault();
		if (playing) pause();
		else play();
	}
</script>

<svelte:window {onkeydown} />

<section class="timeline" aria-label="Time range and playback">
	<div class="bar">
		<button
			type="button"
			class="play"
			aria-label={playing ? 'Pause' : 'Play the selected time range'}
			onclick={() => (playing ? pause() : play())}
		>
			<svg viewBox="0 0 16 16" aria-hidden="true">
				{#if playing}
					<path d="M4.5 3h2.5v10H4.5zM9 3h2.5v10H9z" />
				{:else}
					<path d="M4.5 2.5v11l9-5.5z" />
				{/if}
			</svg>
		</button>

		<p class="when" aria-live="off">
			{#if playhead !== null}
				<strong>{fmtLong.format(playhead)}</strong>
			{:else}
				<strong>{fmt.format(range[0])}</strong> to <strong>{fmt.format(range[1])}</strong>
			{/if}
		</p>

		<div class="actions">
			<button
				type="button"
				class="small"
				onclick={cycleSpeed}
				aria-label="Playback speed {speed}×, change"
			>
				{speed}×
			</button>
			{#if playhead !== null}
				<button type="button" class="small" onclick={stop}>Show all</button>
			{:else if !isFull}
				<button type="button" class="small" onclick={() => onrange([domain[0], domain[1]])}>
					Reset
				</button>
			{/if}
		</div>
	</div>

	<DualRange
		min={domain[0]}
		max={domain[1]}
		{step}
		low={range[0]}
		high={range[1]}
		lowLabel="Start of time range"
		highLabel="End of time range"
		valueText={(v) => fmtLong.format(v)}
		height="2.6rem"
		onchange={(lo, hi) => {
			if (playhead !== null) stop();
			onrange([lo, hi]);
		}}
	>
		{#snippet track()}
			<svg class="histogram" viewBox="0 0 {BINS} 1" preserveAspectRatio="none" aria-hidden="true">
				{#each bins as b, i (i)}
					{#if b.c > 0}
						<rect
							x={i + 0.12}
							y={1 - Math.max(b.h, 0.04)}
							width="0.76"
							height={Math.max(b.h, 0.04)}
							class:active={binActive(i)}
						/>
					{/if}
				{/each}
			</svg>
			{#if playhead !== null}
				<span class="playhead" style:left="{pct(playhead)}%"></span>
			{/if}
		{/snippet}
	</DualRange>

	<div class="ends" aria-hidden="true">
		<span>{fmt.format(domain[0])}</span>
		<span>{fmt.format(domain[1])}</span>
	</div>
</section>

<style>
	.timeline {
		display: grid;
		gap: 0.3rem;
	}
	.bar {
		display: grid;
		grid-template-columns: auto 1fr auto;
		align-items: center;
		gap: 0.7rem;
	}
	.play {
		display: grid;
		place-items: center;
		inline-size: 2.3rem;
		block-size: 2.3rem;
		border: 0;
		border-radius: 50%;
		background: var(--accent);
		color: var(--abyss);
		cursor: pointer;
	}
	.play svg {
		inline-size: 1rem;
		block-size: 1rem;
		fill: currentColor;
	}
	@media (hover: hover) {
		.play:hover {
			background: #fff;
		}
	}
	.when {
		margin: 0;
		font-size: 0.88rem;
		color: var(--ink-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.when strong {
		color: var(--ink);
		font-weight: 600;
		font-stretch: 110%;
	}
	.actions {
		display: flex;
		gap: 0.3rem;
	}
	.small {
		min-block-size: var(--target-size);
		min-inline-size: 2.6rem;
		padding-inline: 0.6rem;
		border: 1px solid var(--line);
		border-radius: 8px;
		background: transparent;
		color: var(--ink-secondary);
		font: inherit;
		font-size: 0.8rem;
		cursor: pointer;
	}
	@media (hover: hover) {
		.small:hover {
			color: var(--ink);
			border-color: var(--ink-muted);
		}
	}

	.histogram {
		position: absolute;
		inset: 0;
		inline-size: 100%;
		block-size: 100%;
	}
	.histogram rect {
		fill: rgb(255 255 255 / 0.16);
	}
	.histogram rect.active {
		fill: rgb(236 235 230 / 0.6);
	}
	.playhead {
		position: absolute;
		inset-block: 0;
		inline-size: 2px;
		translate: -1px 0;
		background: #fc69ab;
		box-shadow: 0 0 6px rgb(252 105 171 / 0.8);
	}
	.ends {
		display: flex;
		justify-content: space-between;
		font-size: 0.72rem;
		color: var(--ink-muted);
	}
</style>
