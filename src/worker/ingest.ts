/**
 * Scheduled ingest Worker: keeps the D1 catalogue up to date.
 *
 * Cloudflare runs `scheduled` on the cron in wrangler.ingest.jsonc (every 10 minutes).
 * Each run asks EMSC for every Philippine event created *or revised* since the last
 * run (FDSN's `updatedafter`), merges them into the catalogue with the same logic as
 * the history import, and remembers how far it got.
 *
 * Why a separate Worker? SvelteKit's Cloudflare adapter only exports a `fetch`
 * handler for the site. Keeping ingest apart also means a slow upstream never
 * affects page loads.
 *
 * Try it locally:
 *   bun run ingest:dev      (then open http://localhost:8788/__scheduled)
 */
import { fetchEmsc, fdsnTime } from '../lib/sources/emsc.js';
import { MATCH_SECONDS, mergeRecords } from '../lib/quakes/merge.js';
import { getState, loadForMerge, saveMerge, setState } from '../lib/server/store.js';

const CURSOR = 'emsc_updated_after';
/** Re-read a little before the cursor, in case EMSC published late. Merging makes this safe. */
const OVERLAP_MS = 10 * 60_000;
/** First run with an empty database: look back this far. */
const FIRST_RUN_MS = 2 * 86_400_000;

export interface IngestSummary {
	since: string;
	fetched: number;
	changed: number;
	linked: number;
	cursor: string;
}

export async function runIngest(env: Env): Promise<IngestSummary> {
	const cursor = await getState(env.DB, CURSOR);
	const sinceMs = (cursor ? Date.parse(cursor) : Date.now() - FIRST_RUN_MS) - OVERLAP_MS;

	const records = await fetchEmsc({ updatedAfter: fdsnTime(sinceMs), limit: 5000 });
	const existing = await loadForMerge(env.DB, records, MATCH_SECONDS * 1000);
	const result = mergeRecords(existing, records);
	await saveMerge(env.DB, result);

	// Advance the cursor to the newest revision we actually saw (not the clock),
	// so a gap in EMSC's publishing can't make us skip records.
	const newest = records.reduce((m, r) => Math.max(m, r.updated), 0);
	const next =
		newest > 0 ? new Date(newest).toISOString() : (cursor ?? new Date(sinceMs).toISOString());
	if (next !== cursor) await setState(env.DB, CURSOR, next);

	return {
		since: new Date(sinceMs).toISOString(),
		fetched: records.length,
		changed: result.changed.length,
		linked: result.links.length,
		cursor: next
	};
}

export default {
	async scheduled(_controller, env, ctx) {
		ctx.waitUntil(
			runIngest(env).then(
				(s) => console.log('ingest ok', JSON.stringify(s)),
				(err) => {
					console.error('ingest failed', err);
					throw err; // marks the cron run as failed in Cloudflare's dashboard
				}
			)
		);
	},

	/** Read-only status page; ingest itself only runs on the schedule. */
	async fetch(_request, env) {
		const [cursor, count] = await Promise.all([
			getState(env.DB, CURSOR),
			env.DB.prepare('SELECT COUNT(*) AS n, MAX(time) AS newest FROM quakes').first<{
				n: number;
				newest: number | null;
			}>()
		]);
		return Response.json({
			quakes: count?.n ?? 0,
			newestQuake: count?.newest ? new Date(count.newest).toISOString() : null,
			cursor
		});
	}
} satisfies ExportedHandler<Env>;
