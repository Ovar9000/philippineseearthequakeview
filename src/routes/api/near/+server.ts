import { json } from '@sveltejs/kit';
import { env } from 'cloudflare:workers';
import { distanceKm } from '#lib/quakes/merge.js';
import { PH_BOUNDS } from '#lib/quakes/region.js';
import { edgeCached } from '#lib/server/edge-cache.js';
import { firstYear, STRONG_MAG, strongInBox } from '#lib/server/store.js';
import type { NearbyHistory } from '#lib/quakes/types.js';
import type { RequestHandler } from './$types';

const KM = 100;

/**
 * GET /api/near?lat=12.4&lon=123.6
 * Strong earthquakes within 100 km of a place in the whole catalogue, strongest first.
 *
 * Coordinates must already be rounded to 0.1° (about 11 km). That lets neighbours share a
 * cached answer, and means the server never learns exactly where a visitor is.
 */
export const GET: RequestHandler = async ({ url, request }) => {
	const lat = Number(url.searchParams.get('lat') ?? NaN);
	const lon = Number(url.searchParams.get('lon') ?? NaN);
	const { minLat, maxLat, minLon, maxLon } = PH_BOUNDS;
	const rounded = (n: number) => Math.abs(n * 10 - Math.round(n * 10)) < 1e-6;
	if (!(lat >= minLat && lat <= maxLat && lon >= minLon && lon <= maxLon)) {
		return json({ error: 'Outside the Philippines' }, { status: 400 });
	}
	if (!rounded(lat) || !rounded(lon)) {
		return json({ error: 'Round lat and lon to one decimal' }, { status: 400 });
	}
	if (!env.DB) return json({ error: 'Needs the database' }, { status: 503 });
	try {
		return await edgeCached(request, async () => {
			const dLat = KM / 111;
			const dLon = dLat / Math.cos((lat * Math.PI) / 180);
			const box = {
				minLat: lat - dLat,
				maxLat: lat + dLat,
				minLon: lon - dLon,
				maxLon: lon + dLon
			};
			const [strong, since] = await Promise.all([strongInBox(env.DB, box), firstYear(env.DB)]);
			const near = strong.filter((q) => distanceKm(q, { lat, lon }) <= KM);
			const body: NearbyHistory = {
				since,
				km: KM,
				minMag: STRONG_MAG,
				count: near.length,
				strongest: near.slice(0, 5)
			};
			return json(body, { headers: { 'cache-control': 'public, max-age=86400' } });
		});
	} catch (err) {
		console.error('nearby history failed', err);
		return json({ error: 'History is unavailable right now.' }, { status: 503 });
	}
};
