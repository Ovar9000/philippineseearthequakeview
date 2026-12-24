/**
 * Scheduled ingest Worker: keeps the D1 catalogue up to date.
 *
 * Cloudflare runs `scheduled` on the cron in wrangler.ingest.jsonc (every 10 minutes).
 * Each run:
 *   1. asks EMSC for every Philippine event created *or revised* since the last run
 *      (FDSN's `updatedafter`) and merges them into the catalogue,
 *   2. does the same with USGS, which also brings intensity, loss estimates and felt reports,
 *   3. collects felt reports from EMSC,
 *   4. reads a third of the news outlets and links headlines to quakes.
 *
 * The steps fail separately: if a newspaper's site is down, the quakes still arrive.
 *
 * Why a separate Worker? SvelteKit's Cloudflare adapter only exports a `fetch`
 * handler for the site. Keeping ingest apart also means a slow upstream never
 * affects page loads.
 *
 * Try it locally:
 *   bun run ingest:dev      (then open http://localhost:8788/__scheduled)
 */
import { fetchEmsc, fetchEmscFelt, fdsnTime } from '../lib/sources/emsc.js';
import { fetchUsgsRaw, parseUsgs, parseUsgsImpact } from '../lib/sources/usgs.js';
import { MATCH_SECONDS, mergeRecords, type SourceRecord } from '../lib/quakes/merge.js';
import { getState, loadForMerge, saveMerge, setState } from '../lib/server/store.js';
import { newsCandidates, saveArticles, saveImpact, settledUrls } from '../lib/server/coverage.js';
import { OUTLETS } from '../lib/news/outlets.js';
import { fetchOutlet } from '../lib/news/feed.js';
import { matchArticle, readHeadline, worthKeeping } from '../lib/news/match.js';

const DAY_MS = 86_400_000;
const CURSOR = { emsc: 'emsc_updated_after', usgs: 'usgs_updated_after' } as const;
/** Re-read a little before the cursor, in case an agency published late. Merging makes this safe. */
const OVERLAP_MS = 10 * 60_000;
/** First run without a saved position: look back this far. */
const FIRST_RUN_MS = { emsc: 2 * DAY_MS, usgs: 30 * DAY_MS };
/**
 * Outlets are read in turns, a third of them per run, so each is read every 30 minutes.
 * That is gentle on their sites and keeps each run inside the free plan's CPU allowance.
 */
const NEWS_TURNS = 3;
const RUN_EVERY_MS = 10 * 60_000;

async function mergeIn(db: D1Database, records: SourceRecord[]) {
	const existing = await loadForMerge(db, records, MATCH_SECONDS * 1000);
	const result = mergeRecords(existing, records);
	await saveMerge(db, result);
	return { fetched: records.length, changed: result.changed.length, linked: result.links.length };
}

async function sinceFor(db: D1Database, source: 'emsc' | 'usgs') {
	const cursor = await getState(db, CURSOR[source]);
	const from = cursor ? Date.parse(cursor) : Date.now() - FIRST_RUN_MS[source];
	return { cursor, since: fdsnTime(from - OVERLAP_MS) };
}

/**
 * Advance to the newest revision we actually saw (not the clock), so a gap in an agency's
 * publishing can't make us skip records.
 */
async function advance(
	db: D1Database,
	source: 'emsc' | 'usgs',
	cursor: string | null,
	records: SourceRecord[]
) {
	const newest = records.reduce((m, r) => Math.max(m, r.updated), 0);
	if (newest === 0) return;
	const next = new Date(newest).toISOString();
	if (next !== cursor) await setState(db, CURSOR[source], next);
}

async function ingestEmsc(db: D1Database) {
	const { cursor, since } = await sinceFor(db, 'emsc');
	const records = await fetchEmsc({ updatedAfter: since, limit: 5000 });
	const summary = await mergeIn(db, records);
	await advance(db, 'emsc', cursor, records);
	return summary;
}

async function ingestUsgs(db: D1Database) {
	const { cursor, since } = await sinceFor(db, 'usgs');
	const body = await fetchUsgsRaw({ start: '1900-01-01', updatedAfter: since });
	const records = parseUsgs(body);
	const summary = await mergeIn(db, records);
	const impact = parseUsgsImpact(body);
	await saveImpact(db, impact, []);
	await advance(db, 'usgs', cursor, records);
	return { ...summary, impact: impact.length };
}

async function ingestFelt(db: D1Database) {
	const felt = await fetchEmscFelt(40);
	await saveImpact(db, [], felt);
	return { quakes: felt.length };
}

export async function ingestNews(db: D1Database, now: number, turn: number | null) {
	const outlets = OUTLETS.filter((_, i) => turn === null || i % NEWS_TURNS === turn);
	const results = await Promise.allSettled(outlets.map((o) => fetchOutlet(o)));
	const failed = outlets.filter((_, i) => results[i].status === 'rejected').map((o) => o.id);
	const items = results
		.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
		.map((item) => ({ ...item, clues: readHeadline(item.title) }))
		.filter((item) => item.clues.relevant && item.published > now - 240 * DAY_MS);

	// Most stories in a feed were there last time. Only work on the unsettled ones.
	const done = await settledUrls(
		db,
		items.map((i) => i.url),
		now
	);
	const fresh = items.filter((i) => !done.has(i.url));
	if (fresh.length === 0) return { read: items.length, saved: 0, linked: 0, failed };

	const quakes = await newsCandidates(db, Math.min(...fresh.map((i) => i.published)));
	const articles = fresh.flatMap(({ clues, ...item }) => {
		const match = matchArticle(item, quakes, clues);
		if (!worthKeeping(clues, match)) return [];
		return [
			{ ...item, kind: match?.kind ?? ('general' as const), quakeId: match?.quakeId ?? null }
		];
	});
	await saveArticles(db, articles);
	return {
		read: items.length,
		saved: articles.length,
		linked: articles.filter((a) => a.quakeId).length,
		failed
	};
}

export async function runIngest(env: Env, now = Date.now()) {
	const db = env.DB;
	const summary: Record<string, unknown> = {};
	const errors: string[] = [];
	const step = async (name: string, run: () => Promise<unknown>) => {
		try {
			summary[name] = await run();
		} catch (err) {
			errors.push(`${name}: ${(err as Error).message}`);
		}
	};
	// In order: news and impact link to quakes that the first two steps save.
	await step('emsc', () => ingestEmsc(db));
	await step('usgs', () => ingestUsgs(db));
	await step('felt', () => ingestFelt(db));
	await step('news', () => ingestNews(db, now, Math.floor(now / RUN_EVERY_MS) % NEWS_TURNS));
	return { summary, errors };
}

export default {
	async scheduled(_controller, env, ctx) {
		ctx.waitUntil(
			runIngest(env).then(({ summary, errors }) => {
				console.log('ingest', JSON.stringify(summary));
				// Marks the run as failed in Cloudflare's dashboard; the other steps are already saved.
				if (errors.length > 0) throw new Error(errors.join('; '));
			})
		);
	},

	/** Read-only status page; ingest itself only runs on the schedule. */
	async fetch(_request, env) {
		const [emsc, usgs, quakes, news] = await Promise.all([
			getState(env.DB, CURSOR.emsc),
			getState(env.DB, CURSOR.usgs),
			env.DB.prepare('SELECT COUNT(*) AS n, MAX(time) AS newest FROM quakes').first<{
				n: number;
				newest: number | null;
			}>(),
			env.DB.prepare('SELECT COUNT(*) AS n, MAX(published) AS newest FROM articles').first<{
				n: number;
				newest: number | null;
			}>()
		]);
		const iso = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : null);
		return Response.json({
			quakes: quakes?.n ?? 0,
			newestQuake: iso(quakes?.newest),
			articles: news?.n ?? 0,
			newestArticle: iso(news?.newest),
			cursors: { emsc, usgs }
		});
	}
} satisfies ExportedHandler<Env>;
