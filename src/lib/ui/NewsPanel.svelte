<!--
	The first thing the side panel shows: what has been shaking lately, written from the
	data, and what local and national newsrooms are reporting about it.
-->
<script lang="ts">
	import NewsList from './NewsList.svelte';
	import QuakeRow from './QuakeRow.svelte';
	import { compareWeek } from '#lib/news/activity.js';
	import { fromArchive, loadArchive } from '#lib/news/archive.js';
	import type { ArchivedQuake, Article, NewsFeed } from '#lib/news/types.js';
	import { formatRelative } from '#lib/quakes/format.js';
	import type { Quake } from '#lib/quakes/types.js';

	interface Props {
		feed: NewsFeed | null;
		failed: boolean;
		latest: Quake | undefined;
		now: number;
		placeName: (q: { lat: number; lon: number; region?: string }) => string;
		onpick: (q: Quake) => void;
	}
	let { feed, failed, latest, now, placeName, onpick }: Props = $props();

	const DATE = new Intl.DateTimeFormat('en-PH', {
		year: 'numeric',
		month: 'short',
		day: 'numeric',
		timeZone: 'Asia/Manila'
	});
	const when = (ms: number) =>
		now - ms < 7 * 86_400_000 ? formatRelative(ms, now) : DATE.format(ms);

	const activity = $derived(feed?.activity ?? null);
	const comparison = $derived.by(() => {
		if (!activity) return '';
		const { week, usualWeek } = activity;
		const quakes = `${week.toLocaleString()} ${week === 1 ? 'earthquake' : 'earthquakes'} in the last 7 days`;
		if (usualWeek === 0) return `${quakes}.`;
		const than = { more: 'more than', fewer: 'fewer than', usual: 'close to' }[
			compareWeek(activity)
		];
		return `${quakes}, ${than} the usual ${usualWeek.toLocaleString()} or so.`;
	});

	/** The quakes worth pointing at, each once, under the first label that fits. */
	const highlights = $derived.by(() => {
		const rows: { label: string; quake: Quake }[] = [];
		const add = (label: string, quake: Quake | null | undefined) => {
			if (quake && !rows.some((r) => r.quake.id === quake.id)) rows.push({ label, quake });
		};
		add('Latest', latest);
		add('Strongest this week', activity?.strongestWeek);
		if (activity?.mostFelt && activity.mostFelt.felt >= 5)
			add(
				`Felt by ${activity.mostFelt.felt.toLocaleString()} people who reported it`,
				activity.mostFelt.quake
			);
		return rows;
	});

	/** Headlines gathered under the quake they report, the most recently covered first. */
	const groups = $derived.by(() => {
		if (!feed) return [];
		const byQuake = new Map<string, Article[]>();
		for (const a of feed.articles)
			if (a.quakeId) byQuake.set(a.quakeId, [...(byQuake.get(a.quakeId) ?? []), a]);
		return [...byQuake].flatMap(([id, articles]) => {
			const quake = feed!.quakes.find((q) => q.id === id);
			return quake ? [{ quake, articles }] : [];
		});
	});
	const general = $derived(feed?.articles.filter((a) => !a.quakeId) ?? []);

	// Past quakes, loaded only when someone opens the list.
	let past = $state.raw<ArchivedQuake[] | null>(null);
	let pastFailed = $state(false);
	async function openPast(e: Event) {
		if (!(e.currentTarget as HTMLDetailsElement).open || past) return;
		const file = await loadArchive();
		pastFailed = !file;
		if (file)
			past = file.events
				.filter((q) => q.mag >= 6.3)
				.sort((a, b) => b.time - a.time)
				.slice(0, 30);
	}
</script>

<div class="news">
	{#if comparison}<p class="lead">{comparison}</p>{/if}
	{#if highlights.length > 0}
		<ul class="rows">
			{#each highlights as { label, quake } (quake.id)}
				<li>
					<QuakeRow
						mag={quake.mag}
						{label}
						place={placeName(quake)}
						detail={when(quake.time)}
						onclick={() => onpick(quake)}
					/>
				</li>
			{/each}
		</ul>
	{/if}

	<section aria-labelledby="headlines">
		<h3 id="headlines">Headlines, last 30 days</h3>
		{#if failed && !feed}
			<p class="quiet">Headlines didn't load. They'll be tried again in a few minutes.</p>
		{:else if !feed}
			<p class="quiet">Loading headlines…</p>
		{:else if feed.articles.length === 0}
			<p class="quiet">No earthquake stories in the last 30 days.</p>
		{:else}
			{#each groups as { quake, articles } (quake.id)}
				<div class="group">
					<QuakeRow
						mag={quake.mag}
						place={placeName(quake)}
						detail={when(quake.time)}
						onclick={() => onpick(quake)}
					/>
					<div class="under"><NewsList {articles} limit={3} {now} /></div>
				</div>
			{/each}
			{#if general.length > 0}
				<div class="group">
					<h4>Other earthquake stories</h4>
					<NewsList articles={general} limit={3} {now} />
				</div>
			{/if}
		{/if}
	</section>

	<details ontoggle={openPast}>
		<summary>Major quakes in past news</summary>
		{#if past}
			<ul class="rows">
				{#each past as q (q.id)}
					<li>
						<QuakeRow
							mag={q.mag}
							place={placeName(q)}
							detail="{DATE.format(q.time)}, {q.articles.length} {q.articles.length === 1
								? 'headline'
								: 'headlines'}"
							onclick={() => onpick(fromArchive(q))}
						/>
					</li>
				{/each}
			</ul>
		{:else if pastFailed}
			<p class="quiet">The archive didn't load. Close and open this list to try again.</p>
		{:else}
			<p class="quiet">Loading…</p>
		{/if}
	</details>
</div>

<style>
	.news {
		display: grid;
		gap: 0.75rem;
	}
	.lead {
		margin: 0;
		font-size: 0.92rem;
		line-height: 1.4;
		text-wrap: pretty;
	}
	.rows {
		margin: 0;
		padding: 0;
		list-style: none;
		display: grid;
	}
	section {
		display: grid;
		gap: 0.6rem;
		padding-block-start: 0.75rem;
		border-block-start: 1px solid var(--line);
	}
	h3,
	summary {
		margin: 0;
		font-size: 0.85rem;
		font-weight: 620;
	}
	h4 {
		margin: 0;
		font-size: 0.84rem;
		font-weight: 600;
		color: var(--ink-secondary);
	}
	.group {
		display: grid;
		gap: 0.35rem;
	}
	.group + .group {
		padding-block-start: 0.5rem;
	}
	/* Headlines hang under their quake, on a line that ties them to it. */
	.under {
		margin-inline-start: 0.25rem;
		padding-inline-start: 0.8rem;
		border-inline-start: 1px solid var(--line);
	}
	.quiet {
		margin: 0;
		font-size: 0.84rem;
		color: var(--ink-muted);
	}
	details {
		padding-block-start: 0.45rem;
		border-block-start: 1px solid var(--line);
	}
	summary {
		display: flex;
		align-items: center;
		min-block-size: var(--target-size);
		cursor: pointer;
	}
	summary::before {
		content: '';
		inline-size: 0.4rem;
		block-size: 0.4rem;
		margin-inline: 0.1rem 0.55rem;
		border: solid var(--ink-muted);
		border-width: 0 1.5px 1.5px 0;
		rotate: -45deg;
		transition: rotate 140ms ease;
	}
	details[open] summary::before {
		rotate: 45deg;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	@media (prefers-reduced-motion: reduce) {
		summary::before {
			transition: none;
		}
	}
</style>
