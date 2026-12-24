/**
 * Reading and writing version 2's tables in D1: news articles and quake impact.
 * Used by the site (reads) and the ingest Worker (reads + writes).
 * Relative imports only, so the Worker bundle can use this file too.
 */
import { coverageDays, type Candidate } from '../news/match.js';
import type { Article, ArticleKind } from '../news/types.js';
import type { EventDetail } from '../quakes/types.js';
import type { FeltCount } from '../sources/emsc.js';
import type { UsgsImpact } from '../sources/usgs.js';
import { quakesById } from './store.js';

const DAY_MS = 86_400_000;
/** D1 allows at most 100 bound parameters per statement. */
const MAX_PARAMS = 100;

interface ArticleRow {
	url: string;
	title: string;
	outlet: string;
	published: number;
	kind: ArticleKind;
	quake_id: string | null;
}

const toArticle = (r: ArticleRow): Article => ({
	url: r.url,
	title: r.title,
	outlet: r.outlet,
	published: r.published,
	kind: r.kind,
	quakeId: r.quake_id
});

const ARTICLE = 'url, title, outlet, published, kind, quake_id';

export async function recentArticles(
	db: D1Database,
	since: number,
	limit: number
): Promise<Article[]> {
	const { results } = await db
		.prepare(
			`SELECT ${ARTICLE} FROM articles WHERE published >= ?1 ORDER BY published DESC LIMIT ?2`
		)
		.bind(since, limit)
		.all<ArticleRow>();
	return results.map(toArticle);
}

/** Quakes the most people reported feeling since `since`. */
export async function mostFelt(
	db: D1Database,
	since: number,
	limit: number
): Promise<{ quakeId: string; felt: number }[]> {
	const { results } = await db
		.prepare(
			`SELECT q.id AS quakeId, COALESCE(i.felt_emsc, 0) + COALESCE(i.felt_usgs, 0) AS felt
			 FROM quakes q JOIN quake_impact i ON i.quake_id = q.id
			 WHERE q.time >= ?1 AND felt > 0 ORDER BY felt DESC LIMIT ?2`
		)
		.bind(since, limit)
		.all<{ quakeId: string; felt: number }>();
	return results;
}

/** Everything version 2 knows about one quake. */
export async function eventDetail(db: D1Database, id: string): Promise<EventDetail> {
	// Links may use any agency's id for the quake; find the one we file it under.
	const filed = await db
		.prepare(`SELECT quake_id FROM quake_sources WHERE source_key = ?1`)
		.bind(id)
		.first<{ quake_id: string }>();
	const quakeId = filed?.quake_id ?? id;
	const [quake, [sources, impact, articles]] = await Promise.all([
		quakesById(db, [quakeId]),
		db.batch([
			db
				.prepare(
					`SELECT source_key FROM quake_sources WHERE quake_id = ?1 AND source_key LIKE 'usgs:%' LIMIT 1`
				)
				.bind(quakeId),
			db
				.prepare(
					`SELECT felt_emsc, felt_usgs, cdi, mmi, alert, tsunami FROM quake_impact WHERE quake_id = ?1`
				)
				.bind(quakeId),
			db
				.prepare(
					`SELECT ${ARTICLE} FROM articles WHERE quake_id = ?1 ORDER BY published DESC LIMIT 60`
				)
				.bind(quakeId)
		])
	]);
	const key = (sources.results[0] as { source_key: string } | undefined)?.source_key;
	const row = impact.results[0] as
		| {
				felt_emsc: number | null;
				felt_usgs: number | null;
				cdi: number | null;
				mmi: number | null;
				alert: NonNullable<EventDetail['impact']>['alert'];
				tsunami: number;
		  }
		| undefined;
	return {
		quake: quake[0] ?? null,
		usgsId: key ? key.slice('usgs:'.length) : null,
		impact: row
			? {
					felt: (row.felt_emsc ?? 0) + (row.felt_usgs ?? 0),
					cdi: row.cdi,
					mmi: row.mmi,
					alert: row.alert,
					tsunami: row.tsunami === 1
				}
			: null,
		articles: (articles.results as ArticleRow[]).map(toArticle)
	};
}

// --- Used by the ingest Worker --------------------------------------------------

/** A story still without a quake after this long won't gain one: the quakes are all in by then. */
const SETTLED_MS = 3 * DAY_MS;

/** Which of these stories need no more work: already linked to a quake, or past linking. */
export async function settledUrls(
	db: D1Database,
	urls: string[],
	now: number
): Promise<Set<string>> {
	const settled = new Set<string>();
	if (urls.length === 0) return settled;
	const statements = [];
	const room = MAX_PARAMS - 1;
	for (let i = 0; i < urls.length; i += room) {
		const part = urls.slice(i, i + room);
		statements.push(
			db
				.prepare(
					`SELECT url FROM articles WHERE (quake_id IS NOT NULL OR published < ?)
					 AND url IN (${part.map(() => '?').join(',')})`
				)
				.bind(now - SETTLED_MS, ...part)
		);
	}
	for (const { results } of await db.batch<{ url: string }>(statements))
		for (const r of results) settled.add(r.url);
	return settled;
}

/**
 * Quakes that stories published since `oldest` could be about: any felt quake from that
 * time, and big ones from long before it, which stay in the news for months.
 */
export async function newsCandidates(db: D1Database, oldest: number): Promise<Candidate[]> {
	const { results } = await db
		.prepare(
			`SELECT id, time, lat, lon, mag, depth FROM quakes
			 WHERE time >= ?1 AND (mag >= 5.5 OR (mag >= 3 AND time >= ?2))`
		)
		.bind(oldest - coverageDays(9) * DAY_MS, oldest - SETTLED_MS)
		.all<Candidate>();
	return results;
}

/** Save stories. A link to a quake, once made, is only ever replaced by a newer link. */
export async function saveArticles(db: D1Database, articles: Article[]): Promise<void> {
	if (articles.length === 0) return;
	const upsert = db.prepare(
		`INSERT INTO articles (${ARTICLE}) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
		 ON CONFLICT (url) DO UPDATE SET
			title = excluded.title,
			kind = CASE WHEN excluded.quake_id IS NULL THEN kind ELSE excluded.kind END,
			quake_id = COALESCE(excluded.quake_id, quake_id)
		 WHERE excluded.title <> title
			OR (excluded.quake_id IS NOT NULL AND excluded.quake_id IS NOT quake_id)`
	);
	await db.batch(
		articles.map((a) => upsert.bind(a.url, a.title, a.outlet, a.published, a.kind, a.quakeId))
	);
}

/**
 * Impact arrives keyed by the agency's own id, so let the database find the quake it
 * belongs to. A record we haven't linked yet simply matches nothing.
 */
export async function saveImpact(
	db: D1Database,
	usgs: UsgsImpact[],
	emsc: FeltCount[]
): Promise<void> {
	const fromUsgs = db.prepare(
		`INSERT INTO quake_impact (quake_id, felt_usgs, cdi, mmi, alert, tsunami)
		 SELECT quake_id, ?2, ?3, ?4, ?5, ?6 FROM quake_sources WHERE source_key = ?1
		 ON CONFLICT (quake_id) DO UPDATE SET
			felt_usgs = excluded.felt_usgs, cdi = excluded.cdi, mmi = excluded.mmi,
			alert = excluded.alert, tsunami = excluded.tsunami`
	);
	const fromEmsc = db.prepare(
		`INSERT INTO quake_impact (quake_id, felt_emsc)
		 SELECT quake_id, ?2 FROM quake_sources WHERE source_key = ?1
		 ON CONFLICT (quake_id) DO UPDATE SET felt_emsc = excluded.felt_emsc
		 WHERE felt_emsc IS NOT excluded.felt_emsc`
	);
	const statements = [
		...usgs.map((i) =>
			fromUsgs.bind(i.sourceKey, i.felt, i.cdi, i.mmi, i.alert, i.tsunami ? 1 : 0)
		),
		...emsc.map((f) => fromEmsc.bind(f.sourceKey, f.felt))
	];
	if (statements.length > 0) await db.batch(statements);
}
