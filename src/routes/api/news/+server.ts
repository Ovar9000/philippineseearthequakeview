import { json } from '@sveltejs/kit';
import { env } from 'cloudflare:workers';
import { edgeCached } from '#lib/server/edge-cache.js';
import { newsFeed } from '#lib/server/news.js';
import type { RequestHandler } from './$types';

/**
 * GET /api/news
 * Earthquake headlines from the last 30 days, each linked to the quake it reports
 * (when we could tell), plus the quakes most people reported feeling this week.
 */
export const GET: RequestHandler = async ({ request, fetch }) => {
	try {
		return await edgeCached(request, async () =>
			json(await newsFeed(env.DB, fetch), {
				headers: { 'cache-control': 'public, max-age=300, stale-while-revalidate=1800' }
			})
		);
	} catch (err) {
		console.error('news feed failed', err);
		return json({ error: 'News is unavailable right now.' }, { status: 502 });
	}
};
