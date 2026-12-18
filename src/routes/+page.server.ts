import { env } from 'cloudflare:workers';
import { cacheSeconds, recentQuakes } from '#lib/server/feed.js';
import { toColumns } from '#lib/quakes/columns.js';
import type { QuakeFeed } from '#lib/quakes/types.js';
import type { PageServerLoad } from './$types';

/**
 * Preload the default 30-day earthquake feed during SSR so initial HTML arrives with
 * live counts, summary stats, and timeline histogram already populated (0 client waterfall,
 * 0 "Loading…" flash, 0 layout shift).
 */
export const load: PageServerLoad = async ({ fetch, setHeaders }) => {
	setHeaders({
		'cache-control': `public, max-age=30, stale-while-revalidate=${cacheSeconds(30) * 5}`
	});
	try {
		const { origin, quakes } = await recentQuakes(env.DB, 30, fetch);
		const initialFeed: QuakeFeed = {
			generated: Date.now(),
			origin,
			columns: toColumns(quakes)
		};
		return { initialFeed };
	} catch {
		return { initialFeed: null };
	}
};
