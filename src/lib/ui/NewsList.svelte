<!-- Headlines linking to the outlets' own pages. We show the headline only, never the story. -->
<script lang="ts">
	import { outletById } from '#lib/news/outlets.js';
	import { formatRelative } from '#lib/quakes/format.js';
	import type { Article } from '#lib/news/types.js';

	let {
		articles,
		limit = 4,
		now = Date.now()
	}: { articles: Article[]; limit?: number; now?: number } = $props();

	let showAll = $state(false);
	// One more than the limit isn't worth a button.
	const shown = $derived(
		showAll || articles.length <= limit + 1 ? articles : articles.slice(0, limit)
	);

	const DATE = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' });
	const when = (ms: number) =>
		now - ms < 14 * 86_400_000 ? formatRelative(ms, now) : DATE.format(ms);

	function source(id: string) {
		const outlet = outletById(id);
		if (!outlet) return id;
		return outlet.scope === 'local' && outlet.area ? `${outlet.name}, ${outlet.area}` : outlet.name;
	}
</script>

<ul>
	{#each shown as a (a.url)}
		<li>
			<a href={a.url} target="_blank" rel="noopener noreferrer">{a.title}</a>
			<span class="meta">
				<span>{source(a.outlet)}</span>
				<time datetime={new Date(a.published).toISOString()}>{when(a.published)}</time>
			</span>
		</li>
	{/each}
</ul>
{#if shown.length < articles.length}
	<button type="button" onclick={() => (showAll = true)}>
		Show all {articles.length} headlines
	</button>
{/if}

<style>
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
		display: grid;
		gap: 0.6rem;
	}
	li {
		display: grid;
		gap: 0.1rem;
	}
	a {
		color: var(--ink);
		font-size: 0.87rem;
		line-height: 1.35;
		text-decoration-color: transparent;
		text-underline-offset: 2px;
		text-wrap: pretty;
	}
	@media (hover: hover) {
		a:hover {
			text-decoration-color: var(--accent);
		}
	}
	.meta {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 0 0.75rem;
		font-size: 0.75rem;
		color: var(--ink-muted);
	}
	button {
		justify-self: start;
		min-block-size: var(--target-size);
		padding: 0;
		border: 0;
		background: none;
		color: var(--ink-secondary);
		font: inherit;
		font-size: 0.8rem;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}
</style>
