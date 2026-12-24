/**
 * Where the site's news comes from.
 *
 * Normally: the articles the ingest Worker has collected in D1.
 * Fallback: a few outlets' feeds read on the spot, when there is no database yet or the
 * Worker has not run. Same idea as feed.ts, so the project works at every stage of setup.
 */
import { mostFelt, recentArticles } from './coverage.js';
import { recentQuakes } from './feed.js';
import { quakesById } from './store.js';
import { summarise } from '../news/activity.js';
import { fetchOutlet } from '../news/feed.js';
import { matchArticle, readHeadline, worthKeeping } from '../news/match.js';
import { outletById } from '../news/outlets.js';
import type { Article, NewsFeed } from '../news/types.js';
import type { Quake } from '../quakes/types.js';

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 30;
const MAX_ARTICLES = 200;
/** National and local outlets whose feeds are mostly about earthquakes already. */
const LIVE_OUTLETS = ['inquirer', 'bombo', 'mindanews', 'cdn'];

export async function newsFeed(
	db: D1Database | undefined,
	fetchFn: typeof fetch
): Promise<NewsFeed> {
	const now = Date.now();
	const [{ quakes }, stored] = await Promise.all([
		recentQuakes(db, WINDOW_DAYS, fetchFn),
		db ? fromDatabase(db, now) : null
	]);
	const articles = stored?.articles ?? (await readFeeds(quakes, now, fetchFn));

	// Stories can be about a quake from months ago, which the last 30 days don't include.
	const known = new Map(quakes.map((q) => [q.id, q]));
	const wanted = [...new Set(articles.flatMap((a) => a.quakeId ?? []))];
	const older = wanted.filter((id) => !known.has(id)).slice(0, 100);
	if (db) for (const q of await quakesById(db, older).catch(() => [])) known.set(q.id, q);

	return {
		generated: now,
		origin: stored ? 'database' : 'live',
		articles,
		quakes: wanted.flatMap((id) => known.get(id) ?? []),
		activity: summarise(quakes, stored?.felt ?? [], now)
	};
}

async function fromDatabase(db: D1Database, now: number) {
	try {
		const [articles, felt] = await Promise.all([
			recentArticles(db, now - WINDOW_DAYS * DAY_MS, MAX_ARTICLES),
			mostFelt(db, now - 7 * DAY_MS, 20)
		]);
		return articles.length > 0 ? { articles, felt } : null;
	} catch (err) {
		console.warn('News tables unavailable, reading feeds directly:', (err as Error).message);
		return null;
	}
}

async function readFeeds(quakes: Quake[], now: number, fetchFn: typeof fetch): Promise<Article[]> {
	const feeds = await Promise.all(
		LIVE_OUTLETS.map((id) => fetchOutlet(outletById(id)!, fetchFn).catch(() => []))
	);
	return feeds
		.flat()
		.filter((item) => item.published > now - WINDOW_DAYS * DAY_MS)
		.flatMap((item): Article[] => {
			const clues = readHeadline(item.title);
			if (!clues.relevant) return [];
			const match = matchArticle(item, quakes, clues);
			if (!worthKeeping(clues, match)) return [];
			return [{ ...item, kind: match?.kind ?? 'general', quakeId: match?.quakeId ?? null }];
		})
		.sort((a, b) => b.published - a.published)
		.slice(0, MAX_ARTICLES);
}
