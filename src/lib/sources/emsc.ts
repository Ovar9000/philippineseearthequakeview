/**
 * EMSC FDSN event service (https://www.seismicportal.eu/fdsn-wsevent.html).
 * For the Philippines it relays PHIVOLCS solutions (author "PIVS") alongside
 * USGS, BMKG and others, one chosen solution per earthquake.
 *
 * Plain relative imports (no `#lib`) so this file also runs under the ingest
 * Worker and the Bun import script.
 */
import { PH_BOUNDS } from '../quakes/region.js';
import type { SourceRecord } from '../quakes/merge.js';

export const EMSC_QUERY = 'https://www.seismicportal.eu/fdsnws/event/1/query';

interface EmscFeature {
	id: string;
	properties: {
		time: string;
		lastupdate?: string;
		lat: number;
		lon: number;
		depth: number;
		mag: number;
		magtype?: string;
		auth?: string;
		flynn_region?: string;
		unid?: string;
	};
}

export interface EmscQuery {
	/** ISO time (UTC); events at or after this origin time. */
	start?: string;
	end?: string;
	/** ISO time (UTC); only events created or revised after this. */
	updatedAfter?: string;
	limit?: number;
}

/** FDSN wants "YYYY-MM-DDTHH:MM:SS" without a time zone suffix (UTC implied). */
export const fdsnTime = (ms: number) => new Date(ms).toISOString().slice(0, 19);

export async function fetchEmsc(
	q: EmscQuery,
	fetchFn: typeof fetch = fetch
): Promise<SourceRecord[]> {
	const params = new URLSearchParams({
		minlat: String(PH_BOUNDS.minLat),
		maxlat: String(PH_BOUNDS.maxLat),
		minlon: String(PH_BOUNDS.minLon),
		maxlon: String(PH_BOUNDS.maxLon),
		orderby: 'time',
		limit: String(q.limit ?? 20000),
		format: 'json'
	});
	if (q.start) params.set('starttime', q.start);
	if (q.end) params.set('endtime', q.end);
	if (q.updatedAfter) params.set('updatedafter', q.updatedAfter);

	const res = await fetchFn(`${EMSC_QUERY}?${params}`, {
		headers: { accept: 'application/json' },
		signal: AbortSignal.timeout(60_000)
	});
	// FDSN returns 204 No Content when nothing matches.
	if (res.status === 204) return [];
	if (!res.ok) throw new Error(`EMSC responded ${res.status}`);
	return parseEmsc(await res.json());
}

export function parseEmsc(body: unknown): SourceRecord[] {
	const features = (body as { features?: EmscFeature[] })?.features ?? [];
	const out: SourceRecord[] = [];
	for (const f of features) {
		const p = f.properties;
		const time = Date.parse(p.time);
		if (!Number.isFinite(time) || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
		out.push({
			sourceKey: `emsc:${p.unid ?? f.id}`,
			time,
			lat: p.lat,
			lon: p.lon,
			depth: Number.isFinite(p.depth) ? Math.max(0, p.depth) : 0,
			mag: Number.isFinite(p.mag) ? p.mag : 0,
			magType: p.magtype ?? '',
			region: p.flynn_region ?? '',
			author: p.auth ?? '',
			updated: (p.lastupdate && Date.parse(p.lastupdate)) || time
		});
	}
	return out;
}

/** EMSC's "Did you feel it?": how many people reported feeling each quake. */
const FELT_QUERY = 'https://www.seismicportal.eu/testimonies-ws/api/search';

export interface FeltCount {
	sourceKey: string;
	felt: number;
}

/** Newest first. EMSC has these for small local quakes that no other agency covers. */
export async function fetchEmscFelt(
	limit: number,
	fetchFn: typeof fetch = fetch
): Promise<FeltCount[]> {
	const params = new URLSearchParams({
		minlat: String(PH_BOUNDS.minLat),
		maxlat: String(PH_BOUNDS.maxLat),
		minlon: String(PH_BOUNDS.minLon),
		maxlon: String(PH_BOUNDS.maxLon),
		limit: String(limit),
		format: 'json'
	});
	const res = await fetchFn(`${FELT_QUERY}?${params}`, { signal: AbortSignal.timeout(30_000) });
	if (res.status === 204) return [];
	if (!res.ok) throw new Error(`EMSC felt reports responded ${res.status}`);
	const rows = (await res.json()) as { ev_unid?: string; ev_nbtestimonies?: number }[];
	return rows
		.filter((r) => r.ev_unid && (r.ev_nbtestimonies ?? 0) > 0)
		.map((r) => ({ sourceKey: `emsc:${r.ev_unid}`, felt: r.ev_nbtestimonies! }));
}
