<!--
	Filters that double as the legend.
	- Magnitude: a fine slider (0.1 steps) whose track IS the colour key; everything left
	  of the thumb is hidden. Under it, the five colour classes with their counts.
	- Depth: a two-thumb slider from the surface to 700 km over the three depth classes;
	  the class names below are one-click presets.
	Counts are cross-filtered: magnitude counts respect depth and time, depth counts
	respect magnitude and time.
-->
<script lang="ts">
	import {
		BIG_MAG,
		DEPTH_BANDS,
		DEPTH_MAX_KM,
		MAG_CLASSES,
		MAG_SLIDER,
		type DepthBand
	} from '#lib/quakes/region.js';
	import DualRange from './DualRange.svelte';

	interface Props {
		/** Quakes per magnitude class (after the depth and time filters). */
		magCounts: number[];
		/** Quakes per depth class (after the magnitude and time filters). */
		depthCounts: Record<DepthBand['key'], number>;
		/** Smallest magnitude shown; MAG_SLIDER.min means "all". */
		magMin: number;
		/** Depth range shown, km. The top end at DEPTH_MAX_KM includes anything deeper. */
		depthRange: [number, number];
	}

	let { magCounts, depthCounts, magMin = $bindable(), depthRange = $bindable() }: Props = $props();

	const fmt = (n: number) => n.toLocaleString();
	const magPct = (m: number) => ((m - MAG_SLIDER.min) / (MAG_SLIDER.max - MAG_SLIDER.min)) * 100;
	const depthPct = (km: number) => (Math.min(km, DEPTH_MAX_KM) / DEPTH_MAX_KM) * 100;

	/** The colour key as hard-edged gradient stops, so each class is a solid block. */
	const rampGradient = MAG_CLASSES.map((c, i) => {
		const from = i === 0 ? 0 : magPct(c.min);
		const to = i === MAG_CLASSES.length - 1 ? 100 : magPct(MAG_CLASSES[i + 1].min);
		return `${c.hex} ${from}% ${to}%`;
	}).join(', ');

	const magLabel = $derived(
		magMin <= MAG_SLIDER.min ? 'All sizes' : `M${magMin.toFixed(1)} and up`
	);

	/** Where each depth class sits on the 0–700 km track. */
	const bands = DEPTH_BANDS.map((b, i) => {
		const top = i === 0 ? 0 : DEPTH_BANDS[i - 1].max;
		const bottom = Math.min(b.max, DEPTH_MAX_KM);
		return { ...b, top, bottom };
	});
	const depthLabel = $derived(
		depthRange[0] === 0 && depthRange[1] >= DEPTH_MAX_KM
			? 'All depths'
			: `${depthRange[0]}–${depthRange[1] >= DEPTH_MAX_KM ? `${DEPTH_MAX_KM}+` : depthRange[1]} km`
	);
	const isPreset = (b: (typeof bands)[number]) =>
		depthRange[0] === b.top && depthRange[1] === b.bottom;
</script>

<div class="filter">
	<div class="head">
		<label for="mag-min">Magnitude</label>
		<output for="mag-min">{magLabel}</output>
	</div>
	<div class="mag-track" style:--ramp="linear-gradient(to right, {rampGradient})">
		<span class="mag-shade" style:width="{magPct(magMin)}%"></span>
		<input
			id="mag-min"
			type="range"
			min={MAG_SLIDER.min}
			max={MAG_SLIDER.max}
			step={MAG_SLIDER.step}
			bind:value={magMin}
			aria-valuetext={magMin <= MAG_SLIDER.min
				? 'All magnitudes'
				: `Magnitude ${magMin.toFixed(1)} and above`}
		/>
	</div>
	<ol class="classes" aria-label="Magnitude colours and counts">
		{#each MAG_CLASSES as c, i (c.label)}
			<li class:off={i < MAG_CLASSES.length - 1 && MAG_CLASSES[i + 1].min <= magMin}>
				<span
					class="swatch"
					class:ringed={c.min >= BIG_MAG}
					style:background={c.hex}
					aria-hidden="true"
				></span>
				<span class="range">{c.label}</span>
				<span class="count">{fmt(magCounts[i])}</span>
			</li>
		{/each}
	</ol>
</div>

<div class="filter">
	<div class="head">
		<span id="depth-label" class="label">Depth</span>
		<output>{depthLabel}</output>
	</div>
	<DualRange
		min={0}
		max={DEPTH_MAX_KM}
		step={5}
		low={depthRange[0]}
		high={depthRange[1]}
		lowLabel="Shallowest depth shown"
		highLabel="Deepest depth shown"
		valueText={(v) => (v >= DEPTH_MAX_KM ? `${DEPTH_MAX_KM} km or deeper` : `${v} km`)}
		height="0.6rem"
		onchange={(lo, hi) => (depthRange = [lo, hi])}
	>
		{#snippet track()}
			{#each bands as b (b.key)}
				<span
					class="band"
					style:left="{depthPct(b.top)}%"
					style:width="{depthPct(b.bottom) - depthPct(b.top)}%"
					style:background={b.hex}
				></span>
			{/each}
		{/snippet}
	</DualRange>
	<div class="presets" role="group" aria-labelledby="depth-label">
		{#each bands as b (b.key)}
			<button
				type="button"
				aria-pressed={isPreset(b)}
				onclick={() => (depthRange = isPreset(b) ? [0, DEPTH_MAX_KM] : [b.top, b.bottom])}
			>
				<span class="name">{b.label}</span>
				<span class="range">{b.range}</span>
				<span class="count">{fmt(depthCounts[b.key])}</span>
			</button>
		{/each}
	</div>
</div>

<style>
	.filter {
		display: grid;
		gap: 0.45rem;
	}
	.head {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 0.5rem;
	}
	.head label,
	.label {
		font-size: 0.85rem;
		font-weight: 600;
	}
	output {
		font-size: 0.82rem;
		color: var(--ink-secondary);
	}

	/* Magnitude: a native range input drawn over the colour key. */
	.mag-track {
		position: relative;
		display: grid;
		align-items: center;
		block-size: var(--target-size);
	}
	.mag-track::before {
		content: '';
		grid-area: 1 / 1;
		block-size: 0.6rem;
		border-radius: 4px;
		background: var(--ramp);
	}
	.mag-shade {
		grid-area: 1 / 1;
		justify-self: start;
		block-size: 0.6rem;
		border-radius: 4px 0 0 4px;
		background: rgb(14 15 18 / 0.75);
		pointer-events: none;
	}
	.mag-track input {
		grid-area: 1 / 1;
		inline-size: 100%;
		margin: 0;
		background: none;
		appearance: none;
	}
	.mag-track input::-webkit-slider-runnable-track {
		background: none;
	}
	.mag-track input::-moz-range-track {
		background: none;
	}
	.mag-track input::-webkit-slider-thumb {
		appearance: none;
		inline-size: 14px;
		block-size: 1.15rem;
		border-radius: 4px;
		background: var(--accent);
		box-shadow: 0 0 0 2px var(--abyss);
		cursor: grab;
	}
	.mag-track input::-moz-range-thumb {
		inline-size: 14px;
		block-size: 1.15rem;
		border: 0;
		border-radius: 4px;
		background: var(--accent);
		box-shadow: 0 0 0 2px var(--abyss);
		cursor: grab;
	}
	.mag-track input:focus-visible::-webkit-slider-thumb {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.mag-track input:focus-visible::-moz-range-thumb {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}

	.classes {
		display: grid;
		grid-template-columns: 1.3fr repeat(4, 1fr);
		gap: 0.25rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.classes li {
		display: grid;
		grid-template-columns: auto 1fr;
		column-gap: 0.3rem;
		align-items: center;
	}
	.swatch {
		inline-size: 0.5rem;
		block-size: 0.5rem;
		border-radius: 50%;
	}
	/* Matches the light ring the map draws around the strongest quakes. */
	.swatch.ringed {
		outline: 1px solid rgb(236 235 230 / 0.7);
		outline-offset: 1px;
	}
	.classes .range {
		font-size: 0.74rem;
		color: var(--ink-secondary);
		white-space: nowrap;
	}
	.classes .count {
		grid-column: 2;
		font-size: 0.7rem;
		color: var(--ink-muted);
	}
	.classes li.off {
		opacity: 0.4;
	}

	.band {
		position: absolute;
		inset-block: 0;
		opacity: 0.75;
	}

	.presets {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 0.3rem;
	}
	.presets button {
		display: grid;
		justify-items: start;
		gap: 0.05rem;
		min-block-size: var(--target-size);
		padding: 0.35rem 0.5rem;
		border: 1px solid var(--line);
		border-radius: 8px;
		background: transparent;
		color: var(--ink-secondary);
		font: inherit;
		text-align: start;
		cursor: pointer;
	}
	.presets button[aria-pressed='true'] {
		background: var(--raised);
		border-color: var(--ink-muted);
		color: var(--ink);
	}
	@media (hover: hover) {
		.presets button:hover {
			border-color: var(--ink-muted);
			color: var(--ink);
		}
	}
	.presets .name {
		font-size: 0.8rem;
		font-weight: 600;
	}
	.presets .range,
	.presets .count {
		font-size: 0.7rem;
		color: var(--ink-muted);
	}
</style>
