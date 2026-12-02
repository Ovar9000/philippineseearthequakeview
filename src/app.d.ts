// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
//
// Cloudflare bindings (like the D1 database `DB`) are not on `platform` in
// SvelteKit 3: import them with `import { env } from 'cloudflare:workers'`.
// Their types are generated into worker-configuration.d.ts by `bun run gen`.
declare global {
	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
