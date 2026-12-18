import { json } from '@sveltejs/kit';
// Cloudflare bindings (D1 here) come from this module in SvelteKit 3; the adapter
// emulates it during `bun run dev` using wrangler.jsonc and a local database.
import { env } from 'cloudflare:workers';
import { quakesBetween } from '#lib/server/store.js';
import { toColumns } from '#lib/quakes/columns.js';
import { FIRST_DECADE, currentDecade } from '#lib/quakes/history.js';
import type { QuakeFeed } from '#lib/quakes/types.js';
import type { RequestHandler } from './$types';

/**
 * GET /api/history/1990 → every earthquake from 1990-01-01 up to 2000-01-01.
 *
 * History is split into fixed decade "files" so each URL's response never (or,
 * for the current decade, rarely) changes. Browsers and Cloudflare's CDN can then
 * cache them, and most visitors never reach the database at all.
 */
export const GET: RequestHandler = async ({ params, request }) => {
	const decade = Number(params.decade);
	if (
		!Number.isInteger(decade) ||
		decade % 10 !== 0 ||
		decade < FIRST_DECADE ||
		decade > currentDecade()
	) {
		return json({ error: 'Unknown decade' }, { status: 404 });
	}
	if (!env.DB) {
		return json(
			{ error: 'Full history needs the D1 database. See "Database" in the README.' },
			{ status: 503 }
		);
	}

	const edgeCache = (globalThis.caches as { default?: Cache } | undefined)?.default;
	const cacheKey = new Request(request.url, { method: 'GET' });
	if (edgeCache) {
		const cached = await edgeCache.match(cacheKey);
		if (cached) return cached;
	}

	try {
		const quakes = await quakesBetween(env.DB, Date.UTC(decade, 0, 1), Date.UTC(decade + 10, 0, 1));
		const body: QuakeFeed = {
			generated: Date.now(),
			origin: 'database',
			columns: toColumns(quakes)
		};
		// Past decades are immutable historical catalogues; cache aggressively at the edge.
		const isCurrent = decade === currentDecade();
		const maxAge = isCurrent ? 900 : 86_400;
		const swr = isCurrent ? 3600 : 604_800;
		const response = json(body, {
			headers: { 'cache-control': `public, max-age=${maxAge}, stale-while-revalidate=${swr}` }
		});
		if (edgeCache) {
			await edgeCache.put(cacheKey, response.clone()).catch(() => {});
		}
		return response;
	} catch (err) {
		console.error('history query failed', err);
		return json(
			{ error: 'Full history is unavailable. Has the database been set up? See the README.' },
			{ status: 503 }
		);
	}
};
