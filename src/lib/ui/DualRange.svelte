<!--
	DualRange: a two-thumb slider built from two native <input type="range">s stacked on
	one track. Keyboard (arrows, Page Up/Down, Home/End), touch and screen readers all
	come from the browser; this component only lines them up and keeps low ≤ high.
	The inputs ignore pointer events except on their thumbs, so either thumb can be grabbed.
	Anything drawn behind the thumbs (a histogram, depth bands) comes in as `track`.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		min: number;
		max: number;
		step: number;
		low: number;
		high: number;
		lowLabel: string;
		highLabel: string;
		/** Spoken value, e.g. "300 km" or "12 March 2025". */
		valueText: (v: number) => string;
		/** Drawn behind the thumbs, filling the track. */
		track?: Snippet;
		/** Track height. */
		height?: string;
		onchange: (low: number, high: number) => void;
	}

	let {
		min,
		max,
		step,
		low,
		high,
		lowLabel,
		highLabel,
		valueText,
		track,
		height = '0.5rem',
		onchange
	}: Props = $props();

	const pct = (v: number) => ((v - min) / (max - min || 1)) * 100;

	function setLow(e: Event & { currentTarget: HTMLInputElement }) {
		const v = Math.min(Number(e.currentTarget.value), high);
		e.currentTarget.value = String(v);
		onchange(v, high);
	}
	function setHigh(e: Event & { currentTarget: HTMLInputElement }) {
		const v = Math.max(Number(e.currentTarget.value), low);
		e.currentTarget.value = String(v);
		onchange(low, v);
	}
</script>

<div class="dual" style:--h={height}>
	<div class="track">
		{@render track?.()}
		<!-- Outside the chosen range is shaded, so the selection reads at a glance. -->
		<span class="shade" style:left="0" style:width="{pct(low)}%"></span>
		<span class="shade" style:left="{pct(high)}%" style:right="0"></span>
	</div>
	<input
		type="range"
		{min}
		{max}
		{step}
		value={low}
		oninput={setLow}
		aria-label={lowLabel}
		aria-valuetext={valueText(low)}
	/>
	<input
		type="range"
		{min}
		{max}
		{step}
		value={high}
		oninput={setHigh}
		aria-label={highLabel}
		aria-valuetext={valueText(high)}
	/>
</div>

<style>
	.dual {
		position: relative;
		block-size: max(var(--h), var(--target-size));
		display: grid;
		align-items: center;
	}
	.track {
		position: relative;
		block-size: var(--h);
		border-radius: 4px;
		overflow: hidden;
		background: var(--well);
	}
	.shade {
		position: absolute;
		inset-block: 0;
		background: rgb(14 15 18 / 0.72);
		pointer-events: none;
	}
	input {
		position: absolute;
		inset: 0;
		inline-size: 100%;
		block-size: 100%;
		margin: 0;
		background: none;
		appearance: none;
		pointer-events: none;
	}
	input::-webkit-slider-runnable-track {
		background: none;
	}
	input::-moz-range-track {
		background: none;
	}
	input::-webkit-slider-thumb {
		appearance: none;
		pointer-events: auto;
		inline-size: 14px;
		block-size: calc(var(--h) + 10px);
		border-radius: 4px;
		background: var(--accent);
		box-shadow: 0 0 0 2px var(--abyss);
		cursor: grab;
	}
	input::-moz-range-thumb {
		pointer-events: auto;
		inline-size: 14px;
		block-size: calc(var(--h) + 10px);
		border: 0;
		border-radius: 4px;
		background: var(--accent);
		box-shadow: 0 0 0 2px var(--abyss);
		cursor: grab;
	}
	input:active::-webkit-slider-thumb {
		cursor: grabbing;
	}
	input:focus-visible::-webkit-slider-thumb {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	input:focus-visible::-moz-range-thumb {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
</style>
