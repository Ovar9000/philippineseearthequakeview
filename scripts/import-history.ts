/**
 * One-off history import: builds the earthquake catalogue from scratch.
 *
 *   bun scripts/import-history.ts            # download (or reuse cached) data, write data/import.sql
 *   bun scripts/import-history.ts --refresh  # ignore the cache and download everything again
 *   bun scripts/import-history.ts --isc      # also include ISC pre-2019 (PHIVOLCS "MAN" + ISC M3.0+, 2010–2018)
 *   bun scripts/import-history.ts --isc --isc-from 2000
 *                                            # include ISC pre-2019 starting from a custom year
 *   bun scripts/import-history.ts --max-writes 90000
 *                                            # split into data/import-1.sql, -2, … (Workers Free plan)
 *
 * Then load it with `bun run db:import` (local) or `bun run db:import:remote`.
 *
 * Why --max-writes: the full catalogue costs ~290,000 D1 "rows written" (every row
 * also updates two indexes), and the Workers Free plan allows 100,000 a day. Going
 * over makes D1 refuse queries until 00:00 UTC, which takes the site down. So on the
 * free plan, load one part per day. Parts go newest first, so recent years appear
 * on day one; the site works throughout, it just has less history until the end.
 *
 * Sources:
 *   USGS  1900 → now   (mostly M4.5+ outside the US; the only source for old quakes)
 *   ISC   2010 → 2018  (opt-in with --isc: PHIVOLCS "MAN" + ISC M3.0+ local quakes pre-2019)
 *   EMSC  2019 → now   (relays PHIVOLCS, so it has the many small local quakes)
 * All sources are merged with the same logic the scheduled ingest Worker uses
 * (src/lib/quakes/merge.ts).
 */
import { mkdirSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchUsgs } from '../src/lib/sources/usgs.js';
import { fetchEmsc, fdsnTime } from '../src/lib/sources/emsc.js';
import { fetchIsc } from '../src/lib/sources/isc.js';
import { mergeRecords, type SourceRecord, type StoredQuake } from '../src/lib/quakes/merge.js';
import { STRONG_MAG } from '../src/lib/server/store.js';

const ROOT = join(import.meta.dir, '..');
const CACHE = join(ROOT, 'data', 'cache');
const DATA = join(ROOT, 'data');
const refresh = process.argv.includes('--refresh');
const includeIsc = process.argv.includes('--isc');
const iscFromArg = process.argv.indexOf('--isc-from');
const iscFromYear = iscFromArg > 0 ? Number(process.argv[iscFromArg + 1]) : 2010;
const maxWritesArg = process.argv.indexOf('--max-writes');
const maxWrites = maxWritesArg > 0 ? Number(process.argv[maxWritesArg + 1]) : Infinity;
if (!(maxWrites > 0))
	throw new Error('--max-writes needs a positive number, e.g. --max-writes 90000');
const now = Date.now();
const thisYear = new Date(now).getUTCFullYear();

/** USGS chunks, each under its 20,000-event limit (the busiest decade has ~6,000). */
const USGS_CHUNKS: [string, string][] = [
	['1900-01-01', '1970-01-01'],
	['1970-01-01', '1980-01-01'],
	['1980-01-01', '1990-01-01'],
	['1990-01-01', '2000-01-01'],
	['2000-01-01', '2010-01-01'],
	['2010-01-01', '2020-01-01'],
	['2020-01-01', fdsnTime(now)]
];

/** EMSC by year: PHIVOLCS records start in 2019; a busy year has ~4,500 events. */
const EMSC_YEARS = Array.from({ length: thisYear - 2019 + 1 }, (_, i) => 2019 + i);

mkdirSync(CACHE, { recursive: true });

/**
 * Download once and keep the raw records on disk. Past periods never change much,
 * so re-running the script is fast and doesn't hammer the agencies' servers.
 * The chunk that reaches "now" is always downloaded fresh.
 */
async function cached(name: string, isOpen: boolean, load: () => Promise<SourceRecord[]>) {
	const file = join(CACHE, `${name}.json`);
	if (!refresh && !isOpen && existsSync(file)) {
		return JSON.parse(readFileSync(file, 'utf8')) as SourceRecord[];
	}
	process.stdout.write(`  downloading ${name}… `);
	const records = await load();
	writeFileSync(file, JSON.stringify(records));
	console.log(`${records.length.toLocaleString()} records`);
	return records;
}

console.log('USGS');
const usgs: SourceRecord[] = [];
for (const [start, end] of USGS_CHUNKS) {
	const isOpen = Date.parse(end) > now - 86_400_000;
	usgs.push(
		...(await cached(`usgs-${start.slice(0, 4)}`, isOpen, () => fetchUsgs({ start, end })))
	);
}

console.log('EMSC');
const emsc: SourceRecord[] = [];
for (const year of EMSC_YEARS) {
	const start = `${year}-01-01T00:00:00`;
	const end = year === thisYear ? fdsnTime(now) : `${year + 1}-01-01T00:00:00`;
	emsc.push(...(await cached(`emsc-${year}`, year === thisYear, () => fetchEmsc({ start, end }))));
}

const isc: SourceRecord[] = [];
if (includeIsc) {
	console.log(`ISC (${iscFromYear}–2018, M3.0+)`);
	for (let year = iscFromYear; year <= 2018; year++) {
		const start = `${year}-01-01T00:00:00`;
		const end = `${year + 1}-01-01T00:00:00`;
		isc.push(...(await cached(`isc-${year}`, false, () => fetchIsc({ start, end, minMag: 3.0 }))));
	}
}

console.log('\nMerging…');
const { changed: quakes, links } = mergeRecords([], [...usgs, ...isc, ...emsc]);
quakes.sort((a, b) => a.time - b.time);

const merged = quakes.filter((q) => q.sources.length > 1).length;
const byRank = [0, 1, 2].map((r) => quakes.filter((q) => q.rank === r).length);
console.log(`  USGS records        ${usgs.length.toLocaleString()}`);
if (includeIsc) console.log(`  ISC records         ${isc.length.toLocaleString()}`);
console.log(`  EMSC records        ${emsc.length.toLocaleString()}`);
console.log(`  earthquakes         ${quakes.length.toLocaleString()}`);
console.log(`  reported by 2+      ${merged.toLocaleString()}`);
console.log(
	`  shown from          PHIVOLCS ${byRank[0].toLocaleString()} · USGS/ISC ${byRank[1].toLocaleString()} · other ${byRank[2].toLocaleString()}`
);

// ---------------------------------------------------------------------------
// SQL output. D1 doesn't allow BEGIN/COMMIT in files, and caps statement size,
// so rows go in batches of multi-row INSERTs.

const sqlString = (s: string) => `'${s.replaceAll("'", "''")}'`;
const sqlNumber = (n: number) => {
	if (!Number.isFinite(n)) throw new Error(`Not a finite number: ${n}`);
	return String(n);
};

const quakeRow = (q: StoredQuake) =>
	`(${[
		sqlString(q.id),
		sqlNumber(q.time),
		sqlNumber(q.lat),
		sqlNumber(q.lon),
		sqlNumber(q.depth),
		sqlNumber(q.mag),
		sqlString(q.magType),
		sqlString(q.region),
		sqlString(q.author),
		sqlString(q.source),
		sqlNumber(q.rank),
		sqlNumber(q.updated)
	].join(',')})`;

function batches<T>(items: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}

/**
 * D1 counts each index entry as a row written. Measured on D1: a quake row costs 3
 * (the row, its primary key index, quakes_time); a link row also costs 3 (the row,
 * its primary key index, quake_sources_quake). Strong quakes cost one more, for quakes_strong.
 */
const WRITES_PER_ROW = 3;

/** Links grouped by quake, so each part carries exactly the links its quakes need. */
const linksByQuake = new Map<string, typeof links>();
for (const l of links) {
	const list = linksByQuake.get(l.quakeId);
	if (list) list.push(l);
	else linksByQuake.set(l.quakeId, [l]);
}

const writesFor = (q: StoredQuake) =>
	WRITES_PER_ROW * (1 + (linksByQuake.get(q.id)?.length ?? 0)) + (q.mag >= STRONG_MAG ? 1 : 0);

/** Split newest-first into parts that each stay under the daily write budget. */
const parts: StoredQuake[][] = [[]];
let budget = 0;
for (let i = quakes.length - 1; i >= 0; i--) {
	const q = quakes[i];
	const cost = writesFor(q);
	if (budget + cost > maxWrites && parts[parts.length - 1].length > 0) {
		parts.push([]);
		budget = 0;
	}
	parts[parts.length - 1].push(q);
	budget += cost;
}

// Tell the scheduled job where to pick up: anything EMSC revised after our newest record.
const newestEmsc = emsc.reduce((m, r) => Math.max(m, r.updated), 0);
const split = parts.length > 1;

// Remove parts left over from an earlier run, so no stale file gets loaded by mistake.
for (const f of readdirSync(DATA)) if (/^import(-\d+)?\.sql$/.test(f)) rmSync(join(DATA, f));

console.log('');
parts.forEach((part, i) => {
	part.sort((a, b) => a.time - b.time);
	const partLinks = part.flatMap((q) => linksByQuake.get(q.id) ?? []);
	// Single file: plain INSERT, so any surprise fails loudly. Split: the ingest Worker
	// runs between parts and may already have stored a revised old quake, so skip rows
	// that exist rather than failing the whole part.
	const insert = split ? 'INSERT OR IGNORE' : 'INSERT';
	const lines: string[] = [
		split
			? `-- Generated by scripts/import-history.ts. Part ${i + 1} of ${parts.length}; load one part per day.`
			: '-- Generated by scripts/import-history.ts. Replaces the whole catalogue.'
	];
	// Only the first file clears the catalogue; later parts add to it.
	if (i === 0) lines.push('DELETE FROM quake_sources;', 'DELETE FROM quakes;');
	for (const batch of batches(part, 200)) {
		lines.push(
			`${insert} INTO quakes (id, time, lat, lon, depth, mag, mag_type, region, author, source, rank, updated) VALUES\n` +
				batch.map(quakeRow).join(',\n') +
				';'
		);
	}
	for (const batch of batches(partLinks, 500)) {
		lines.push(
			`${insert} INTO quake_sources (source_key, quake_id) VALUES\n` +
				batch.map((l) => `(${sqlString(l.sourceKey)},${sqlString(l.quakeId)})`).join(',\n') +
				';'
		);
	}
	if (i === 0) {
		lines.push(
			`INSERT OR REPLACE INTO ingest_state (name, value) VALUES ('emsc_updated_after', ${sqlString(
				new Date(newestEmsc).toISOString()
			)});`
		);
	}

	const out = join(DATA, split ? `import-${i + 1}.sql` : 'import.sql');
	writeFileSync(out, lines.join('\n') + '\n');
	const from = new Date(part[0].time).toISOString().slice(0, 10);
	const to = new Date(part[part.length - 1].time).toISOString().slice(0, 10);
	const writes = part.reduce((sum, q) => sum + writesFor(q), 0);
	console.log(
		`Wrote ${out} (${(Bun.file(out).size / 1e6).toFixed(1)} MB): ${part.length.toLocaleString()} quakes, ${from} → ${to}, ~${writes.toLocaleString()} writes`
	);
});
