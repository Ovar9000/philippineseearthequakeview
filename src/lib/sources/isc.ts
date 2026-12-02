/**
 * International Seismological Centre (ISC) FDSN event service
 * (https://www.isc.ac.uk/fdsnws/event/1/query).
 *
 * Crucial for pre-2019 Philippine history: EMSC only began relaying PHIVOLCS in 2019
 * and USGS ComCat is mostly M4.5+ outside the US, whereas ISC archives PHIVOLCS ("MAN")
 * and ISC-reviewed M2.5–M4.4 local earthquakes decades back—dramatically sharpening the
 * underground subduction slabs.
 *
 * Plain relative imports (no `#lib`) so Bun import scripts can run this directly.
 */
import { PH_BOUNDS } from '../quakes/region.js';
import type { SourceRecord } from '../quakes/merge.js';

export const ISC_QUERY = 'https://www.isc.ac.uk/fdsnws/event/1/query';

export interface IscQuery {
	start: string;
	end: string;
	minMag?: number;
}

export async function fetchIsc(
	q: IscQuery,
	fetchFn: typeof fetch = fetch
): Promise<SourceRecord[]> {
	const params = new URLSearchParams({
		minlat: String(PH_BOUNDS.minLat),
		maxlat: String(PH_BOUNDS.maxLat),
		minlon: String(PH_BOUNDS.minLon),
		maxlon: String(PH_BOUNDS.maxLon),
		starttime: q.start,
		endtime: q.end,
		format: 'text'
	});
	if (q.minMag !== undefined) params.set('minmagnitude', String(q.minMag));

	const res = await fetchFn(`${ISC_QUERY}?${params}`, { signal: AbortSignal.timeout(120_000) });
	if (res.status === 204) return [];
	if (!res.ok) throw new Error(`ISC responded ${res.status}`);
	return parseIsc(await res.text());
}

/**
 * Parse FDSN pipe-delimited text format:
 * #EventID|Time|Latitude|Longitude|Depth/km|Author|Catalog|Contributor|ContributorID|MagType|Magnitude|MagAuthor|EventLocationName|EventType
 */
export function parseIsc(text: string): SourceRecord[] {
	const out: SourceRecord[] = [];
	for (const raw of text.split(/\r?\n/)) {
		if (!raw || raw.startsWith('#')) continue;
		const cols = raw.split('|');
		if (cols.length < 13) continue;
		const [
			eventId,
			timeStr,
			latStr,
			lonStr,
			depthStr,
			author,
			_catalog,
			_contributor,
			_contributorId,
			magType,
			magStr,
			_magAuthor,
			locationName,
			eventType
		] = cols;

		if (eventType && eventType.trim() && eventType.trim() !== 'earthquake') continue;
		const iso = timeStr.endsWith('Z') ? timeStr : `${timeStr}Z`;
		const time = Date.parse(iso);
		const lat = Number(latStr);
		const lon = Number(lonStr);
		const mag = Number(magStr);
		if (!Number.isFinite(time) || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
		if (!Number.isFinite(mag) || mag <= 0) continue;

		const depthNum = Number(depthStr);
		const depth = Number.isFinite(depthNum) ? Math.max(0, depthNum) : 0;

		out.push({
			sourceKey: `isc:${eventId.trim()}`,
			time,
			lat,
			lon,
			depth,
			mag,
			magType: magType.trim(),
			region: locationName.trim(),
			author: author.trim() || 'ISC',
			updated: time
		});
	}
	return out;
}
