import { json } from '@sveltejs/kit';
import { cacheSeconds, fetchPhilippineQuakes } from '#lib/server/emsc.js';
import type { QuakeFeed } from '#lib/quakes/types.js';
import type { RequestHandler } from './$types';

const ALLOWED_DAYS = new Set([1, 7, 30, 365]);

/**
 * GET /api/quakes?days=1|7|30|365
 * Thin proxy over EMSC: trims the payload and adds caching. Later phases swap
 * the upstream for the D1/R2 store without changing this contract.
 */
export const GET: RequestHandler = async ({ url, fetch }) => {
	const days = Number(url.searchParams.get('days') ?? 30);
	if (!ALLOWED_DAYS.has(days)) {
		return json({ error: 'days must be 1, 7, 30 or 365' }, { status: 400 });
	}

	try {
		const quakes = await fetchPhilippineQuakes(days, fetch);
		const body: QuakeFeed = { generated: Date.now(), days, quakes };
		return json(body, {
			headers: { 'cache-control': `public, max-age=${cacheSeconds(days)}` }
		});
	} catch (err) {
		console.error('quake feed failed', err);
		return json({ error: 'Earthquake feed is unavailable right now.' }, { status: 502 });
	}
};
