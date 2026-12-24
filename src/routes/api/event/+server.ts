import { json } from '@sveltejs/kit';
import { env } from 'cloudflare:workers';
import { edgeCached } from '#lib/server/edge-cache.js';
import { eventDetail } from '#lib/server/coverage.js';
import type { EventDetail } from '#lib/quakes/types.js';
import type { RequestHandler } from './$types';

/** Our ids are an agency and its own code, e.g. "emsc:20260607_0000312". */
const QUAKE_ID = /^[a-z]{2,10}:[\w.:-]{1,64}$/i;

const NOTHING: EventDetail = { quake: null, usgsId: null, impact: null, articles: [] };

/**
 * GET /api/event?id=emsc:…
 * One earthquake's impact (felt reports, intensity, alert) and every headline linked to it.
 */
export const GET: RequestHandler = async ({ url, request }) => {
	const id = url.searchParams.get('id') ?? '';
	if (!QUAKE_ID.test(id)) return json({ error: 'Unknown earthquake id' }, { status: 400 });
	if (!env.DB) return json(NOTHING);
	try {
		return await edgeCached(request, async () =>
			json(await eventDetail(env.DB, id), {
				headers: { 'cache-control': 'public, max-age=120, stale-while-revalidate=600' }
			})
		);
	} catch (err) {
		// The version 2 tables may not exist yet. The quake itself is still worth showing.
		console.warn('event detail unavailable:', (err as Error).message);
		return json(NOTHING);
	}
};
