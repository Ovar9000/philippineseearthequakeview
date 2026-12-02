/**
 * Merging earthquake records from several agencies into one catalogue.
 *
 * The same earthquake is often reported by USGS and by EMSC (which itself relays
 * PHIVOLCS, Indonesia's BMKG and others). The records differ a little: a few
 * seconds in time, some km in location, a few tenths in magnitude. We treat two
 * records as the same earthquake when they are close in all three, keep one row
 * per earthquake, and show the values from the agency we trust most for it.
 *
 * Shared by the one-off history import and the scheduled ingest Worker.
 */
import type { Quake } from './types.js';

/** A record as an agency published it, before merging. */
export type SourceRecord = Omit<Quake, 'id' | 'source'> & {
	/** 'usgs:<id>' or 'emsc:<unid>': unique across all sources. */
	sourceKey: string;
};

/** An earthquake as stored: the shown values plus every record linked to it. */
export interface StoredQuake extends Quake {
	/** Preference of the shown record; lower wins. See rankOf(). */
	rank: number;
	/** Every source key linked to this earthquake (including `source`). */
	sources: string[];
}

export interface MergeResult {
	/** Earthquakes that are new or whose shown values changed. */
	changed: StoredQuake[];
	/** Source keys newly linked to an earthquake. */
	links: { sourceKey: string; quakeId: string }[];
}

/**
 * Matching thresholds, measured on real data (see README):
 * - June–Nov 2026, the same quake in USGS and EMSC differed by at most 36 s,
 *   192 km and 1.4 in magnitude (99% within 16 s and 152 km).
 * - In a full year of EMSC data, no two *different* quakes were within 30 s and 200 km.
 */
export const MATCH_SECONDS = 30;
export const MATCH_KM = 200;
export const MATCH_MAG = 1.5;

/**
 * Which record to show when several describe the same earthquake.
 * 0: PHIVOLCS (EMSC code PIVS or ISC code MAN — the local agency with the densest network)
 * 1: USGS or ISC reviewed bulletin (consistent global/reviewed solutions)
 * 2: anything else EMSC relays
 */
export function rankOf(r: Pick<SourceRecord, 'sourceKey' | 'author'>): number {
	if (r.author === 'PIVS' || r.author === 'MAN') return 0;
	if (r.sourceKey.startsWith('usgs:') || r.sourceKey.startsWith('isc:')) return 1;
	return 2;
}

/** Great-circle distance, km. */
export function distanceKm(
	a: { lat: number; lon: number },
	b: { lat: number; lon: number }
): number {
	const rad = Math.PI / 180;
	const dLat = (b.lat - a.lat) * rad;
	const dLon = (b.lon - a.lon) * rad;
	const h =
		Math.sin(dLat / 2) ** 2 +
		Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
	return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** How alike two records are: 0 is identical, anything above 2 is not a match. */
function matchScore(a: Pick<Quake, 'time' | 'lat' | 'lon' | 'mag'>, b: typeof a): number {
	const dt = Math.abs(a.time - b.time) / 1000;
	if (dt > MATCH_SECONDS || Math.abs(a.mag - b.mag) > MATCH_MAG) return Infinity;
	const km = distanceKm(a, b);
	if (km > MATCH_KM) return Infinity;
	return dt / MATCH_SECONDS + km / MATCH_KM;
}

const sourceOf = (key: string) => key.slice(0, key.indexOf(':'));

/** Group quakes into one-minute buckets so finding nearby-in-time candidates is cheap. */
const BUCKET_MS = 60_000;
const bucketOf = (time: number) => Math.floor(time / BUCKET_MS);

/**
 * Merge `incoming` records into `existing` earthquakes.
 * `existing` must include every stored quake within MATCH_SECONDS of any incoming
 * record (the ingest Worker loads that time window from the database).
 * Pure: inputs are not modified.
 */
export function mergeRecords(existing: StoredQuake[], incoming: SourceRecord[]): MergeResult {
	const byId = new Map<string, StoredQuake>();
	const byKey = new Map<string, StoredQuake>();
	const buckets = new Map<number, StoredQuake[]>();
	const changed = new Set<StoredQuake>();
	const links: MergeResult['links'] = [];

	const addToBucket = (q: StoredQuake) => {
		const b = bucketOf(q.time);
		const list = buckets.get(b);
		if (list) list.push(q);
		else buckets.set(b, [q]);
	};
	const removeFromBucket = (q: StoredQuake) => {
		const list = buckets.get(bucketOf(q.time));
		if (list) list.splice(list.indexOf(q), 1);
	};

	for (const original of existing) {
		const q = { ...original, sources: [...original.sources] };
		byId.set(q.id, q);
		for (const key of q.sources) byKey.set(key, q);
		addToBucket(q);
	}

	/** Show record `r` as this quake's values. */
	const show = (q: StoredQuake, r: SourceRecord) => {
		if (q.time !== r.time) {
			removeFromBucket(q);
			q.time = r.time;
			addToBucket(q);
		}
		q.lat = r.lat;
		q.lon = r.lon;
		q.depth = r.depth;
		q.mag = r.mag;
		q.magType = r.magType;
		q.region = r.region;
		q.author = r.author;
		q.updated = r.updated;
		q.source = r.sourceKey;
		q.rank = rankOf(r);
		changed.add(q);
	};

	// Best records first, so when a new earthquake is created its id and values
	// come from the most trusted agency.
	const ordered = [...incoming].sort((a, b) => rankOf(a) - rankOf(b) || a.time - b.time);

	for (const r of ordered) {
		const rank = rankOf(r);
		const known = byKey.get(r.sourceKey);

		if (known) {
			// Seen this record before: apply revisions to the record we show,
			// or switch to it if it is now the better one.
			if (known.source === r.sourceKey ? r.updated > known.updated : rank < known.rank) {
				show(known, r);
			}
			continue;
		}

		// New record: look for an existing earthquake it describes.
		const src = sourceOf(r.sourceKey);
		let best: StoredQuake | undefined;
		let bestScore = Infinity;
		const b = bucketOf(r.time);
		for (const bucket of [b - 1, b, b + 1]) {
			for (const q of buckets.get(bucket) ?? []) {
				// One agency never reports the same earthquake twice, so a quake that
				// already has a record from this source is a *different* earthquake
				// (e.g. an aftershock seconds later).
				if (q.sources.some((k) => sourceOf(k) === src)) continue;
				const score = matchScore(q, r);
				if (score < bestScore) {
					best = q;
					bestScore = score;
				}
			}
		}

		if (best) {
			best.sources.push(r.sourceKey);
			byKey.set(r.sourceKey, best);
			links.push({ sourceKey: r.sourceKey, quakeId: best.id });
			changed.add(best);
			if (rank < best.rank) show(best, r);
			continue;
		}

		const { sourceKey, ...values } = r;
		const q: StoredQuake = {
			...values,
			id: sourceKey,
			source: sourceKey,
			rank,
			sources: [sourceKey]
		};
		byId.set(q.id, q);
		byKey.set(sourceKey, q);
		addToBucket(q);
		links.push({ sourceKey, quakeId: q.id });
		changed.add(q);
	}

	return { changed: [...changed], links };
}
