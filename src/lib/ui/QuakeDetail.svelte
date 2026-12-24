<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import ShareLink from './ShareLink.svelte';
	import { agencyName, depthBand, magClass } from '#lib/quakes/region.js';
	import { formatCoord, formatPht, formatRelative } from '#lib/quakes/format.js';
	import { formatMmi } from '#lib/quakes/notable.js';
	import type { Story } from '#lib/quakes/event.js';
	import type { Quake } from '#lib/quakes/types.js';

	interface Props {
		quake: Quake;
		/** Where it struck, in words. */
		place: string;
		story: Story | null;
		/** Smaller quakes nearby in the week after; null when that can't be told. */
		followed: number | null;
		/** False while the tour is driving, so it doesn't pull the keyboard focus along. */
		takeFocus: boolean;
		shareUrl: string;
		onclose: () => void;
		children?: Snippet;
	}
	let { quake, place, story, followed, takeFocus, shareUrl, onclose, children }: Props = $props();

	const band = $derived(depthBand(quake.depth));
	const mag = $derived(magClass(quake.mag));
	/** Depth gauge scale: the deepest Philippine quakes are just under 700 km. */
	const GAUGE_KM = 700;
	const pct = (km: number) => `${(Math.min(km, GAUGE_KM) / GAUGE_KM) * 100}%`;

	const sourceInfo = $derived({
		kind: quake.source.slice(0, quake.source.indexOf(':')),
		id: quake.source.slice(quake.source.indexOf(':') + 1)
	});

	const shaking = $derived(story?.usgs?.mmi ?? story?.impact?.mmi ?? null);
	const felt = $derived(Math.max(story?.impact?.felt ?? 0, story?.usgs?.felt ?? 0));

	/** The agency's own page for the record we're showing. */
	const link = $derived.by(() => {
		const { kind, id } = sourceInfo;
		if (kind === 'emsc')
			return {
				href: `https://www.seismicportal.eu/eventdetails.html?unid=${encodeURIComponent(id)}`,
				label: 'Event details on EMSC'
			};
		if (kind === 'usgs')
			return {
				href: `https://earthquake.usgs.gov/earthquakes/eventpage/${encodeURIComponent(id)}`,
				label: 'Event page on USGS'
			};
		if (kind === 'isc')
			return {
				href: `https://www.isc.ac.uk/cgi-bin/web-db-run?event_id=${encodeURIComponent(id)}&out_format=ISF2&request=COMPREHENSIVE`,
				label: 'Bulletin on ISC'
			};
		return null;
	});
	let closeBtn: HTMLButtonElement;

	// Move focus into the panel when a new quake is opened, for keyboard users.
	$effect(() => {
		quake.id;
		if (untrack(() => takeFocus)) closeBtn?.focus({ preventScroll: true });
	});
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && onclose()} />

<article class="detail" aria-labelledby="detail-title">
	<header>
		<p class="mag">
			<span class="key" style:background={mag.hex} aria-hidden="true"></span>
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

	<h2 id="detail-title">{place}</h2>

	<dl>
		<div>
			<dt>Time</dt>
			<dd>{formatPht(quake.time)}<br /><span class="muted">{formatRelative(quake.time)}</span></dd>
		</div>
		<div>
			<dt>Depth</dt>
			<dd>
				{quake.depth.toFixed(0)} km, {band.label.toLowerCase()}
				<!-- Where this depth sits between the surface and 700 km, with the class boundaries. -->
				<span class="gauge" aria-hidden="true">
					<span class="tick" style:left={pct(70)}></span>
					<span class="tick" style:left={pct(300)}></span>
					<span class="marker" style:left={pct(quake.depth)}></span>
				</span>
				<span class="scale" aria-hidden="true"><span>0</span><span>700 km</span></span>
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
		{#if shaking}
			<div>
				<dt>Intensity</dt>
				<dd>{formatMmi(shaking)}</dd>
			</div>
		{/if}
		{#if felt > 0}
			<div>
				<dt>Felt</dt>
				<dd>{felt.toLocaleString()} {felt === 1 ? 'person' : 'people'} reported it</dd>
			</div>
		{/if}
		{#if followed}
			<div>
				<dt>Afterwards</dt>
				<dd>
					{followed.toLocaleString()} smaller {followed === 1 ? 'quake' : 'quakes'} within 100 km in the
					next 7 days
				</dd>
			</div>
		{/if}
		{#if story?.usgs?.tsunami || story?.impact?.tsunami}
			<div>
				<dt>Tsunami</dt>
				<dd>Alert / event flagged</dd>
			</div>
		{/if}
	</dl>

	{@render children?.()}

	<footer>
		{#if link}
			<a class="more" href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a>
		{/if}
		<ShareLink url={shareUrl} title="M{quake.mag.toFixed(1)} earthquake, {place}" />
	</footer>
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
		display: flex;
		align-items: baseline;
		margin: 0;
		font-size: 2.4rem;
		font-weight: 620;
		font-stretch: 118%;
		letter-spacing: -0.02em;
		line-height: 1;
	}
	.key {
		align-self: center;
		inline-size: 0.8rem;
		block-size: 0.8rem;
		margin-inline-end: 0.5rem;
		border-radius: 50%;
		box-shadow: 0 0 0 2px var(--abyss);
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
		font-size: 1.05rem;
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
	.gauge {
		position: relative;
		display: block;
		block-size: 6px;
		margin-block: 0.45rem 0.2rem;
		border-radius: 3px;
		/* Lighter near the surface, darker with depth: the same "deeper = darker" as the depth classes. */
		background: linear-gradient(to right, rgb(216 215 210 / 0.35), rgb(100 99 95 / 0.6));
	}
	.tick {
		position: absolute;
		inset-block: -2px;
		inline-size: 1px;
		background: var(--ink-muted);
	}
	.marker {
		position: absolute;
		inset-block-start: 50%;
		inline-size: 12px;
		block-size: 12px;
		translate: -50% -50%;
		border-radius: 50%;
		background: var(--ink);
		box-shadow: 0 0 0 2px var(--abyss);
	}
	.scale {
		display: flex;
		justify-content: space-between;
		font-size: 0.72rem;
		color: var(--ink-muted);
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
	footer {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.75rem;
		padding-block-start: 0.7rem;
		border-block-start: 1px solid var(--line);
		font-size: 0.84rem;
	}
	.more {
		color: var(--accent);
	}
</style>
