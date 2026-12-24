/// <reference types="bun" />
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { archivedCoverage, mergeCoverage } from './archive.js';
import { fetchQuake } from '../quakes/event.js';
import type { Article, NewsArchive } from './types.js';

const file = readFileSync(
	new URL('../../../static/data/news-archive.json', import.meta.url),
	'utf8'
);
const { events } = JSON.parse(file) as NewsArchive;
const biggest = events.reduce((a, b) => (b.mag > a.mag ? b : a));

// The page fetches two things; here the archive is the real file and the database knows nothing.
const realFetch = globalThis.fetch;
beforeAll(() => {
	globalThis.fetch = (async (url: string) =>
		url === '/data/news-archive.json'
			? new Response(file)
			: Response.json({ quake: null, usgsId: null, impact: null, articles: [] })) as typeof fetch;
});
afterAll(() => {
	globalThis.fetch = realFetch;
});

test('finds coverage though another agency timed and placed the quake a little differently', async () => {
	const other = {
		...biggest,
		time: biggest.time + 9_000,
		lat: biggest.lat + 0.2,
		mag: biggest.mag - 0.3
	};
	expect((await archivedCoverage(other)).length).toBe(biggest.articles.length);
	// The same spot a day later is an aftershock, which has its own news or none.
	expect(await archivedCoverage({ ...biggest, time: biggest.time + 86_400_000 })).toEqual([]);
});

test('a shared link to a major quake works even if the database lacks it', async () => {
	expect((await fetchQuake(biggest.id))?.mag).toBe(biggest.mag);
	expect(await fetchQuake('usgs:nosuchquake')).toBeNull();
});

test('merged coverage lists each story once, newest first', () => {
	const story = (url: string, published: number) => ({ url, published }) as Article;
	const merged = mergeCoverage([story('a', 1), story('b', 3)], [story('a', 1), story('c', 2)]);
	expect(merged.map((s) => s.url)).toEqual(['b', 'c', 'a']);
});
