import { json } from '@sveltejs/kit';
import { env } from 'cloudflare:workers';
import { cacheSeconds, recentQuakes } from '#lib/server/feed.js';
import { toColumns } from '#lib/quakes/columns.js';
import type { QuakeFeed } from '#lib/quakes/types.js';
import type { RequestHandler } from './$types';

const ALLOWED_DAYS = new Set([1, 7, 30, 365]);

/**
 * GET /api/quakes?days=1|7|30|365
 * Recent earthquakes, from the D1 catalogue (or EMSC directly if there is no database).
 */
export const GET: RequestHandler = async ({ url, fetch }) => {
	const days = Number(url.searchParams.get('days') ?? 30);
	if (!ALLOWED_DAYS.has(days)) {
		return json({ error: 'days must be 1, 7, 30 or 365' }, { status: 400 });
	}

	try {
		const { origin, quakes } = await recentQuakes(env.DB, days, fetch);
		const body: QuakeFeed = { generated: Date.now(), origin, columns: toColumns(quakes) };
		return json(body, {
			headers: { 'cache-control': `public, max-age=${cacheSeconds(days)}` }
		});
	} catch (err) {
		console.error('quake feed failed', err);
		return json({ error: 'Earthquake feed is unavailable right now.' }, { status: 502 });
	}
};
