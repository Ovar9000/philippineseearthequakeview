import { PH_BOUNDS } from '#lib/quakes/region.js';
import type { Quake } from '#lib/quakes/types.js';

/**
 * EMSC FDSN event service. For the Philippines it re-publishes PHIVOLCS
 * solutions (author "PIVS"), which makes it far more complete locally than USGS.
 */
const EMSC_QUERY = 'https://www.seismicportal.eu/fdsnws/event/1/query';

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

const DAY_MS = 86_400_000;

/** Per-isolate cache so a burst of visitors produces one upstream request. */
const cache = new Map<number, { at: number; quakes: Quake[] }>();

/**
 * How long a result stays fresh. Short windows change minute to minute; a year of
 * data barely changes and takes EMSC ~10 s to produce, so keep it longer.
 */
export function cacheSeconds(days: number): number {
	return days > 30 ? 900 : 60;
}

export async function fetchPhilippineQuakes(days: number, fetchFn: typeof fetch = fetch) {
	const hit = cache.get(days);
	if (hit && Date.now() - hit.at < cacheSeconds(days) * 1000) return hit.quakes;

	const params = new URLSearchParams({
		minlat: String(PH_BOUNDS.minLat),
		maxlat: String(PH_BOUNDS.maxLat),
		minlon: String(PH_BOUNDS.minLon),
		maxlon: String(PH_BOUNDS.maxLon),
		starttime: new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 19),
		orderby: 'time',
		limit: '10000',
		format: 'json'
	});

	const res = await fetchFn(`${EMSC_QUERY}?${params}`, {
		headers: { accept: 'application/json' },
		signal: AbortSignal.timeout(30_000)
	});
	// FDSN returns 204 No Content when nothing matches.
	if (res.status === 204) return remember(days, []);
	if (!res.ok) throw new Error(`EMSC responded ${res.status}`);

	const body = (await res.json()) as { features?: EmscFeature[] };
	const quakes = (body.features ?? []).map(toQuake).filter((q): q is Quake => q !== null);
	return remember(days, quakes);
}

function remember(days: number, quakes: Quake[]) {
	cache.set(days, { at: Date.now(), quakes });
	return quakes;
}

function toQuake(f: EmscFeature): Quake | null {
	const p = f.properties;
	const time = Date.parse(p.time);
	if (!Number.isFinite(time) || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return null;
	return {
		id: p.unid ?? f.id,
		time,
		lat: p.lat,
		lon: p.lon,
		depth: Number.isFinite(p.depth) ? Math.max(0, p.depth) : 0,
		mag: Number.isFinite(p.mag) ? p.mag : 0,
		magType: p.magtype ?? '',
		region: p.flynn_region ?? '',
		author: p.auth ?? '',
		updated: p.lastupdate ? Date.parse(p.lastupdate) : time
	};
}
