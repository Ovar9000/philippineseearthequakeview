<!-- Earthquakes around one place: in the period on screen, and the strongest on record. -->
<script lang="ts">
	import QuakeRow from './QuakeRow.svelte';
	import type { Place } from '#lib/places/places.js';
	import { distanceKm } from '#lib/quakes/merge.js';
	import type { NearbyHistory, Quake } from '#lib/quakes/types.js';

	interface Props {
		place: Place;
		/** Quakes on the map, already filtered by period, size and depth. */
		quakes: Quake[];
		period: string;
		onpick: (q: Quake) => void;
		onclose: () => void;
	}
	let { place, quakes, period, onpick, onclose }: Props = $props();

	const KM = 100;
	const near = $derived(quakes.filter((q) => distanceKm(q, place) <= KM));
	const strongest = $derived(
		near.reduce<Quake | undefined>((a, q) => (!a || q.mag > a.mag ? q : a), undefined)
	);

	let history = $state.raw<NearbyHistory | null>(null);
	let problem = $state('');
	$effect(() => {
		const { lat, lon } = place;
		history = null;
		problem = '';
		const stop = new AbortController();
		// One decimal is about 11 km: enough for a 100 km circle, and never an exact address.
		fetch(`/api/near?lat=${lat.toFixed(1)}&lon=${lon.toFixed(1)}`, { signal: stop.signal })
			.then(async (res) => {
				if (res.ok) history = (await res.json()) as NearbyHistory;
				else
					problem =
						res.status === 400
							? 'This place is outside the area the atlas covers.'
							: "The history didn't load. Search again in a moment.";
			})
			.catch(() => {
				if (!stop.signal.aborted) problem = 'No connection. Search again when you are online.';
			});
		return () => stop.abort();
	});

	const YEAR = new Intl.DateTimeFormat('en-PH', {
		year: 'numeric',
		month: 'long',
		timeZone: 'Asia/Manila'
	});
	let closeBtn: HTMLButtonElement;
	$effect(() => {
		place;
		closeBtn?.focus({ preventScroll: true });
	});
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && onclose()} />

<article aria-labelledby="place-title">
	<header>
		<div>
			<h2 id="place-title">{place.name}</h2>
			{#if place.province && place.province !== place.name}<p class="sub">{place.province}</p>{/if}
		</div>
		<button
			bind:this={closeBtn}
			type="button"
			class="close"
			aria-label="Close place"
			onclick={onclose}
		>
			<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
		</button>
	</header>

	<section>
		<h3>Within {KM} km, {period}</h3>
		{#if near.length === 0}
			<p>No earthquakes on the map here.</p>
		{:else}
			<p>
				<strong>{near.length.toLocaleString()}</strong>
				{near.length === 1 ? 'earthquake' : 'earthquakes'}.
				{#if near.length > 1}The strongest:{/if}
			</p>
			{#if strongest}
				{@const q = strongest}
				<QuakeRow
					mag={q.mag}
					place="{Math.round(distanceKm(q, place))} km away"
					detail="{Math.round(q.depth)} km deep"
					onclick={() => onpick(q)}
				/>
			{/if}
		{/if}
	</section>

	<section>
		<h3>{history?.since ? `Since ${history.since}` : 'On record'}</h3>
		{#if history}
			{#if history.count === 0}
				<p>None of magnitude {history.minMag} or more on record within {history.km} km.</p>
			{:else}
				<p>
					<strong>{history.count}</strong> of magnitude {history.minMag} or more{history.count >
					history.strongest.length
						? `. The ${history.strongest.length} strongest:`
						: ':'}
				</p>
				<ul>
					{#each history.strongest as q (q.id)}
						<li>
							<QuakeRow
								mag={q.mag}
								place={YEAR.format(q.time)}
								detail="{Math.round(distanceKm(q, place))} km away, {Math.round(q.depth)} km deep"
								onclick={() => onpick(q)}
							/>
						</li>
					{/each}
				</ul>
			{/if}
		{:else}
			<p role="status">{problem || 'Loading…'}</p>
		{/if}
	</section>

	<p class="note">
		For the official hazards at an exact address, use
		<a href="https://hazardhunter.georisk.gov.ph/" target="_blank" rel="noopener noreferrer">
			HazardHunterPH
		</a>.
	</p>
</article>

<style>
	article {
		display: grid;
		gap: 0.75rem;
	}
	header {
		display: flex;
		justify-content: space-between;
		align-items: start;
		gap: 0.5rem;
	}
	h2 {
		margin: 0;
		font-size: 1.35rem;
		font-weight: 640;
		font-stretch: 112%;
		line-height: 1.15;
	}
	.sub {
		color: var(--ink-muted);
	}
	section {
		display: grid;
		gap: 0.3rem;
		padding-block-start: 0.7rem;
		border-block-start: 1px solid var(--line);
	}
	h3 {
		margin: 0;
		font-size: 0.85rem;
		font-weight: 620;
	}
	p {
		margin: 0;
		font-size: 0.86rem;
		color: var(--ink-secondary);
	}
	p strong {
		color: var(--ink);
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.note {
		font-size: 0.76rem;
		color: var(--ink-muted);
	}
	.note a {
		color: var(--ink-secondary);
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
</style>
