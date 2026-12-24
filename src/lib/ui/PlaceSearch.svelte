<!--
	Find a town, province or island group. Matching runs in the browser on our own list of
	places, so nothing typed here is sent anywhere.
-->
<script lang="ts">
	import type { Place } from '#lib/places/places.js';

	interface Props {
		/** Undefined until the place list has loaded. */
		search?: (query: string) => Place[];
		onfocus: () => void;
		onpick: (place: Place) => void;
	}
	let { search, onfocus, onpick }: Props = $props();

	let query = $state('');
	let active = $state(0);
	let open = $state(false);
	let locating = $state(false);
	let message = $state('');
	let input: HTMLInputElement;

	const results = $derived(open && search ? search(query) : []);
	const nothing = $derived(open && !!search && query.trim().length > 2 && results.length === 0);

	const describe = (p: Place) =>
		p.kind === 'region' || p.kind === 'province' ? p.kind : p.province || p.kind;

	function choose(place: Place) {
		query = place.name;
		open = false;
		input.blur();
		onpick(place);
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && open) {
			open = false;
			e.stopPropagation();
		} else if (results.length === 0) return;
		else if (e.key === 'ArrowDown') active = (active + 1) % results.length;
		else if (e.key === 'ArrowUp') active = (active - 1 + results.length) % results.length;
		else if (e.key === 'Enter') choose(results[active]);
		else return;
		e.preventDefault();
	}

	/** The exact position stays on this device; only a rounded one is used to look up history. */
	function locate() {
		locating = true;
		message = '';
		navigator.geolocation.getCurrentPosition(
			({ coords }) => {
				locating = false;
				query = '';
				onpick({
					name: 'Near you',
					kind: 'region',
					lat: coords.latitude,
					lon: coords.longitude,
					pop: 0,
					province: '',
					radius: 0
				});
			},
			(err) => {
				locating = false;
				message =
					err.code === err.PERMISSION_DENIED
						? 'Location is blocked. Allow it in your browser, or type a town.'
						: "Couldn't find your location. Type a town instead.";
			},
			{ maximumAge: 10 * 60_000, timeout: 10_000 }
		);
	}
</script>

<div class="search">
	<div class="field">
		<input
			bind:this={input}
			bind:value={query}
			type="search"
			role="combobox"
			placeholder="Find a town"
			aria-label="Find a town or province"
			aria-expanded={results.length > 0}
			aria-controls="place-results"
			aria-autocomplete="list"
			aria-activedescendant={results.length > 0 ? `place-${active}` : undefined}
			autocomplete="off"
			spellcheck="false"
			{onfocus}
			oninput={() => {
				open = true;
				active = 0;
				message = '';
			}}
			onblur={() => (open = false)}
			{onkeydown}
		/>
		<button type="button" onclick={locate} disabled={locating}>
			<svg viewBox="0 0 20 20" aria-hidden="true">
				<circle cx="10" cy="10" r="5.2" />
				<path d="M10 1.8v3M10 15.2v3M1.8 10h3M15.2 10h3" />
			</svg>
			<span>{locating ? 'Finding…' : 'Near me'}</span>
		</button>
	</div>
	<ul id="place-results" role="listbox" aria-label="Places" hidden={results.length === 0}>
		{#each results as place, i (place.kind + place.name + place.province)}
			<!-- svelte-ignore a11y_click_events_have_key_events (the input handles the keys) -->
			<li
				id="place-{i}"
				role="option"
				aria-selected={i === active}
				onpointerdown={(e) => e.preventDefault()}
				onclick={() => choose(place)}
			>
				<span>{place.name}</span>
				<span class="kind">{describe(place)}</span>
			</li>
		{/each}
	</ul>
	<p role="status">{message || (nothing ? 'No Philippine town or province by that name.' : '')}</p>
</div>

<style>
	.search {
		display: grid;
	}
	.field {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 0.4rem;
	}
	input,
	button {
		min-block-size: max(var(--target-size), 2.1rem);
		border: 1px solid var(--line);
		border-radius: 9px;
		background: var(--well);
		color: var(--ink);
		font: inherit;
		font-size: 0.84rem;
	}
	@media (pointer: coarse) {
		/* iOS zooms the page when a field's text is smaller than 16px. */
		input {
			font-size: 16px;
		}
	}
	input {
		min-inline-size: 0;
		padding-inline: 0.7rem;
	}
	input::placeholder {
		color: var(--ink-muted);
	}
	input:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}
	button {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		padding-inline: 0.65rem;
		background: transparent;
		color: var(--ink-secondary);
		cursor: pointer;
	}
	button svg {
		inline-size: 0.95rem;
		block-size: 0.95rem;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.5;
		stroke-linecap: round;
	}
	@media (hover: hover) {
		button:hover {
			color: var(--ink);
			border-color: var(--ink-muted);
		}
	}
	ul {
		margin: 0.35rem 0 0;
		padding: 0.2rem;
		list-style: none;
		border-radius: 9px;
		background: var(--well);
	}
	li {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.75rem;
		min-block-size: max(var(--target-size), 2rem);
		padding: 0.15rem 0.5rem;
		border-radius: 7px;
		font-size: 0.85rem;
		cursor: pointer;
	}
	li[aria-selected='true'] {
		background: var(--raised);
	}
	@media (hover: hover) {
		li:hover {
			background: var(--raised);
		}
	}
	.kind {
		font-size: 0.75rem;
		color: var(--ink-muted);
		text-align: end;
	}
	p {
		margin: 0;
		font-size: 0.78rem;
		color: var(--ink-secondary);
	}
	p:not(:empty) {
		margin-block-start: 0.35rem;
	}
</style>
