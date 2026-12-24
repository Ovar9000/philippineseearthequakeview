<!--
	Tells people looking at the map that a new earthquake has just arrived. It stays until
	closed and never takes the keyboard focus. The same quake is always on the map and at the
	top of the News tab, so nothing is lost by closing it.
-->
<script lang="ts">
	import { magClass } from '#lib/quakes/region.js';
	import { formatRelative } from '#lib/quakes/format.js';
	import type { Quake } from '#lib/quakes/types.js';

	interface Props {
		quake: Quake | null;
		place: string;
		now: number;
		onview: () => void;
		onclose: () => void;
	}
	let { quake, place, now, onview, onclose }: Props = $props();

	let toast = $state<HTMLDivElement | null>(null);
	let spoken = $state('');
	let cameFrom: Element | null = null;

	type Announcer = Document & {
		ariaNotify?: (text: string, options?: { priority: 'high' | 'normal' }) => void;
	};

	$effect(() => {
		if (!quake || !toast) return;
		cameFrom = document.activeElement;
		if (!toast.matches(':popover-open')) toast.showPopover?.();
		// Only what the toast says, not the names of its buttons.
		const text = `New earthquake. Magnitude ${quake.mag.toFixed(1)}, ${place}. Actions available.`;
		const doc = document as Announcer;
		if (doc.ariaNotify) doc.ariaNotify(text);
		else spoken = text;
	});

	function close() {
		// Someone who closed it by keyboard goes back to where they were.
		const hadFocus = toast?.contains(document.activeElement);
		onclose();
		if (hadFocus && cameFrom instanceof HTMLElement) cameFrom.focus({ preventScroll: true });
	}
</script>

<div role="region" aria-label="New earthquakes">
	{#if quake}
		<div bind:this={toast} popover="manual" class="toast">
			<span class="dot" style:background={magClass(quake.mag).hex} aria-hidden="true"></span>
			<p>
				<strong>New: M{quake.mag.toFixed(1)}</strong>
				{place}
				<span class="when">{formatRelative(quake.time, now)}</span>
			</p>
			<button type="button" class="view" onclick={onview}>View</button>
			<button type="button" class="close" aria-label="Close alert" onclick={close}>
				<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
			</button>
		</div>
	{/if}
</div>
<p class="visually-hidden" aria-live="assertive">{spoken}</p>

<style>
	.toast {
		position: fixed;
		inset: max(0.75rem, env(safe-area-inset-top, 0px)) auto auto 50%;
		translate: -50% 0;
		margin: 0;
		inline-size: max-content;
		max-inline-size: min(30rem, calc(100vw - 1rem));
		max-block-size: calc(100dvh - 1.5rem);
		overflow: auto;
		padding: 0.55rem 0.6rem 0.55rem 0.95rem;
		border: 1px solid rgb(228 225 216 / 0.45);
		border-radius: var(--radius);
		background: rgb(28 29 33 / 0.97);
		color: var(--ink);
		box-shadow: 0 18px 50px rgb(0 0 0 / 0.55);
		opacity: 1;
		transition:
			opacity 220ms ease-out,
			transform 260ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.toast:popover-open {
		display: flex;
		align-items: center;
		gap: 0.65rem;
	}
	/* A plain in-page card where popovers aren't supported. */
	@supports not selector(:popover-open) {
		.toast {
			display: flex;
			align-items: center;
			gap: 0.65rem;
			z-index: 9;
		}
	}
	@starting-style {
		.toast:popover-open {
			opacity: 0;
			transform: translateY(-12px);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.toast {
			transition: opacity 120ms ease-out;
		}
		@starting-style {
			.toast:popover-open {
				transform: none;
			}
		}
	}
	/* Phones: under the title bar, which stays usable. */
	@media (max-width: 48rem) {
		.toast {
			inset-block-start: calc(max(0.5rem, env(safe-area-inset-top, 0px)) + 7rem);
			inline-size: calc(100vw - 1rem);
		}
	}
	.dot {
		flex-shrink: 0;
		inline-size: 0.75rem;
		block-size: 0.75rem;
		border-radius: 50%;
	}
	p {
		margin: 0;
		margin-inline-end: auto;
		font-size: 0.88rem;
		line-height: 1.35;
	}
	.when {
		color: var(--ink-muted);
		font-size: 0.8rem;
		white-space: nowrap;
	}
	button {
		flex-shrink: 0;
		min-block-size: var(--target-size);
		min-inline-size: var(--target-size);
		border: 1px solid var(--line);
		border-radius: 8px;
		background: transparent;
		color: var(--ink);
		font: inherit;
		font-size: 0.84rem;
		cursor: pointer;
	}
	.view {
		padding-inline: 0.8rem;
		background: var(--accent-soft);
	}
	.close {
		display: grid;
		place-items: center;
		padding: 0;
		color: var(--ink-secondary);
	}
	.close svg {
		inline-size: 1rem;
		block-size: 1rem;
		stroke: currentColor;
		stroke-width: 1.6;
		stroke-linecap: round;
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
