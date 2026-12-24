<!--
	NotableSpotlight: impact statistics, damage estimates, and click-to-play footage
	for landmark & damaging Philippine earthquakes. Appears automatically (with slowed
	playback, never hard-pausing) as the timeline playhead crosses a notable quake,
	or whenever the user clicks a notable quake on the map or timeline.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import ShareLink from './ShareLink.svelte';
	import { magClass, depthBand } from '#lib/quakes/region.js';
	import { formatPht } from '#lib/quakes/format.js';
	import {
		fetchUsgsImpact,
		formatDamage,
		formatMmi,
		PRICE_MONTH,
		USD_PHP,
		type NotableEvent,
		type UsgsImpactDetail
	} from '#lib/quakes/notable.js';

	interface Props {
		event: NotableEvent;
		/** True when triggered automatically during timeline playback slowdown. */
		fromPlayback?: boolean;
		/** Pause playback when the user clicks to watch embedded video footage. */
		onwatch?: () => void;
		/** Focus the map camera on this earthquake's hypocentre. */
		onfocus?: () => void;
		/** Keep playback slowed while pointer/focus is inside the card. */
		onhold?: (holding: boolean) => void;
		onclose: () => void;
		shareUrl: string;
		children?: Snippet;
	}

	let {
		event,
		fromPlayback = false,
		onwatch,
		onfocus,
		onhold,
		onclose,
		shareUrl,
		children
	}: Props = $props();

	let watching = $state(false);
	let imgFailed = $state(false);
	let usgsDetail = $state<UsgsImpactDetail | null>(null);

	const mag = $derived(magClass(event.mag));
	const depthInfo = $derived(event.depth !== null ? depthBand(event.depth) : null);
	const damage = $derived(formatDamage(event));
	const mmi = $derived(usgsDetail?.mmi ?? event.mmi);
	const felt = $derived(usgsDetail?.felt);
	const alert = $derived(usgsDetail?.alert ?? event.alert);
	const tsunami = $derived(Boolean(event.tsunami || usgsDetail?.tsunami));

	const videoThumb = $derived(
		event.media?.youtubeId
			? `https://i.ytimg.com/vi/${event.media.youtubeId}/hqdefault.jpg`
			: undefined
	);
	const posterUrl = $derived(!imgFailed ? (event.media?.imageUrl ?? videoThumb) : videoThumb);

	// Reset embedded player and fetch live USGS impact metadata when the event changes.
	$effect(() => {
		const id = event.usgsId;
		watching = false;
		imgFailed = false;
		usgsDetail = null;
		if (!id) return;
		let cancelled = false;
		fetchUsgsImpact(id).then((d) => {
			if (!cancelled) usgsDetail = d;
		});
		return () => {
			cancelled = true;
		};
	});

	function startVideo() {
		watching = true;
		onwatch?.();
	}

	const ALERT_TEXT: Record<string, string> = {
		green: 'PAGER Green (minimal losses)',
		yellow: 'PAGER Yellow (localized damage)',
		orange: 'PAGER Orange (significant losses)',
		red: 'PAGER Red (severe losses)'
	};
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && onclose()} />

<article
	class="spotlight"
	aria-labelledby="spotlight-title"
	onpointerenter={() => onhold?.(true)}
	onpointerleave={() => onhold?.(false)}
>
	{#if event.media?.youtubeId && watching}
		<div class="media frame">
			<iframe
				title="Video footage: {event.media.videoTitle ?? event.title}"
				src="https://www.youtube-nocookie.com/embed/{event.media.youtubeId}?autoplay=1&rel=0"
				allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
				allowfullscreen
			></iframe>
		</div>
	{:else if event.media?.youtubeId}
		<button
			type="button"
			class="media facade"
			onclick={startVideo}
			aria-label="Play footage: {event.media.videoTitle ?? event.title}"
		>
			{#if posterUrl}
				<img
					src={posterUrl}
					alt={event.media.imageAlt ?? event.title}
					loading="lazy"
					onerror={() => (imgFailed = true)}
				/>
			{/if}
			<span class="scrim" aria-hidden="true"></span>
			<span class="play-btn" aria-hidden="true">
				<svg viewBox="0 0 20 20"><path d="M6 4.5v11l10-5.5z" /></svg>
			</span>
			<span class="caption">
				<strong>Watch footage</strong>
				{#if event.media.videoCredit}
					<span> · {event.media.videoCredit}</span>
				{/if}
			</span>
		</button>
	{:else if posterUrl}
		<img
			class="photo"
			src={posterUrl}
			alt={event.media?.imageAlt ?? event.title}
			loading="lazy"
			onerror={() => (imgFailed = true)}
		/>
	{/if}

	<header>
		<div class="headline">
			<p class="mag-line">
				<span class="swatch" style:background={mag.hex} aria-hidden="true"></span>
				<strong>M{event.mag.toFixed(1)}</strong>
				<span class="when">· {formatPht(event.time)}</span>
			</p>
			<h2 id="spotlight-title">{event.title}</h2>
		</div>
		<button
			type="button"
			class="close"
			aria-label="Close notable earthquake spotlight"
			onclick={onclose}
		>
			<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
		</button>
	</header>

	<dl class="metrics">
		{#if event.deaths}
			<div>
				<dt>Fatalities</dt>
				<dd>{event.deaths.toLocaleString()}</dd>
			</div>
		{/if}
		{#if event.injuries}
			<div>
				<dt>Injured</dt>
				<dd>{event.injuries.toLocaleString()}</dd>
			</div>
		{/if}
		{#if damage}
			<div class="damage">
				<dt>{damage.adjusted ? "Est. damage, in today's pesos" : 'Est. damage'}</dt>
				<dd
					title={damage.adjusted
						? `Adjusted for US inflation to ${PRICE_MONTH} prices, at ₱${USD_PHP.toFixed(2)} per US dollar (${PRICE_MONTH} average)`
						: undefined}
				>
					{damage.value}
				</dd>
				<dd class="note">{damage.note}</dd>
			</div>
		{/if}
		{#if event.housesDestroyed}
			<div>
				<dt>Homes destroyed</dt>
				<dd>{event.housesDestroyed.toLocaleString()}</dd>
			</div>
		{:else if event.housesDamaged}
			<div>
				<dt>Homes damaged</dt>
				<dd>{event.housesDamaged.toLocaleString()}</dd>
			</div>
		{/if}
		{#if mmi}
			<div>
				<dt>Max intensity</dt>
				<dd>{formatMmi(mmi)}</dd>
			</div>
		{/if}
		{#if event.depth !== null && depthInfo}
			<div>
				<dt>Depth</dt>
				<dd>{Math.round(event.depth)} km · {depthInfo.label.toLowerCase()}</dd>
			</div>
		{/if}
		{#if felt && felt > 0}
			<div>
				<dt>Felt reports</dt>
				<dd>{felt.toLocaleString()}</dd>
			</div>
		{/if}
		{#if tsunami}
			<div>
				<dt>Tsunami</dt>
				<dd>Recorded / warning issued</dd>
			</div>
		{/if}
	</dl>

	{#if alert && ALERT_TEXT[alert]}
		<p class="pager" data-alert={alert}>{ALERT_TEXT[alert]}</p>
	{/if}

	{#if event.summary}
		<p class="summary">{event.summary}</p>
	{/if}

	{@render children?.()}

	<footer>
		{#if fromPlayback && !watching}
			<span class="playback-note">Playback slowed · hover to hold</span>
		{:else if onfocus}
			<button type="button" class="action" onclick={onfocus}>Focus on map</button>
			<ShareLink url={shareUrl} title={event.title} />
		{/if}
		<div class="links">
			{#if event.usgsId}
				<a
					href="https://earthquake.usgs.gov/earthquakes/eventpage/{encodeURIComponent(
						event.usgsId
					)}"
					target="_blank"
					rel="noopener noreferrer"
				>
					USGS<span class="visually-hidden"> event page for {event.title}</span>
				</a>
			{/if}
			{#if event.wikiUrl}
				<a href={event.wikiUrl} target="_blank" rel="noopener noreferrer">
					Wikipedia<span class="visually-hidden"> article for {event.title}</span>
				</a>
			{/if}
		</div>
	</footer>
</article>

<style>
	.spotlight {
		container-type: inline-size;
		display: grid;
		gap: 0.7rem;
		opacity: 1;
		translate: 0 0;
		transition:
			opacity 220ms cubic-bezier(0.22, 1, 0.36, 1),
			translate 220ms cubic-bezier(0.22, 1, 0.36, 1);
	}

	@starting-style {
		.spotlight {
			opacity: 0;
			translate: 0 10px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.spotlight {
			translate: none;
			transition-duration: 100ms;
		}
		@starting-style {
			.spotlight {
				translate: none;
			}
		}
	}

	.media,
	.photo {
		inline-size: 100%;
		aspect-ratio: 16 / 9;
		border-radius: 8px;
		overflow: hidden;
		background: #090a0d;
		border: 1px solid var(--line);
	}
	.photo {
		display: block;
		object-fit: cover;
	}
	/* Phone-width cards: a shorter strip, so the numbers show without scrolling. */
	@container (max-width: 26rem) {
		.media,
		.photo {
			aspect-ratio: 21 / 9;
		}
	}
	.frame iframe {
		inline-size: 100%;
		block-size: 100%;
		border: 0;
		display: block;
	}
	.facade {
		position: relative;
		padding: 0;
		cursor: pointer;
		display: block;
		text-align: start;
		color: var(--ink);
		font: inherit;
	}
	.facade img {
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
		display: block;
		transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.scrim {
		position: absolute;
		inset: 0;
		background: linear-gradient(
			to top,
			rgb(10 11 14 / 0.85) 0%,
			rgb(10 11 14 / 0.25) 48%,
			rgb(10 11 14 / 0.15) 100%
		);
	}
	.play-btn {
		position: absolute;
		inset-block-start: 50%;
		inset-inline-start: 50%;
		translate: -50% -50%;
		inline-size: 3rem;
		block-size: 3rem;
		border-radius: 50%;
		display: grid;
		place-items: center;
		background: rgb(19 20 23 / 0.88);
		border: 1px solid rgb(255 255 255 / 0.28);
		color: var(--ink);
		transition:
			background-color 160ms ease,
			transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.play-btn svg {
		inline-size: 1.2rem;
		block-size: 1.2rem;
		fill: currentColor;
		translate: 1px 0;
	}
	@media (hover: hover) {
		.facade:hover img {
			transform: scale(1.03);
		}
		.facade:hover .play-btn {
			background: var(--accent);
			color: var(--abyss);
			transform: scale(1.06);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.facade img,
		.play-btn {
			transition: none;
		}
		.facade:hover img,
		.facade:hover .play-btn {
			transform: none;
		}
	}
	.caption {
		position: absolute;
		inset-inline: 0.65rem;
		inset-block-end: 0.5rem;
		font-size: 0.78rem;
		color: var(--ink-secondary);
		line-height: 1.3;
	}
	.caption strong {
		color: var(--ink);
		font-weight: 600;
	}

	header {
		display: flex;
		justify-content: space-between;
		align-items: start;
		gap: 0.5rem;
	}
	.headline {
		display: grid;
		gap: 0.2rem;
		min-inline-size: 0;
	}
	.mag-line {
		margin: 0;
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.35rem;
		font-size: 0.85rem;
		color: var(--ink);
	}
	.mag-line strong {
		font-size: 1.05rem;
		font-weight: 650;
		font-stretch: 112%;
	}
	.swatch {
		inline-size: 0.68rem;
		block-size: 0.68rem;
		border-radius: 50%;
		box-shadow: 0 0 0 1.5px var(--abyss);
		flex-shrink: 0;
	}
	.when {
		color: var(--ink-muted);
		font-size: 0.8rem;
	}
	h2 {
		margin: 0;
		font-size: 1.05rem;
		font-weight: 620;
		line-height: 1.25;
		text-wrap: balance;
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
		flex-shrink: 0;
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

	.metrics {
		margin: 0;
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.45rem 0.75rem;
		padding-block: 0.55rem;
		border-block: 1px solid var(--line);
	}
	@container (min-width: 24rem) {
		.metrics {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	.metrics div {
		display: grid;
		gap: 0.08rem;
	}
	dt {
		font-size: 0.74rem;
		color: var(--ink-muted);
	}
	dd {
		margin: 0;
		font-size: 0.92rem;
		font-weight: 600;
		color: var(--ink);
		font-variant-numeric: tabular-nums;
	}
	dd.note {
		font-size: 0.72rem;
		font-weight: 400;
		color: var(--ink-muted);
	}
	/* The damage figure carries its own note, so give it room to wrap. */
	.metrics .damage {
		grid-column: span 2;
	}

	.pager {
		margin: 0;
		font-size: 0.8rem;
		color: var(--ink-secondary);
		padding-inline-start: 0.55rem;
		border-inline-start: 2.5px solid var(--ink-muted);
	}
	.pager[data-alert='green'] {
		border-inline-start-color: #7cc489;
	}
	.pager[data-alert='yellow'] {
		border-inline-start-color: #f0cf65;
	}
	.pager[data-alert='orange'] {
		border-inline-start-color: #ee964b;
	}
	.pager[data-alert='red'] {
		border-inline-start-color: #eb5e6c;
	}

	.summary {
		margin: 0;
		font-size: 0.85rem;
		line-height: 1.48;
		color: var(--ink-secondary);
		max-inline-size: 62ch;
		text-wrap: pretty;
	}

	footer {
		display: flex;
		justify-content: space-between;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.5rem;
		font-size: 0.78rem;
		color: var(--ink-muted);
	}
	.playback-note {
		color: var(--ink-secondary);
	}
	.action {
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent);
		font: inherit;
		font-weight: 600;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}
	.links {
		display: flex;
		gap: 0.75rem;
		margin-inline-start: auto;
	}
	.links a {
		color: var(--ink-secondary);
		text-underline-offset: 2px;
	}
	@media (hover: hover) {
		.links a:hover {
			color: var(--ink);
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
</style>
