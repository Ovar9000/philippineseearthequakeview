<!-- One quake as a clickable line: colour, size, place, time. -->
<script lang="ts">
	import { magClass } from '#lib/quakes/region.js';

	interface Props {
		mag: number;
		place: string;
		/** Small text after the place: when, or how far away. */
		detail: string;
		/** What makes this quake worth listing, e.g. "Strongest this week". */
		label?: string;
		onclick: () => void;
	}
	let { mag, place, detail, label, onclick }: Props = $props();
</script>

<button type="button" {onclick}>
	<span class="dot" style:background={magClass(mag).hex} aria-hidden="true"></span>
	<strong>M{mag.toFixed(1)}</strong>
	<span class="text">
		{#if label}<span class="label">{label}</span>{/if}
		<span class="place">{place}</span>
		<span class="detail">{detail}</span>
	</span>
</button>

<style>
	button {
		display: grid;
		grid-template-columns: auto auto 1fr;
		align-items: baseline;
		gap: 0.45rem;
		inline-size: 100%;
		min-block-size: var(--target-size);
		padding: 0.3rem 0.4rem;
		margin-inline: -0.4rem;
		inline-size: calc(100% + 0.8rem);
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: var(--ink);
		font: inherit;
		text-align: start;
		cursor: pointer;
	}
	@media (hover: hover) {
		button:hover {
			background: var(--well);
		}
	}
	.dot {
		inline-size: 0.6rem;
		block-size: 0.6rem;
		border-radius: 50%;
	}
	strong {
		font-size: 0.92rem;
		font-weight: 640;
		font-stretch: 112%;
	}
	.text {
		display: grid;
		min-inline-size: 0;
		font-size: 0.84rem;
		line-height: 1.35;
	}
	.label,
	.detail {
		font-size: 0.75rem;
		color: var(--ink-muted);
	}
	.place {
		text-wrap: pretty;
	}
</style>
