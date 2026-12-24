/**
 * Builds static/data/news-archive.json: what Philippine newsrooms reported about the major
 * earthquakes since 2012, so that opening an old quake shows its coverage too.
 *
 * RSS feeds only reach back a few weeks. But several outlets run WordPress, whose public
 * API can list posts between two dates, so we ask each of them about the days after every
 * big quake and match the headlines exactly like the live job does (src/lib/news/match.ts).
 *
 *   bun scripts/build-news-archive.ts            # reuse cached answers
 *   bun scripts/build-news-archive.ts --refresh  # ask again
 *
 * Takes a few minutes the first time: each outlet gets one request at a time, with a pause.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchUsgs } from '../src/lib/sources/usgs.js';
import { cleanTitle, cleanUrl, READER } from '../src/lib/news/feed.js';
import { matchArticle, readHeadline } from '../src/lib/news/match.js';
import { OUTLETS, type Outlet } from '../src/lib/news/outlets.js';
import type { Article, NewsArchive } from '../src/lib/news/types.js';
import type { NotableFile } from '../src/lib/quakes/notable.js';

const ROOT = join(import.meta.dir, '..');
const CACHE = join(ROOT, 'data', 'cache', 'news');
const OUT = join(ROOT, 'static', 'data', 'news-archive.json');
const refresh = process.argv.includes('--refresh');
mkdirSync(CACHE, { recursive: true });

const DAY = 86_400_000;
const START = '2012-01-01';
/** The live job takes over from here; it already collects everything newer. */
const END = Date.now() - 30 * DAY;
const PAUSE_MS = 700;
const MAX_PAGES = 3;
const PER_PAGE = 100;
const PER_QUAKE = 12;

interface Window {
	from: number;
	to: number;
}

/** Days worth asking about: longer after bigger quakes. Overlapping ones are joined. */
function windowsFor(quakes: { time: number; mag: number }[]): Window[] {
	const out: Window[] = [];
	for (const q of [...quakes].sort((a, b) => a.time - b.time)) {
		const w = { from: q.time, to: q.time + (q.mag >= 7 ? 21 : 5) * DAY };
		const last = out.at(-1);
		if (last && w.from <= last.to) last.to = Math.max(last.to, w.to);
		else out.push(w);
	}
	return out;
}

interface Post {
	date_gmt: string;
	link: string;
	title: { rendered: string };
}

async function ask(outlet: Outlet, word: string, w: Window, page: number): Promise<Post[]> {
	const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19);
	const file = join(CACHE, `${outlet.id}-${word}-${iso(w.from).slice(0, 10)}-${page}.json`);
	if (!refresh && existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
	const params = new URLSearchParams({
		search: word,
		after: iso(w.from),
		before: iso(w.to),
		per_page: String(PER_PAGE),
		page: String(page),
		order: 'asc',
		_fields: 'date_gmt,link,title'
	});
	await Bun.sleep(PAUSE_MS);
	const res = await fetch(`${outlet.wp}/wp-json/wp/v2/posts?${params}`, {
		headers: { 'user-agent': READER, accept: 'application/json' },
		signal: AbortSignal.timeout(20_000)
	});
	// WordPress answers 400 when asked for a page past the last one.
	const posts = res.status === 400 ? [] : res.ok ? ((await res.json()) as Post[]) : null;
	if (!posts) throw new Error(`${res.status}`);
	writeFileSync(file, JSON.stringify(posts));
	return posts;
}

/** Filipino-language newsrooms write "lindol"; the others "earthquake" or "quake". */
const words = (o: Outlet) =>
	['bombo', 'rmn', 'brigada'].includes(o.id) ? ['lindol', 'earthquake'] : ['quake'];

async function collect(
	outlet: Outlet,
	windows: Window[]
): Promise<Omit<Article, 'kind' | 'quakeId'>[]> {
	const found = new Map<string, Omit<Article, 'kind' | 'quakeId'>>();
	let failures = 0;
	for (const w of windows)
		for (const word of words(outlet))
			for (let page = 1; page <= MAX_PAGES; page++) {
				let posts: Post[];
				try {
					posts = await ask(outlet, word, w, page);
				} catch {
					// Skip this window; give up on the outlet if it clearly doesn't want us.
					if (++failures > 8) {
						console.warn(`${outlet.id}: stopped after repeated errors`);
						return [...found.values()];
					}
					break;
				}
				for (const p of posts) {
					const url = cleanUrl(p.link);
					const title = cleanTitle(p.title?.rendered ?? '').slice(0, 300);
					if (!url || !title) continue;
					found.set(url, {
						url,
						title,
						outlet: outlet.id,
						published: Date.parse(`${p.date_gmt}Z`)
					});
				}
				if (posts.length < PER_PAGE) break;
			}
	console.log(`${outlet.id}: ${found.size} posts, ${failures} failed requests`);
	return [...found.values()];
}

/**
 * A balanced dozen: outlets take turns, so no single one fills the list, and each outlet
 * alternates between its first reports and its latest word on what the quake did.
 */
function choose(articles: Article[]): Article[] {
	const seen = new Set<string>();
	const byOutlet = new Map<string, Article[]>();
	for (const a of [...articles].sort((x, y) => x.published - y.published)) {
		const key = a.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
		if (seen.has(key)) continue;
		seen.add(key);
		byOutlet.set(a.outlet, [...(byOutlet.get(a.outlet) ?? []), a]);
	}
	const queues = [...byOutlet.values()].map((list) => {
		const first = list.filter((a) => a.kind === 'report');
		const latest = list.filter((a) => a.kind === 'aftermath').reverse();
		const mixed: Article[] = [];
		while (first.length > 0 || latest.length > 0) {
			if (first.length > 0) mixed.push(first.shift()!);
			if (latest.length > 0) mixed.push(latest.shift()!);
		}
		return mixed;
	});
	const chosen: Article[] = [];
	for (let round = 0; chosen.length < PER_QUAKE; round++) {
		const turn = queues.filter((q) => q[round]);
		if (turn.length === 0) break;
		for (const q of turn) if (chosen.length < PER_QUAKE) chosen.push(q[round]);
	}
	return chosen.sort((x, y) => x.published - y.published);
}

const quakes = (
	await fetchUsgs({ start: START, end: new Date(END).toISOString().slice(0, 10) })
).map((r) => ({
	id: r.sourceKey,
	time: r.time,
	lat: r.lat,
	lon: r.lon,
	mag: r.mag,
	depth: r.depth
}));
const notable = JSON.parse(
	readFileSync(join(ROOT, 'static', 'data', 'notable.json'), 'utf8')
) as NotableFile;
const important = [
	...quakes.filter((q) => q.mag >= 6),
	...notable.events
		.filter((e) => e.time >= Date.parse(START) && e.time < END)
		.map((e) => ({ time: e.time, mag: e.mag ?? 6 }))
];
const windows = windowsFor(important);
console.log(`${quakes.length} quakes, ${important.length} important, ${windows.length} windows`);

const posts = (
	await Promise.all(OUTLETS.filter((o) => o.wp).map((o) => collect(o, windows)))
).flat();

const byQuake = new Map<string, Article[]>();
for (const post of posts) {
	const clues = readHeadline(post.title);
	const match = clues.relevant ? matchArticle(post, quakes, clues) : null;
	if (!match) continue;
	const list = byQuake.get(match.quakeId) ?? [];
	list.push({ ...post, ...match });
	byQuake.set(match.quakeId, list);
}

const archive: NewsArchive = {
	generated: Date.now(),
	events: quakes
		.filter((q) => byQuake.has(q.id))
		.map((q) => ({
			id: q.id,
			time: Math.round(q.time / 60_000) * 60_000,
			lat: +q.lat.toFixed(2),
			lon: +q.lon.toFixed(2),
			depth: Math.round(q.depth),
			mag: q.mag,
			articles: choose(byQuake.get(q.id)!).map(({ quakeId: _, ...a }) => a)
		}))
};
writeFileSync(OUT, JSON.stringify(archive));
const kept = archive.events.reduce((n, e) => n + e.articles.length, 0);
console.log(
	`${posts.length} posts, ${kept} headlines kept for ${archive.events.length} quakes, ` +
		`${(readFileSync(OUT).length / 1024).toFixed(0)} KB`
);
