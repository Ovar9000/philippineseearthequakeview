<!-- Copies a link to one quake; on phones, opens the system share sheet instead. -->
<script lang="ts">
	let { url, title }: { url: string; title: string } = $props();
	let result = $state<'idle' | 'copied' | 'failed'>('idle');

	async function share() {
		const full = new URL(url, location.href).href;
		if (matchMedia('(pointer: coarse)').matches && navigator.share) {
			// Rejects when the person closes the sheet, which is not an error.
			await navigator.share({ title, url: full }).catch(() => {});
			return;
		}
		try {
			await navigator.clipboard.writeText(full);
			result = 'copied';
		} catch {
			result = 'failed';
		}
		setTimeout(() => (result = 'idle'), 2500);
	}
</script>

<button type="button" onclick={share}>
	<span aria-live="polite">
		{result === 'copied' ? 'Link copied' : result === 'failed' ? "Couldn't copy the link" : 'Share'}
	</span>
</button>

<style>
	button {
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
	@media (pointer: coarse) {
		button {
			min-block-size: var(--target-size);
		}
	}
</style>
