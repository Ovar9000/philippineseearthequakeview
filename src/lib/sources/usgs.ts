/**
 * USGS ComCat FDSN event service (https://earthquake.usgs.gov/fdsnws/event/1/).
 * Goes back to 1900 for the Philippines, but outside the US it is mostly complete
 * only for M4.5+. EMSC carries the denser local data since 2019, but USGS is also the
 * source for impact: shaking intensity, felt reports and loss estimates.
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
		felt?: number | null;
		cdi?: number | null;
		mmi?: number | null;
		alert?: string | null;
		tsunami?: number | null;
	};
}

/** What USGS measured or modelled about a quake's effects. */
export interface UsgsImpact {
	sourceKey: string;
	felt: number | null;
	cdi: number | null;
	mmi: number | null;
	alert: string | null;
	tsunami: boolean;
}

export interface UsgsQuery {
	start?: string;
	end?: string;
	/** ISO time (UTC); only events created or revised after this. */
	updatedAfter?: string;
}

export async function fetchUsgs(
	q: UsgsQuery,
	fetchFn: typeof fetch = fetch
): Promise<SourceRecord[]> {
	return parseUsgs(await fetchUsgsRaw(q, fetchFn));
}

/** The response as published, for callers that want both the quakes and their impact. */
export async function fetchUsgsRaw(q: UsgsQuery, fetchFn: typeof fetch = fetch): Promise<unknown> {
	const params = new URLSearchParams({
		format: 'geojson',
		minlatitude: String(PH_BOUNDS.minLat),
		maxlatitude: String(PH_BOUNDS.maxLat),
		minlongitude: String(PH_BOUNDS.minLon),
		maxlongitude: String(PH_BOUNDS.maxLon),
		eventtype: 'earthquake',
		orderby: 'time-asc',
		limit: '20000'
	});
	if (q.start) params.set('starttime', q.start);
	if (q.end) params.set('endtime', q.end);
	if (q.updatedAfter) params.set('updatedafter', q.updatedAfter);
	const res = await fetchFn(`${USGS_QUERY}?${params}`, { signal: AbortSignal.timeout(120_000) });
	if (res.status === 204) return { features: [] };
	if (!res.ok) throw new Error(`USGS responded ${res.status}`);
	return res.json();
}

/** Effects, for the quakes that have any on record. */
export function parseUsgsImpact(body: unknown): UsgsImpact[] {
	const features = (body as { features?: UsgsFeature[] })?.features ?? [];
	return features
		.map(({ id, properties: p }) => ({
			sourceKey: `usgs:${id}`,
			felt: p.felt || null,
			cdi: p.cdi ?? null,
			mmi: p.mmi ?? null,
			alert: p.alert ?? null,
			tsunami: p.tsunami === 1
		}))
		.filter((i) => i.felt || i.cdi || i.mmi || i.alert || i.tsunami);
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
