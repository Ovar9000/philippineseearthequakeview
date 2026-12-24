/** Headlines about past major quakes (static/data/news-archive.json), fetched on first use. */
import { distanceKm } from '../quakes/merge.js';
import type { Quake } from '../quakes/types.js';
import type { ArchivedQuake, Article, NewsArchive } from './types.js';

let archive: Promise<NewsArchive | null> | null = null;

export function loadArchive(): Promise<NewsArchive | null> {
	archive ??= fetch('/data/news-archive.json')
		.then((r) => (r.ok ? (r.json() as Promise<NewsArchive>) : null))
		.catch(() => {
			archive = null; // Offline: try again next time.
			return null;
		});
	return archive;
}

/** The archive starts here; older quakes have nothing in it. */
const FIRST = Date.UTC(2012, 0, 1);

export async function archivedCoverage(
	quake: Pick<Quake, 'time' | 'lat' | 'lon' | 'mag'>
): Promise<Article[]> {
	if (quake.time < FIRST || quake.mag < 4) return [];
	const file = await loadArchive();
	// Agencies differ by seconds and kilometres on the same quake, so match by closeness.
	const event = file?.events.find(
		(e) =>
			Math.abs(e.time - quake.time) < 3 * 60_000 &&
			distanceKm(e, quake) < 150 &&
			Math.abs(e.mag - quake.mag) < 1.2
	);
	return event?.articles.map((a) => ({ ...a, quakeId: null })) ?? [];
}

/** An archived quake in the shape the map uses. */
export const fromArchive = (q: ArchivedQuake): Quake => ({
	id: q.id,
	source: q.id,
	time: q.time,
	lat: q.lat,
	lon: q.lon,
	depth: q.depth,
	mag: q.mag,
	magType: '',
	region: '',
	author: 'us',
	updated: q.time
});

/** Both lists as one, newest first, each story once. */
export function mergeCoverage(a: Article[], b: Article[]): Article[] {
	const byUrl = new Map([...b, ...a].map((x) => [x.url, x]));
	return [...byUrl.values()].sort((x, y) => y.published - x.published);
}
