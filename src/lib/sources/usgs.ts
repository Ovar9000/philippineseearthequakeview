/**
 * USGS ComCat FDSN event service (https://earthquake.usgs.gov/fdsnws/event/1/).
 * Goes back to 1900 for the Philippines, but outside the US it is mostly complete
 * only for M4.5+. Used for history; EMSC carries the denser local data since 2019.
 */
import { PH_BOUNDS } from '../quakes/region.js';
import type { SourceRecord } from '../quakes/merge.js';

export const USGS_QUERY = 'https://earthquake.usgs.gov/fdsnws/event/1/query';

interface UsgsFeature {
	id: string;
	geometry: { coordinates: [lon: number, lat: number, depth: number] };
	properties: {
		time: number;
		updated?: number;
		mag: number | null;
		magType?: string | null;
		place?: string | null;
		net?: string;
		type?: string;
	};
}

export async function fetchUsgs(
	q: { start: string; end: string },
	fetchFn: typeof fetch = fetch
): Promise<SourceRecord[]> {
	const params = new URLSearchParams({
		format: 'geojson',
		minlatitude: String(PH_BOUNDS.minLat),
		maxlatitude: String(PH_BOUNDS.maxLat),
		minlongitude: String(PH_BOUNDS.minLon),
		maxlongitude: String(PH_BOUNDS.maxLon),
		eventtype: 'earthquake',
		orderby: 'time-asc',
		limit: '20000',
		starttime: q.start,
		endtime: q.end
	});
	const res = await fetchFn(`${USGS_QUERY}?${params}`, { signal: AbortSignal.timeout(120_000) });
	if (res.status === 204) return [];
	if (!res.ok) throw new Error(`USGS responded ${res.status}`);
	return parseUsgs(await res.json());
}

export function parseUsgs(body: unknown): SourceRecord[] {
	const features = (body as { features?: UsgsFeature[] })?.features ?? [];
	const out: SourceRecord[] = [];
	for (const f of features) {
		const p = f.properties;
		const [lon, lat, depth] = f.geometry?.coordinates ?? [];
		if (!Number.isFinite(p.time) || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
		if (p.type && p.type !== 'earthquake') continue;
		out.push({
			sourceKey: `usgs:${f.id}`,
			time: p.time,
			lat,
			lon,
			depth: Number.isFinite(depth) ? Math.max(0, depth) : 0,
			mag: p.mag ?? 0,
			magType: p.magType ?? '',
			region: p.place ?? '',
			author: p.net ?? 'us',
			updated: p.updated ?? p.time
		});
	}
	return out;
}
