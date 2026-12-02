<!--
	Timeline: choose a precise time range inside the loaded window, and play it back.

	- The bars are a histogram of quakes over the whole window (after the magnitude and
	  depth filters), so you can see bursts of activity and drag the range around them.
	- Play sweeps a playhead from the start of the range to the end. Longer ranges take
	  longer (a day in about 25 seconds, the whole history in about 2 minutes), and the date
	  readout drops to the month or the year when the days go by too fast to read. The map
	  shows only the quakes of a short window trailing the playhead, fading with age, and
	  rings each new arrival.
	- Notable earthquakes in the current window appear as markers on the timeline. When
	  the playhead crosses one, playback smoothly slows down (~0.18×) to give time to
	  read the spotlight pop-up rather than stopping abruptly.
-->
<script lang="ts">
	import type { Quake } from '#lib/quakes/types.js';
	import type { NotableEvent } from '#lib/quakes/notable.js';
	import DualRange from './DualRange.svelte';

	interface Props {
		quakes: Quake[];
		/** Notable earthquakes in the catalogue (markers & playback slowdown triggers). */
		notable?: NotableEvent[];
		/** The loaded window, ms. */
		domain: [number, number];
		/** The chosen range inside it, ms. */
		range: [number, number];
		/** Current playback position, ms; null when not in playback. */
		playhead: number | null;
		playing: boolean;
		/** Keep playback slowed while the user hovers/reads the spotlight pop-up. */
		holdSlow?: boolean;
		onrange: (range: [number, number]) => void;
		/** Fired when the playhead crosses a notable earthquake during playback. */
		onnotable?: (event: NotableEvent) => void;
		/** Fired when playback returns to full speed after a notable slowdown finishes. */
		onslowend?: () => void;
		/** Fired when the user clicks a notable marker directly on the timeline. */
		onpicknotable?: (event: NotableEvent) => void;
	}

	let {
		quakes,
		notable = [],
		domain,
		range,
		playhead = $bindable(),
		playing = $bindable(),
		holdSlow = false,
		onrange,
		onnotable,
		onslowend,
		onpicknotable
	}: Props = $props();

	const BINS = 120;
	const DAY = 86_400_000;
	/**
	 * How long a full sweep takes at 1×, by the range's length: 24 s for a day, ~50 s for a
	 * month, ~70 s for a year, ~110 s for the whole history. It grows with the logarithm of
	 * the span, so long ranges get more time without short ones dragging.
	 */
	function sweepMs(spanMs: number): number {
		const days = Math.max(spanMs / DAY, 1);
		return Math.min(120_000, 24_000 + 18_000 * Math.log10(days));
	}
	const SPEEDS = [0.5, 1, 2, 4];
	/** Slowdown envelope when crossing a notable earthquake (never hard-pauses). */
	const SLOW_HOLD_MS = 5200;
	const SLOW_RAMP_OUT_MS = 1200;
	const SLOW_FACTOR = 0.18;

	let speed = $state(1);
	let slowed = $state(false);

	const span = $derived(Math.max(domain[1] - domain[0], 1));
	/** Slider resolution: 1,000 steps across the window (about 1.4 minutes in a day). */
	const step = $derived(span / 1000);

	/**
	 * Notable events visible on this timeline. Over 125 years ("All"), keep the landmark
	 * disasters (with footage, 50+ deaths, or M7.6+) so markers stay readable and playback
	 * slows only for defining moments. Over shorter windows, include every damaging event.
	 */
	const visibleNotable = $derived.by(() => {
		const longHistory = span > 5 * 365 * 86_400_000;
		return notable.filter((e) => {
			if (e.time < domain[0] || e.time > domain[1]) return false;
			if (!longHistory) return true;
			return Boolean(e.media?.youtubeId || (e.deaths && e.deaths >= 50) || e.mag >= 7.6);
		});
	});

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
	/**
	 * The playhead's readout, only as precise as can be read at the playback speed: when the
	 * days go by faster than ~1.5 a second, show the month; faster than ~45 a second (the
	 * long history), just the year. The slowdown at a notable quake doesn't change it, so
	 * the readout never switches format mid-sweep.
	 */
	const fmtPlay = $derived.by(() => {
		const perSecond = ((range[1] - range[0]) / sweepMs(range[1] - range[0])) * speed * 1000;
		const opts: Intl.DateTimeFormatOptions =
			perSecond > 45 * DAY
				? { year: 'numeric' }
				: perSecond > 1.5 * DAY
					? { year: 'numeric', month: 'long' }
					: perSecond > DAY / 24
						? { year: 'numeric', month: 'short', day: 'numeric' }
						: { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
		return new Intl.DateTimeFormat('en-PH', { ...opts, timeZone: 'Asia/Manila' });
	});
	const isFull = $derived(range[0] <= domain[0] && range[1] >= domain[1]);
	const pct = (t: number) => ((t - domain[0]) / span) * 100;

	// --- playback -----------------------------------------------------------------
	let frame = 0;
	let last = 0;
	let slowUntil = 0;
	let lastTriggeredId: string | null = null;

	function currentSlowFactor(now: number): number {
		if (holdSlow && slowed) {
			// Keep playback gently creeping while the user reads/hovers the spotlight card.
			slowUntil = Math.max(slowUntil, now + SLOW_RAMP_OUT_MS + 400);
			return SLOW_FACTOR;
		}
		if (now >= slowUntil) {
			if (slowed) {
				slowed = false;
				onslowend?.();
			}
			return 1;
		}
		const remaining = slowUntil - now;
		if (remaining < SLOW_RAMP_OUT_MS) {
			// Smooth ease back up to 1× over the tail of the slowdown window.
			const k = 1 - remaining / SLOW_RAMP_OUT_MS;
			const smooth = k * k * (3 - 2 * k);
			return SLOW_FACTOR + (1 - SLOW_FACTOR) * smooth;
		}
		return SLOW_FACTOR;
	}

	function tick(now: number) {
		// Playback can be switched off from outside (e.g. picking another time window).
		if (!playing) return;
		const dt = last ? Math.min(now - last, 100) : 0;
		last = now;

		const factor = currentSlowFactor(now);
		const rate = ((range[1] - range[0]) / sweepMs(range[1] - range[0])) * speed * factor;
		const prev = playhead ?? range[0];
		const next = prev + dt * rate;

		// Check if the playhead crossed a notable earthquake on this frame.
		if (dt > 0 && visibleNotable.length > 0) {
			let crossed: NotableEvent | null = null;
			for (const e of visibleNotable) {
				if (e.time > prev && e.time <= next && e.id !== lastTriggeredId) {
					// If two sit within one frame, spotlight the bigger / media-backed one.
					if (!crossed || e.mag > crossed.mag) crossed = e;
				}
			}
			if (crossed) {
				lastTriggeredId = crossed.id;
				slowUntil = now + SLOW_HOLD_MS;
				slowed = true;
				onnotable?.(crossed);
			}
		}

		if (next >= range[1]) {
			// Reached the end: stop and show the whole range again.
			stop();
			return;
		}
		playhead = next;
		frame = requestAnimationFrame(tick);
	}

	export function play() {
		if (playhead === null || playhead >= range[1] || playhead < range[0]) {
			playhead = range[0];
			lastTriggeredId = null;
		}
		playing = true;
		last = 0;
		frame = requestAnimationFrame(tick);
	}
	export function pause() {
		playing = false;
		slowed = false;
		slowUntil = 0;
		cancelAnimationFrame(frame);
	}
	export function resumeSpeed() {
		slowUntil = 0;
		slowed = false;
	}
	function stop() {
		pause();
		playhead = null;
		lastTriggeredId = null;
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
			aria-label={playing ? 'Pause playback' : 'Play the selected time range'}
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
				<strong>{fmtPlay.format(playhead)}</strong>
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

	<div class="scrubber">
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
					<span class="playhead" class:slowed style:left="{pct(playhead)}%"></span>
				{/if}
			{/snippet}
		</DualRange>

		{#if visibleNotable.length > 0}
			<div class="markers" role="group" aria-label="Notable earthquakes in this window">
				{#each visibleNotable as e (e.id)}
					<button
						type="button"
						class="marker"
						class:video={Boolean(e.media?.youtubeId)}
						style:left="{pct(e.time)}%"
						title="{e.title} (M{e.mag.toFixed(1)})"
						aria-label="Inspect {e.title}, magnitude {e.mag.toFixed(1)}"
						onclick={() => onpicknotable?.(e)}
					></button>
				{/each}
			</div>
		{/if}
	</div>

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

	.scrubber {
		position: relative;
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
	.playhead.slowed {
		inline-size: 3px;
		background: #feeba6;
		box-shadow: 0 0 10px rgb(254 235 166 / 0.9);
	}

	/* Diamond ticks pinned along the top edge of the histogram for notable events.
	   Full 24×24px transparent hit target (WCAG 2.5.8) with a crisp 8px visual diamond inside. */
	.markers {
		position: absolute;
		inset-inline: 0;
		inset-block-start: -12px;
		block-size: 24px;
		pointer-events: none;
	}
	.marker {
		position: absolute;
		inset-block-start: 0;
		inline-size: 24px;
		block-size: 24px;
		padding: 0;
		border: 0;
		background: transparent;
		display: grid;
		place-items: center;
		translate: -50% 0;
		pointer-events: auto;
		cursor: pointer;
	}
	.marker::after {
		content: '';
		inline-size: 8px;
		block-size: 8px;
		border: 1.5px solid var(--abyss);
		border-radius: 2px;
		background: #fc69ab;
		transform: rotate(45deg);
		transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.marker.video::after {
		background: #feeba6;
	}
	@media (hover: hover) {
		.marker:hover::after {
			transform: rotate(45deg) scale(1.35);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.marker::after {
			transition: none;
		}
		.marker:hover::after {
			transform: rotate(45deg);
		}
	}

	.ends {
		display: flex;
		justify-content: space-between;
		font-size: 0.72rem;
		color: var(--ink-muted);
	}

	@media (max-width: 48rem) {
		.timeline {
			gap: 0.2rem;
		}
		.bar {
			gap: 0.5rem;
		}
		.play {
			inline-size: 2.05rem;
			block-size: 2.05rem;
		}
		.when {
			font-size: 0.82rem;
		}
	}
</style>
