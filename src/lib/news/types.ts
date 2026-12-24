import type { Quake } from '../quakes/types.js';

/** How an article relates to its earthquake. */
export type ArticleKind =
	/** Reports the quake itself, within a few days of it. */
	| 'report'
	/** Damage, relief, recovery: published after the event. */
	| 'aftermath'
	/** About earthquakes, but not clearly about one in the catalogue. */
	| 'general';

/** One news story. We keep the headline and the link only; the story stays on the outlet's site. */
export interface Article {
	url: string;
	title: string;
	/** Outlet id, see outlets.ts. */
	outlet: string;
	/** Publication time, epoch ms. */
	published: number;
	kind: ArticleKind;
	quakeId: string | null;
}

/** What has been going on, worked out from the last 30 days of the catalogue. */
export interface Activity {
	/** Quakes in the last 24 hours, and in the last 7 days. */
	day: number;
	week: number;
	/** Quakes in an ordinary week: the average of the three weeks before this one. */
	usualWeek: number;
	strongestDay: Quake | null;
	strongestWeek: Quake | null;
	/** The quake most people reported feeling this week. */
	mostFelt: { quake: Quake; felt: number } | null;
}

/** GET /api/news */
export interface NewsFeed {
	generated: number;
	origin: 'database' | 'live';
	articles: Article[];
	/** The quakes those articles are about. */
	quakes: Quake[];
	activity: Activity;
}

/** `id` is USGS's; our own catalogue may know the quake by another, so match by closeness. */
export interface ArchivedQuake {
	id: string;
	/** Origin time rounded to the minute, epoch ms. */
	time: number;
	lat: number;
	lon: number;
	depth: number;
	mag: number;
	articles: Omit<Article, 'quakeId'>[];
}

/** Coverage of past major quakes, collected once by scripts/build-news-archive.ts. */
export interface NewsArchive {
	generated: number;
	events: ArchivedQuake[];
}
