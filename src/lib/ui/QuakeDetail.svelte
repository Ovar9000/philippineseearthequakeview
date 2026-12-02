<script lang="ts">
	import { agencyName, depthBand, prettyRegion } from '#lib/quakes/region.js';
	import { formatCoord, formatPht, formatRelative } from '#lib/quakes/format.js';
	import type { Quake } from '#lib/quakes/types.js';

	let { quake, onclose }: { quake: Quake; onclose: () => void } = $props();

	const band = $derived(depthBand(quake.depth));

	/** The agency's own page for the record we're showing. */
	const link = $derived.by(() => {
		const [source, id] = [
			quake.source.slice(0, quake.source.indexOf(':')),
			quake.source.slice(quake.source.indexOf(':') + 1)
		];
		if (source === 'emsc')
			return {
				href: `https://www.seismicportal.eu/eventdetails.html?unid=${encodeURIComponent(id)}`,
				label: 'Event details on EMSC'
			};
		if (source === 'usgs')
			return {
				href: `https://earthquake.usgs.gov/earthquakes/eventpage/${encodeURIComponent(id)}`,
				label: 'Event page on USGS'
			};
		return null;
	});
	let closeBtn: HTMLButtonElement;

	// Move focus into the panel when a new quake is opened, for keyboard users.
	$effect(() => {
		quake.id;
		closeBtn?.focus({ preventScroll: true });
	});
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && onclose()} />

<article class="detail" aria-labelledby="detail-title">
	<header>
		<p class="mag">
			<span class="m">M</span>{quake.mag.toFixed(1)}
			{#if quake.magType}<span class="type">{quake.magType}</span>{/if}
		</p>
		<button
			bind:this={closeBtn}
			class="close"
			type="button"
			aria-label="Close details"
			onclick={onclose}
		>
			<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
		</button>
	</header>

	<h2 id="detail-title">{prettyRegion(quake.region) || 'Unnamed region'}</h2>

	<dl>
		<div>
			<dt>Time</dt>
			<dd>{formatPht(quake.time)}<br /><span class="muted">{formatRelative(quake.time)}</span></dd>
		</div>
		<div>
			<dt>Depth</dt>
			<dd>
				<span class="swatch" style:background={band.hex} aria-hidden="true"></span>
				{quake.depth.toFixed(0)} km · {band.label.toLowerCase()}
			</dd>
		</div>
		<div>
			<dt>Location</dt>
			<dd>{formatCoord(quake.lat, quake.lon)}</dd>
		</div>
		<div>
			<dt>Source</dt>
			<dd>{agencyName(quake.author)}</dd>
		</div>
	</dl>

	{#if link}
		<a class="more" href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a>
	{/if}
</article>

<style>
	.detail {
		display: grid;
		gap: 0.6rem;
	}
	header {
		display: flex;
		justify-content: space-between;
		align-items: start;
	}
	.mag {
		margin: 0;
		font-size: 2.25rem;
		font-weight: 650;
		line-height: 1;
		font-variant-numeric: tabular-nums;
	}
	.m {
		font-size: 1.2rem;
		color: var(--ink-muted);
		margin-inline-end: 0.1rem;
	}
	.type {
		font-size: 0.8rem;
		font-weight: 400;
		color: var(--ink-muted);
		margin-inline-start: 0.35rem;
	}
	h2 {
		margin: 0;
		font-size: 1rem;
		font-weight: 600;
		text-wrap: balance;
	}
	dl {
		margin: 0;
		display: grid;
		gap: 0.45rem;
	}
	dl div {
		display: grid;
		grid-template-columns: 5rem 1fr;
		gap: 0.5rem;
	}
	dt {
		color: var(--ink-muted);
		font-size: 0.85rem;
	}
	dd {
		margin: 0;
		font-variant-numeric: tabular-nums;
	}
	.muted {
		color: var(--ink-muted);
		font-size: 0.85rem;
	}
	.swatch {
		display: inline-block;
		inline-size: 0.7rem;
		block-size: 0.7rem;
		border-radius: 50%;
		vertical-align: -0.05rem;
		margin-inline-end: 0.2rem;
	}
	.close {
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
	.close svg {
		inline-size: 1rem;
		block-size: 1rem;
		stroke: currentColor;
		stroke-width: 1.6;
		stroke-linecap: round;
	}
	@media (hover: hover) {
		.close:hover {
			color: var(--ink);
			border-color: var(--ink-muted);
		}
	}
	.more {
		color: var(--accent);
		font-size: 0.9rem;
	}
</style>
