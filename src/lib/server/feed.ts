/**
 * Where the site's earthquake data comes from.
 *
 * Normally: the D1 catalogue, kept fresh by the ingest Worker.
 * Fallback: EMSC directly, when there is no database (e.g. someone runs
 * `bun run dev` before setting up D1). That keeps the project usable for
 * learners at every stage, and the page says which source it used.
 */
import { fetchEmsc, fdsnTime } from '../sources/emsc.js';
import { mergeRecords } from '../quakes/merge.js';
import { quakesBetween } from './store.js';
import type { Quake } from '../quakes/types.js';

const DAY_MS = 86_400_000;

/** Short windows change minute to minute; a year (or a decade) barely changes. */
export function cacheSeconds(days: number): number {
	return days > 30 ? 900 : 60;
}

export interface Feed {
	origin: 'database' | 'emsc';
	quakes: Quake[];
}

export async function recentQuakes(
	db: D1Database | undefined,
	days: number,
	fetchFn: typeof fetch
): Promise<Feed> {
	const from = Date.now() - days * DAY_MS;
	if (db) {
		try {
			return { origin: 'database', quakes: await quakesBetween(db, from, Date.now() + DAY_MS) };
		} catch (err) {
			// Most likely the migrations haven't been applied yet ("no such table").
			console.warn('Database unavailable, falling back to EMSC:', (err as Error).message);
		}
	}
	return { origin: 'emsc', quakes: await emscLive(days, from, fetchFn) };
}

/** Per-isolate cache so a burst of visitors produces one upstream request. */
const cache = new Map<number, { at: number; quakes: Quake[] }>();

async function emscLive(days: number, from: number, fetchFn: typeof fetch): Promise<Quake[]> {
	const hit = cache.get(days);
	if (hit && Date.now() - hit.at < cacheSeconds(days) * 1000) return hit.quakes;
	const records = await fetchEmsc({ start: fdsnTime(from), limit: 10000 }, fetchFn);
	// EMSC sends one record per earthquake, so this just shapes them like database rows.
	const quakes = mergeRecords([], records)
		.changed.map(({ rank: _rank, sources: _sources, ...q }) => q)
		.sort((a, b) => a.time - b.time);
	cache.set(days, { at: Date.now(), quakes });
	return quakes;
}
