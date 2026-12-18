<script lang="ts">
	import type { LayoutProps } from './$types';
	import archivoLatinUrl from '@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2?url';
	import '../app.css';

	let { children }: LayoutProps = $props();
</script>

<svelte:head>
	<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
	<link rel="preconnect" href="https://tiles.openfreemap.org" crossorigin="anonymous" />
	<link rel="preload" href={archivoLatinUrl} as="font" type="font/woff2" crossorigin="anonymous" />
	<link rel="preload" href="/geology/faults.json" as="fetch" crossorigin="anonymous" />
	<link
		rel="preload"
		href="https://tiles.openfreemap.org/planet"
		as="fetch"
		crossorigin="anonymous"
	/>
</svelte:head>

{@render children()}
