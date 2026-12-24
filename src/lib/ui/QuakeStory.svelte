<!--
	What a quake did and why: its headlines, how hard nearby cities shook, and which way the
	rock moved. Shared by the plain detail card and the spotlight for notable quakes.
-->
<script lang="ts">
	import Beachball from './Beachball.svelte';
	import NewsList from './NewsList.svelte';
	import { slabOfQuake, type Slab } from '#lib/geology/slabs.js';
	import type { NearPlace } from '#lib/places/places.js';
	import type { Story } from '#lib/quakes/event.js';
	import { FAULT_TEXT, faultKind } from '#lib/quakes/fault.js';
	import { estimateIntensity, feelsLike, roman } from '#lib/quakes/intensity.js';
	import { arrivalSeconds, WAVE_SPEEDUP } from '#lib/quakes/waves.js';
	import type { Quake } from '#lib/quakes/types.js';

	interface Props {
		quake: Quake;
		story: Story | null;
		slabs: Slab[];
		/** Finds cities near a point; undefined until the place list has loaded. */
		citiesAround?: (at: Quake, maxKm: number, limit: number) => NearPlace[];
		/** Counts up each time the waves are sent out, so the city rows can follow them. */
		waveRun: number;
		onreplay: () => void;
	}
	let { quake, story, slabs, citiesAround, waveRun, onreplay }: Props = $props();

	const cities = $derived(
		(citiesAround?.(quake, 450, 5) ?? []).map((near) => ({
			...near,
			mmi: estimateIntensity(quake.mag, near.km, quake.depth),
			...arrivalSeconds(near.km, quake.depth)
		}))
	);
	const felt = $derived(cities.some((c) => c.mmi >= 2));
	const plane = $derived(story?.usgs?.plane ?? null);
	const fault = $derived(plane ? FAULT_TEXT[faultKind(plane.rake)] : null);
	const slab = $derived(slabOfQuake(slabs, quake));

	const seconds = (s: number) =>
		s < 90 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
</script>

{#if story && story.articles.length > 0}
	<section aria-labelledby="story-news">
		<h3 id="story-news">In the news</h3>
		<NewsList articles={story.articles} limit={3} />
	</section>
{/if}

{#if cities.length > 0}
	<section aria-labelledby="story-shaking">
		<div class="head">
			<h3 id="story-shaking">Shaking in nearby cities</h3>
			<button type="button" onclick={onreplay}>Replay waves</button>
		</div>
		{#if felt}
			{#key waveRun}
				<table>
					<thead class="visually-hidden">
						<tr><th>City</th><th>Estimated shaking</th><th>Strong waves arrive after</th></tr>
					</thead>
					<tbody>
						{#each cities as c (c.place.name + c.place.province)}
							<tr class:arrives={waveRun > 0} style:--arrival="{(c.s / WAVE_SPEEDUP).toFixed(2)}s">
								<th scope="row">{c.place.name}<span class="km">{Math.round(c.km)} km</span></th>
								<td><strong>{roman(c.mmi)}</strong> {feelsLike(c.mmi)}</td>
								<td class="after">{seconds(c.s)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{/key}
			<p class="note">
				Rough estimates from size, depth and distance; soft ground shakes harder. Times are how long
				the strong S waves took to arrive.
				{story?.measured
					? 'Lines on the map are the USGS ShakeMap.'
					: 'Dashed lines on the map use the same estimate.'}
			</p>
		{:else}
			<p class="note">
				Probably too weak to feel in {cities[0].place.name}, {Math.round(cities[0].km)} km away.
			</p>
		{/if}
	</section>
{/if}

{#if fault || slab}
	<section aria-labelledby="story-fault">
		<h3 id="story-fault">What broke</h3>
		<div class="fault">
			{#if plane && fault}
				<Beachball {plane} />
			{/if}
			<p>
				{#if fault}<strong>{fault.name}.</strong> {fault.what}{/if}
				{#if slab}
					It broke in the <strong>{slab.name}</strong> ({slab.note}).
				{/if}
			</p>
		</div>
	</section>
{/if}

<style>
	section {
		display: grid;
		gap: 0.5rem;
		padding-block-start: 0.7rem;
		border-block-start: 1px solid var(--line);
	}
	h3 {
		margin: 0;
		font-size: 0.85rem;
		font-weight: 620;
	}
	.head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
	}
	button {
		min-block-size: var(--target-size);
		padding: 0.1rem 0.6rem;
		border: 1px solid var(--line);
		border-radius: 999px;
		background: transparent;
		color: var(--ink-secondary);
		font: inherit;
		font-size: 0.78rem;
		cursor: pointer;
	}
	@media (hover: hover) {
		button:hover {
			color: var(--ink);
			border-color: var(--ink-muted);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		button {
			display: none;
		}
	}
	table {
		inline-size: 100%;
		border-collapse: collapse;
		font-size: 0.84rem;
	}
	th,
	td {
		padding: 0.22rem 0;
		text-align: start;
		font-weight: 400;
		vertical-align: baseline;
	}
	td {
		color: var(--ink-secondary);
	}
	td strong {
		display: inline-block;
		min-inline-size: 1.5rem;
		color: var(--ink);
		font-weight: 600;
	}
	.km {
		margin-inline-start: 0.4rem;
		font-size: 0.75rem;
		color: var(--ink-muted);
	}
	.after {
		text-align: end;
		white-space: nowrap;
	}
	/* Each row lights up as the S wave reaches that city on the map. */
	@media (prefers-reduced-motion: no-preference) {
		.arrives {
			animation: arrive 1.6s ease-out var(--arrival);
		}
		@keyframes arrive {
			12% {
				background: rgb(228 225 216 / 0.32);
			}
		}
	}
	.note {
		margin: 0;
		font-size: 0.75rem;
		line-height: 1.4;
		color: var(--ink-muted);
		text-wrap: pretty;
	}
	.fault {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 0.8rem;
		align-items: center;
	}
	.fault p {
		grid-column: -2 / -1;
		margin: 0;
		font-size: 0.84rem;
		line-height: 1.45;
		color: var(--ink-secondary);
		text-wrap: pretty;
	}
	.fault strong {
		color: var(--ink);
		font-weight: 600;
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
