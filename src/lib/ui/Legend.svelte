<script lang="ts">
	import { DEPTH_BANDS, densityScale, depthBand, magRadius } from '#lib/quakes/region.js';
	import type { Quake } from '#lib/quakes/types.js';

	let { quakes }: { quakes: Quake[] } = $props();

	const counts = $derived.by(() => {
		const c: Record<string, number> = { shallow: 0, intermediate: 0, deep: 0 };
		for (const q of quakes) c[depthBand(q.depth).key]++;
		return c;
	});

	const SIZES = [3, 5, 7];
</script>

<section class="legend" aria-labelledby="legend-title">
	<h2 id="legend-title">Depth</h2>
	<ul class="bands">
		{#each DEPTH_BANDS as band (band.key)}
			<li>
				<span class="swatch" style:background={band.hex} aria-hidden="true"></span>
				<span class="name">{band.label}</span>
				<span class="range">{band.range}</span>
				<span class="count">{counts[band.key].toLocaleString()}</span>
			</li>
		{/each}
	</ul>

	<h2>Magnitude</h2>
	<ul class="sizes">
		{#each SIZES as m (m)}
			<li>
				<span class="dot-box" aria-hidden="true">
					<span class="dot" style:--d="{magRadius(m) * densityScale(quakes.length) * 2}px"></span>
				</span>
				M{m}
			</li>
		{/each}
	</ul>
</section>

<style>
	.legend {
		display: grid;
		gap: 0.4rem;
	}
	h2 {
		margin: 0.25rem 0 0;
		font-size: 0.7rem;
		font-weight: 600;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--ink-muted);
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.bands li {
		display: grid;
		grid-template-columns: 0.8rem 1fr auto auto;
		align-items: center;
		gap: 0.5rem;
		padding-block: 0.1rem;
	}
	.swatch {
		inline-size: 0.8rem;
		block-size: 0.8rem;
		border-radius: 50%;
		box-shadow: 0 0 0 1px rgb(255 255 255 / 0.15);
	}
	.range {
		color: var(--ink-muted);
		font-size: 0.8rem;
	}
	.count {
		min-inline-size: 2.5ch;
		text-align: end;
		font-variant-numeric: tabular-nums;
	}
	.sizes {
		display: flex;
		gap: 1.1rem;
		align-items: center;
		min-block-size: 3.8rem;
	}
	.sizes li {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		font-size: 0.85rem;
	}
	.dot-box {
		display: grid;
		place-items: center;
		min-inline-size: 1rem;
	}
	.dot {
		inline-size: var(--d);
		block-size: var(--d);
		border-radius: 50%;
		border: 1.5px solid var(--ink-secondary);
	}
</style>
