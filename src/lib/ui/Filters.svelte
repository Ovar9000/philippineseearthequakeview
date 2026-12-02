<!--
	Filters that double as the legend: the colour key IS the control.
	- Magnitude: the five colour classes in a row; pick the smallest one to show.
	- Depth: the three standard classes, each switchable, so you can peel away the
	  shallow quakes and look at the deep ones that trace the sinking plates.
	Counts are cross-filtered: magnitude counts respect the depth switches and vice versa.
-->
<script lang="ts">
	import { DEPTH_BANDS, MAG_CLASSES, type DepthBand } from '#lib/quakes/region.js';

	interface Props {
		/** Quakes per magnitude class (after the depth filter). */
		magCounts: number[];
		/** Quakes per depth class (after the magnitude filter). */
		depthCounts: Record<DepthBand['key'], number>;
		/** Index into MAG_CLASSES of the smallest class shown. */
		minClass: number;
		depthOn: Record<DepthBand['key'], boolean>;
	}

	let { magCounts, depthCounts, minClass = $bindable(), depthOn = $bindable() }: Props = $props();

	const fmt = (n: number) => n.toLocaleString();
	/** Position of each depth class on a 0–700 km scale, for the little depth glyph. */
	const span = (i: number) => {
		const top = i === 0 ? 0 : DEPTH_BANDS[i - 1].max;
		const bottom = Math.min(DEPTH_BANDS[i].max, 700);
		return { top: (top / 700) * 100, height: ((bottom - top) / 700) * 100 };
	};
</script>

<fieldset class="mag">
	<legend>Magnitude <span class="aside">smallest shown</span></legend>
	<div class="ramp">
		{#each MAG_CLASSES as c, i (c.label)}
			<label class:off={i < minClass}>
				<input
					type="radio"
					name="min-mag"
					value={i}
					bind:group={minClass}
					aria-label="Show magnitude {c.label} and above ({fmt(magCounts[i])} quakes in this class)"
				/>
				<span class="bar" style:background={c.hex}></span>
				<span class="range">{c.label}</span>
				<span class="count">{fmt(magCounts[i])}</span>
			</label>
		{/each}
	</div>
</fieldset>

<fieldset class="depth">
	<legend>Depth <span class="aside">below the surface</span></legend>
	{#each DEPTH_BANDS as b, i (b.key)}
		<label class:off={!depthOn[b.key]}>
			<input type="checkbox" bind:checked={depthOn[b.key]} />
			<span class="glyph" aria-hidden="true">
				<span style:top="{span(i).top}%" style:height="{span(i).height}%" style:background={b.hex}
				></span>
			</span>
			<span class="name">{b.label}</span>
			<span class="range">{b.range}</span>
			<span class="count">{fmt(depthCounts[b.key])}</span>
		</label>
	{/each}
</fieldset>

<style>
	fieldset {
		margin: 0;
		padding: 0;
		border: 0;
		min-inline-size: 0;
	}
	legend {
		padding: 0;
		margin-block-end: 0.5rem;
		font-size: 0.85rem;
		font-weight: 600;
		color: var(--ink);
	}
	.aside {
		font-weight: 400;
		color: var(--ink-muted);
		margin-inline-start: 0.3rem;
	}
	input {
		position: absolute;
		opacity: 0;
		pointer-events: none;
	}
	label {
		cursor: pointer;
		user-select: none;
	}
	label:has(input:focus-visible) {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
		border-radius: 6px;
	}

	/* Magnitude: one continuous ramp split into five clickable steps. */
	.ramp {
		display: grid;
		grid-template-columns: repeat(5, 1fr);
		gap: 2px;
	}
	.ramp label {
		display: grid;
		gap: 0.3rem;
		justify-items: start;
		padding-block-end: 0.15rem;
		min-block-size: var(--target-size);
	}
	.bar {
		inline-size: 100%;
		block-size: 10px;
		transition: opacity 150ms ease;
	}
	.ramp label:first-child .bar {
		border-start-start-radius: 5px;
		border-end-start-radius: 5px;
	}
	.ramp label:last-child .bar {
		border-start-end-radius: 5px;
		border-end-end-radius: 5px;
	}
	/* The chosen minimum gets a notch above its step. */
	.ramp label:has(input:checked) .bar {
		box-shadow:
			0 0 0 2px var(--abyss),
			0 0 0 3.5px var(--ink);
	}
	.ramp .range {
		font-size: 0.8rem;
		color: var(--ink-secondary);
	}
	.ramp .count {
		font-size: 0.72rem;
		color: var(--ink-muted);
	}
	.ramp label.off .bar {
		opacity: 0.18;
	}
	.ramp label.off .range,
	.ramp label.off .count {
		color: rgb(125 145 163 / 0.55);
	}

	/* Depth: three switchable rows with a glyph showing where each class sits. */
	.depth {
		display: grid;
		gap: 2px;
	}
	.depth label {
		display: grid;
		grid-template-columns: 0.55rem 1fr auto 3.2rem;
		align-items: center;
		gap: 0.65rem;
		min-block-size: var(--target-size);
		padding-inline: 0.5rem;
		border-radius: 8px;
		background: var(--well);
	}
	.glyph {
		position: relative;
		inline-size: 0.55rem;
		block-size: 1.4rem;
		border-radius: 2px;
		background: rgb(160 195 225 / 0.1);
		overflow: hidden;
	}
	.glyph span {
		position: absolute;
		inset-inline: 0;
	}
	.name {
		font-size: 0.88rem;
	}
	.depth .range {
		font-size: 0.78rem;
		color: var(--ink-muted);
	}
	.depth .count {
		text-align: end;
		font-size: 0.85rem;
	}
	.depth label.off {
		background: transparent;
		box-shadow: inset 0 0 0 1px var(--line);
	}
	.depth label.off .name,
	.depth label.off .count {
		color: var(--ink-muted);
		text-decoration: line-through;
		text-decoration-color: rgb(125 145 163 / 0.6);
	}
	.depth label.off .glyph span {
		opacity: 0.25;
	}
	@media (hover: hover) {
		.depth label:hover {
			background: var(--raised);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.bar {
			transition: none;
		}
	}
</style>
