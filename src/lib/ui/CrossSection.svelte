<!--
	CrossSection: the side view of a slice through the Earth.
	x = distance along the section line from A (km), y = depth (km, increasing downward).
	Plain SVG: a few hundred to a few thousand circles is well within what SVG handles.
-->
<script lang="ts">
	import { BIG_MAG, DEPTH_BANDS, magClass, magRadius } from '#lib/quakes/region.js';
	import { formatPht } from '#lib/quakes/format.js';
	import { sectionLengthKm, type Section, type SectionPoint } from '#lib/quakes/section.js';

	interface Props {
		section: Section;
		points: SectionPoint[];
		selectedId: string | null;
		hoveredId: string | null;
		/** Offer a longer time window (e.g. "Show all years"); null when already at the longest. */
		widenLabel: string | null;
		onhover: (id: string | null) => void;
		onselect: (id: string) => void;
		onwiden: () => void;
		onclose: () => void;
	}

	let {
		section,
		points,
		selectedId,
		hoveredId,
		widenLabel,
		onhover,
		onselect,
		onwiden,
		onclose
	}: Props = $props();

	const M = { top: 22, right: 18, bottom: 30, left: 48 };
	const HEIGHT = 230;

	let width = $state(600);
	let showTable = $state(false);
	let pointer = $state<{ x: number; y: number } | null>(null);

	const length = $derived(sectionLengthKm(section));
	const maxDepth = $derived.by(() => {
		const deepest = points.reduce((m, p) => Math.max(m, p.quake.depth), 0);
		return Math.max(100, Math.ceil(deepest / 100) * 100);
	});
	const plotW = $derived(Math.max(100, width - M.left - M.right));
	const plotH = HEIGHT - M.top - M.bottom;

	/** A little smaller in very dense slices (e.g. all years), so clusters keep their shape. */
	const dotScale = $derived(points.length > 3000 ? 0.85 : 1);
	const dotRadius = (mag: number) => Math.max(2, magRadius(mag) * dotScale);

	const x = (km: number) => M.left + (km / length) * plotW;
	const y = (km: number) => M.top + (km / maxDepth) * plotH;

	/** How much taller 1 km of depth is drawn than 1 km of distance. */
	const verticalScale = $derived(plotH / maxDepth / (plotW / length));

	const depthTicks = $derived.by(() => {
		const step = maxDepth <= 200 ? 50 : 100;
		return Array.from({ length: maxDepth / step + 1 }, (_, i) => i * step);
	});
	const distanceTicks = $derived.by(() => {
		const step = length > 600 ? 200 : length > 250 ? 100 : 50;
		return Array.from({ length: Math.floor(length / step) + 1 }, (_, i) => i * step);
	});

	// Small quakes first, big ones on top, as on the map: the strongest are never buried.
	// (Small ones stay clickable anyway: hits go to the nearest dot, not the topmost.)
	const drawOrder = $derived([...points].sort((a, b) => a.quake.mag - b.quake.mag));
	/** Depth classes that reach into the chart, with where each starts (km). */
	const bands = $derived(
		DEPTH_BANDS.map((b, i) => ({ ...b, top: i === 0 ? 0 : DEPTH_BANDS[i - 1].max })).filter(
			(b) => b.top < maxDepth
		)
	);
	const hovered = $derived(points.find((p) => p.quake.id === hoveredId));

	let dotsCanvas: HTMLCanvasElement | undefined = $state();
	let ringCanvas: HTMLCanvasElement | undefined = $state();

	/** Size a canvas for the screen's pixel density and return a cleared 2D context. */
	function prepare(c: HTMLCanvasElement, w: number) {
		const dpr = devicePixelRatio || 1;
		c.width = Math.round(w * dpr);
		c.height = Math.round(HEIGHT * dpr);
		const ctx = c.getContext('2d');
		ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx?.clearRect(0, 0, w, HEIGHT);
		return ctx;
	}

	// Dots: redrawn only when the data or the chart size changes.
	// Batched by magnitude class (small → big) so thousands of dots take 5 draw calls
	// instead of N individual beginPath/fill/stroke cycles, with identical visual output.
	$effect(() => {
		const order = drawOrder;
		const w = width;
		void maxDepth; // re-run when the depth scale changes
		const ctx = dotsCanvas && prepare(dotsCanvas, w);
		if (!ctx || order.length === 0) return;

		const xScale = plotW / length;
		const yScale = plotH / maxDepth;
		const scale = dotScale;
		const TAU = Math.PI * 2;

		ctx.lineWidth = 1;
		ctx.strokeStyle = '#0e0f12'; // surface ring, so overlapping dots stay separable

		// Group contiguous runs of identical magnitude class (order is already sorted by mag).
		let i = 0;
		while (i < order.length) {
			const cls = magClass(order[i].quake.mag);
			let end = i + 1;
			while (end < order.length && magClass(order[end].quake.mag) === cls) end++;

			ctx.beginPath();
			for (let j = i; j < end; j++) {
				const p = order[j];
				const cx = M.left + p.along * xScale;
				const cy = M.top + p.quake.depth * yScale;
				const r = Math.max(2, magRadius(p.quake.mag) * scale);
				ctx.moveTo(cx + r, cy);
				ctx.arc(cx, cy, r, 0, TAU);
			}
			ctx.globalAlpha = 0.95;
			ctx.fillStyle = cls.hex;
			ctx.fill();
			ctx.globalAlpha = 1;
			ctx.stroke();

			i = end;
		}

		// Light ring for the strongest quakes (M6+), batched in one path.
		let hasBig = false;
		ctx.beginPath();
		for (let j = order.length - 1; j >= 0 && order[j].quake.mag >= BIG_MAG; j--) {
			const p = order[j];
			const cx = M.left + p.along * xScale;
			const cy = M.top + p.quake.depth * yScale;
			const r = Math.max(2, magRadius(p.quake.mag) * scale) + 1.5;
			ctx.moveTo(cx + r, cy);
			ctx.arc(cx, cy, r, 0, TAU);
			hasBig = true;
		}
		if (hasBig) {
			ctx.strokeStyle = 'rgb(236 235 230 / 0.7)';
			ctx.stroke();
		}
	});

	// Rings for the selected / hovered quake live on their own canvas, so hovering
	// redraws two circles instead of thousands.
	$effect(() => {
		const ids = [selectedId, hoveredId];
		const w = width;
		void maxDepth;
		const ctx = ringCanvas && prepare(ringCanvas, w);
		if (!ctx) return;
		ctx.lineWidth = 2;
		ctx.strokeStyle = '#fff';
		for (const p of points) {
			if (!ids.includes(p.quake.id)) continue;
			ctx.beginPath();
			ctx.arc(x(p.along), y(p.quake.depth), dotRadius(p.quake.mag) + 1, 0, Math.PI * 2);
			ctx.stroke();
		}
	});

	/** Find the nearest quake to the pointer, within a generous hit radius. */
	function nearest(px: number, py: number): SectionPoint | undefined {
		let best: SectionPoint | undefined;
		let bestD = Infinity;
		for (const p of points) {
			const d = Math.hypot(x(p.along) - px, y(p.quake.depth) - py);
			const hit = Math.max(10, dotRadius(p.quake.mag) + 4);
			if (d < hit && d < bestD) {
				best = p;
				bestD = d;
			}
		}
		return best;
	}

	function localPoint(e: PointerEvent) {
		const box = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
		return { x: e.clientX - box.left, y: e.clientY - box.top };
	}

	function onmove(e: PointerEvent) {
		const p = localPoint(e);
		pointer = p;
		onhover(nearest(p.x, p.y)?.quake.id ?? null);
	}

	function onleave() {
		pointer = null;
		onhover(null);
	}

	function onclick(e: MouseEvent) {
		const p = localPoint(e as PointerEvent);
		const hit = nearest(p.x, p.y);
		if (hit) onselect(hit.quake.id);
	}
</script>

<section class="xsec" aria-labelledby="xsec-title">
	<header>
		<div>
			<h2 id="xsec-title">Cross-section: {section.name}</h2>
			<p class="desc">{section.description}</p>
		</div>
		<div class="actions">
			<button
				type="button"
				class="chip"
				aria-pressed={showTable}
				onclick={() => (showTable = !showTable)}
			>
				Table
			</button>
			<button type="button" class="icon" aria-label="Close cross-section" onclick={onclose}>
				<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
			</button>
		</div>
	</header>

	<p class="meta">
		<strong>{points.length.toLocaleString()}</strong>
		{points.length === 1 ? 'quake' : 'quakes'} within {section.halfWidthKm} km of the line · line
		{Math.round(length).toLocaleString()} km long · depth drawn {verticalScale >= 1
			? `${verticalScale.toFixed(1)}× taller`
			: `${(1 / verticalScale).toFixed(1)}× shorter`} than distance
		{#if widenLabel}
			· <button type="button" class="link" onclick={onwiden}>{widenLabel}</button>
		{/if}
	</p>

	{#if showTable}
		<!-- A scrollable region must be focusable so keyboard users can scroll it (WCAG 2.1.1). -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="table-wrap" role="region" aria-label="Quakes in this cross-section" tabindex="0">
			<table>
				<thead>
					<tr>
						<th scope="col">From A</th>
						<th scope="col">Depth</th>
						<th scope="col">Mag.</th>
						<th scope="col">Time (PHT)</th>
					</tr>
				</thead>
				<tbody>
					{#each points as p (p.quake.id)}
						<tr class:selected={p.quake.id === selectedId}>
							<td>{Math.round(p.along)} km</td>
							<td>{Math.round(p.quake.depth)} km</td>
							<td>
								<button type="button" class="link" onclick={() => onselect(p.quake.id)}>
									M{p.quake.mag.toFixed(1)}
								</button>
							</td>
							<td>{formatPht(p.quake.time)}</td>
						</tr>
					{:else}
						<tr><td colspan="4">No quakes in this slice for the selected time window.</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
	{:else}
		<div class="chart" bind:clientWidth={width}>
			<!-- Dots are drawn on a canvas: thousands of SVG elements would make every
			     hover re-render slow. The SVG on top keeps the axes, labels and pointer events. -->
			<canvas
				bind:this={dotsCanvas}
				style:width="{width}px"
				style:height="{HEIGHT}px"
				aria-hidden="true"
			></canvas>
			<canvas
				bind:this={ringCanvas}
				style:width="{width}px"
				style:height="{HEIGHT}px"
				aria-hidden="true"
			></canvas>
			<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
			<svg
				{width}
				height={HEIGHT}
				role="img"
				aria-label="Side view of {points.length} earthquakes along the {section.name} section, from A on the left to B on the right, depth increasing downward to {maxDepth} km. Use the Table button for the values."
				onpointermove={onmove}
				onpointerleave={onleave}
				{onclick}
				class:pointing={!!hovered}
			>
				<!-- Depth grid and labels -->
				{#each depthTicks as d (d)}
					<line class="grid" x1={M.left} x2={M.left + plotW} y1={y(d)} y2={y(d)} />
					<text class="tick" x={M.left - 8} y={y(d)} text-anchor="end" dominant-baseline="middle">
						{d === 0 ? 'Surface' : `${d} km`}
					</text>
				{/each}

				<!-- Depth-class boundaries, matching the depth filter -->
				{#each bands as b (b.key)}
					{#if b.top > 0}
						<line class="band" x1={M.left} x2={M.left + plotW} y1={y(b.top)} y2={y(b.top)} />
					{/if}
					<text class="bandlabel" x={M.left + plotW - 4} y={y(b.top) + 13} text-anchor="end">
						{b.label}
					</text>
				{/each}

				<!-- Distance labels -->
				{#each distanceTicks as km (km)}
					<text class="tick" x={x(km)} y={HEIGHT - 10} text-anchor="middle">{km} km</text>
				{/each}

				<!-- A and B ends -->
				<line class="end" x1={x(0)} x2={x(0)} y1={M.top - 4} y2={M.top + plotH} />
				<line class="end" x1={x(length)} x2={x(length)} y1={M.top - 4} y2={M.top + plotH} />
				<text class="endlabel" x={x(0)} y={M.top - 8} text-anchor="middle">A</text>
				<text class="endlabel" x={x(length)} y={M.top - 8} text-anchor="middle">B</text>
			</svg>

			{#if hovered && pointer}
				<div
					class="tip"
					style:left="{Math.min(pointer.x + 14, width - 190)}px"
					style:top="{Math.max(pointer.y - 52, 0)}px"
				>
					<strong>M{hovered.quake.mag.toFixed(1)}</strong>, {Math.round(hovered.quake.depth)} km deep<br
					/>
					{Math.round(hovered.along)} km from A
				</div>
			{/if}
		</div>
	{/if}
</section>

<style>
	.xsec {
		display: grid;
		gap: 0.45rem;
	}
	header {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		align-items: start;
	}
	h2 {
		margin: 0;
		font-size: 1rem;
		font-weight: 650;
	}
	.desc {
		margin: 0.15rem 0 0;
		font-size: 0.85rem;
		color: var(--ink-secondary);
		max-inline-size: 70ch;
		text-wrap: pretty;
	}
	.meta {
		margin: 0;
		font-size: 0.8rem;
		color: var(--ink-muted);
		font-variant-numeric: tabular-nums;
	}
	.meta strong {
		color: var(--ink);
	}
	.actions {
		display: flex;
		gap: 0.4rem;
		flex-shrink: 0;
	}
	.chip,
	.icon {
		min-block-size: var(--target-size);
		min-inline-size: var(--target-size);
		border: 1px solid var(--line);
		border-radius: 8px;
		background: transparent;
		color: var(--ink-secondary);
		font: inherit;
		font-size: 0.82rem;
		cursor: pointer;
	}
	.chip {
		padding-inline: 0.7rem;
	}
	.chip[aria-pressed='true'] {
		background: var(--raised);
		color: var(--ink);
		border-color: var(--ink-muted);
	}
	.icon {
		display: grid;
		place-items: center;
		padding: 0;
	}
	.icon svg {
		inline-size: 1rem;
		block-size: 1rem;
		stroke: currentColor;
		stroke-width: 1.6;
		stroke-linecap: round;
	}
	@media (hover: hover) {
		.chip:hover,
		.icon:hover {
			color: var(--ink);
			border-color: var(--ink-muted);
		}
	}
	.link {
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent);
		font: inherit;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}

	.chart {
		position: relative;
		min-inline-size: 0;
	}
	canvas {
		position: absolute;
		inset: 0 auto auto 0;
		pointer-events: none;
	}
	svg {
		position: relative;
		display: block;
		touch-action: pan-y;
	}
	svg.pointing {
		cursor: pointer;
	}
	.grid {
		stroke: rgb(255 255 255 / 0.08);
		stroke-width: 1;
	}
	.tick {
		fill: var(--ink-muted);
		font-size: 11px;
		font-variant-numeric: tabular-nums;
	}
	.band {
		stroke: rgb(255 255 255 / 0.3);
		stroke-dasharray: 6 4;
	}
	.bandlabel {
		fill: var(--ink-muted);
		font-size: 10.5px;
	}
	.end {
		stroke: rgb(228 225 216 / 0.5);
		stroke-dasharray: 2 3;
	}
	.endlabel {
		fill: var(--ink);
		font-size: 12px;
		font-weight: 700;
	}
	.tip {
		position: absolute;
		pointer-events: none;
		padding: 0.35rem 0.55rem;
		border-radius: 6px;
		border: 1px solid var(--line);
		background: rgb(14 15 18 / 0.95);
		font-size: 0.8rem;
		line-height: 1.35;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}

	.table-wrap {
		max-block-size: 210px;
		overflow: auto;
	}
	table {
		inline-size: 100%;
		border-collapse: collapse;
		font-size: 0.82rem;
		font-variant-numeric: tabular-nums;
	}
	th,
	td {
		text-align: start;
		padding: 0.3rem 0.6rem 0.3rem 0;
		border-block-end: 1px solid var(--line);
	}
	th {
		position: sticky;
		inset-block-start: 0;
		background: var(--abyss);
		color: var(--ink-muted);
		font-weight: 500;
	}
	tr.selected td {
		background: var(--well);
	}
</style>
