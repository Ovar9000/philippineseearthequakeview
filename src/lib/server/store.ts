/**
 * Reading and writing the earthquake catalogue in Cloudflare D1.
 * Used by the site (reads) and the ingest Worker (reads + writes).
 * Relative imports only, so the Worker bundle can use this file too.
 */
import type { MergeResult, StoredQuake } from '../quakes/merge.js';
import type { Quake } from '../quakes/types.js';

interface QuakeRow {
	id: string;
	time: number;
	lat: number;
	lon: number;
	depth: number;
	mag: number;
	mag_type: string;
	region: string;
	author: string;
	source: string;
	rank: number;
	updated: number;
}

const COLUMNS = 'id, time, lat, lon, depth, mag, mag_type, region, author, source, rank, updated';

const toQuake = (r: QuakeRow): Quake => ({
	id: r.id,
	source: r.source,
	time: r.time,
	lat: r.lat,
	lon: r.lon,
	depth: r.depth,
	mag: r.mag,
	magType: r.mag_type,
	region: r.region,
	author: r.author,
	updated: r.updated
});

/** Earthquakes with origin time in [from, to), oldest first. Uses the time index. */
export async function quakesBetween(db: D1Database, from: number, to: number): Promise<Quake[]> {
	const { results } = await db
		.prepare(`SELECT ${COLUMNS} FROM quakes WHERE time >= ?1 AND time < ?2 ORDER BY time`)
		.bind(from, to)
		.all<QuakeRow>();
	return results.map(toQuake);
}

/** Specific earthquakes, in no particular order. At most 100 ids. */
export async function quakesById(db: D1Database, ids: string[]): Promise<Quake[]> {
	if (ids.length === 0) return [];
	const { results } = await db
		.prepare(`SELECT ${COLUMNS} FROM quakes WHERE id IN (${ids.map(() => '?').join(',')})`)
		.bind(...ids)
		.all<QuakeRow>();
	return results.map(toQuake);
}

/** Year of the oldest quake stored: 1901 with the full history, later with a partial import. */
export async function firstYear(db: D1Database): Promise<number | null> {
	const time = await db.prepare('SELECT MIN(time) AS t FROM quakes').first<number | null>('t');
	return time === null ? null : new Date(time).getUTCFullYear();
}

/** What counts as strong in `strongInBox` and in the `quakes_strong` index. */
export const STRONG_MAG = 5.5;

/**
 * Strong quakes inside a box, strongest first. The magnitude is written into the query, not
 * bound: SQLite only uses a partial index when the query repeats its condition word for word.
 */
export async function strongInBox(
	db: D1Database,
	box: { minLat: number; maxLat: number; minLon: number; maxLon: number }
): Promise<Quake[]> {
	const { results } = await db
		.prepare(
			`SELECT ${COLUMNS} FROM quakes
			 WHERE mag >= ${STRONG_MAG} AND lat BETWEEN ?1 AND ?2 AND lon BETWEEN ?3 AND ?4
			 ORDER BY mag DESC`
		)
		.bind(box.minLat, box.maxLat, box.minLon, box.maxLon)
		.all<QuakeRow>();
	return results.map(toQuake);
}

// --- Used by the ingest Worker --------------------------------------------------

/** D1 allows at most 100 bound parameters per statement. */
const MAX_PARAMS = 100;

function chunks<T>(items: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}

/**
 * Everything the merge needs to see for these incoming records:
 * quakes already linked to any of the source keys, plus every quake within
 * `marginMs` of any incoming origin time (possible matches).
 */
export async function loadForMerge(
	db: D1Database,
	incoming: { sourceKey: string; time: number }[],
	marginMs: number
): Promise<StoredQuake[]> {
	if (incoming.length === 0) return [];

	// Merge overlapping [t - margin, t + margin] windows into as few ranges as possible.
	const times = incoming.map((r) => r.time).sort((a, b) => a - b);
	const ranges: [number, number][] = [];
	for (const t of times) {
		const last = ranges.at(-1);
		if (last && t - marginMs <= last[1]) last[1] = t + marginMs;
		else ranges.push([t - marginMs, t + marginMs]);
	}

	const statements = [
		...ranges.map(([from, to]) =>
			db.prepare(`SELECT ${COLUMNS} FROM quakes WHERE time BETWEEN ?1 AND ?2`).bind(from, to)
		),
		...chunks(
			incoming.map((r) => r.sourceKey),
			MAX_PARAMS
		).map((keys) =>
			db
				.prepare(
					`SELECT ${COLUMNS.split(', ')
						.map((c) => `q.${c}`)
						.join(', ')} FROM quake_sources s JOIN quakes q ON q.id = s.quake_id
					 WHERE s.source_key IN (${keys.map(() => '?').join(',')})`
				)
				.bind(...keys)
		)
	];

	const rows = new Map<string, QuakeRow>();
	for (const result of await db.batch<QuakeRow>(statements)) {
		for (const row of result.results) rows.set(row.id, row);
	}
	if (rows.size === 0) return [];

	// Every source key linked to those quakes.
	const sources = new Map<string, string[]>();
	const linkResults = await db.batch<{ source_key: string; quake_id: string }>(
		chunks([...rows.keys()], MAX_PARAMS).map((ids) =>
			db
				.prepare(
					`SELECT source_key, quake_id FROM quake_sources WHERE quake_id IN (${ids.map(() => '?').join(',')})`
				)
				.bind(...ids)
		)
	);
	for (const result of linkResults) {
		for (const { source_key, quake_id } of result.results) {
			const list = sources.get(quake_id);
			if (list) list.push(source_key);
			else sources.set(quake_id, [source_key]);
		}
	}

	return [...rows.values()].map((r) => ({
		...toQuake(r),
		rank: r.rank,
		sources: sources.get(r.id) ?? [r.source]
	}));
}

/** Write a merge result. D1 runs a batch as one transaction: all of it lands, or none. */
export async function saveMerge(db: D1Database, result: MergeResult): Promise<void> {
	const upsert = db.prepare(
		`INSERT INTO quakes (${COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
		 ON CONFLICT (id) DO UPDATE SET
			time = excluded.time, lat = excluded.lat, lon = excluded.lon, depth = excluded.depth,
			mag = excluded.mag, mag_type = excluded.mag_type, region = excluded.region,
			author = excluded.author, source = excluded.source, rank = excluded.rank,
			updated = excluded.updated`
	);
	const link = db.prepare(
		'INSERT OR IGNORE INTO quake_sources (source_key, quake_id) VALUES (?1, ?2)'
	);

	const statements = [
		...result.changed.map((q) =>
			upsert.bind(
				q.id,
				q.time,
				q.lat,
				q.lon,
				q.depth,
				q.mag,
				q.magType,
				q.region,
				q.author,
				q.source,
				q.rank,
				q.updated
			)
		),
		...result.links.map((l) => link.bind(l.sourceKey, l.quakeId))
	];
	if (statements.length > 0) await db.batch(statements);
}

export async function getState(db: D1Database, name: string): Promise<string | null> {
	const row = await db
		.prepare('SELECT value FROM ingest_state WHERE name = ?1')
		.bind(name)
		.first<{ value: string }>();
	return row?.value ?? null;
}

export async function setState(db: D1Database, name: string, value: string): Promise<void> {
	await db
		.prepare('INSERT OR REPLACE INTO ingest_state (name, value) VALUES (?1, ?2)')
		.bind(name, value)
		.run();
}
