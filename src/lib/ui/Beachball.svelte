<!-- The seismologist's symbol for how a fault moved; see src/lib/quakes/fault.ts. -->
<script lang="ts">
	import { firstPush, type Plane } from '#lib/quakes/fault.js';

	let { plane, size = 56 }: { plane: Plane; size?: number } = $props();
	let canvas: HTMLCanvasElement;

	$effect(() => {
		const px = Math.round(size * Math.min(devicePixelRatio || 1, 2));
		canvas.width = px;
		canvas.height = px;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		const img = ctx.createImageData(px, px);
		for (let j = 0; j < px; j++)
			for (let i = 0; i < px; i++) {
				const push = firstPush(plane, ((i + 0.5) / px) * 2 - 1, 1 - ((j + 0.5) / px) * 2);
				if (push === null) continue;
				// Blend over the boundary so the curve has smooth edges.
				const t = Math.min(1, Math.max(0, push * px * 0.25 + 0.5));
				const k = (j * px + i) * 4;
				img.data[k] = 42 + t * 186;
				img.data[k + 1] = 44 + t * 181;
				img.data[k + 2] = 50 + t * 166;
				img.data[k + 3] = 255;
			}
		ctx.putImageData(img, 0, 0);
	});
</script>

<canvas
	bind:this={canvas}
	style:inline-size="{size}px"
	style:block-size="{size}px"
	aria-hidden="true"
></canvas>

<style>
	canvas {
		display: block;
		border-radius: 50%;
		box-shadow: 0 0 0 1.5px var(--accent);
	}
</style>
