import type { Article } from '../news/types.js';

/** One earthquake, trimmed to what the map needs. */
export interface Quake {
	/** Our stable id for this earthquake, e.g. "usgs:us7000abcd" or "emsc:20261201_0000293". */
	id: string;
	/** Which agency record the values below come from (same format as id). */
	source: string;
	/** Origin time, epoch milliseconds (UTC). */
	time: number;
	lat: number;
	lon: number;
	/** Hypocentre depth below sea level, km (positive down). */
	depth: number;
	mag: number;
	magType: string;
	/** Place name, e.g. "MINDANAO, PHILIPPINES" (EMSC) or "12 km SE of Tandag, Philippines" (USGS). */
	region: string;
	/** Agency that authored this solution, e.g. "PIVS" (PHIVOLCS) or "us" (USGS). */
	author: string;
	/** Last time the source revised this record, epoch ms. */
	updated: number;
}

/**
 * Quakes sent "by column": one array per field instead of one object per quake.
 * Field names are written once instead of thousands of times, so the JSON is
 * roughly half the size before compression.
 */
export interface QuakeColumns {
	id: string[];
	source: string[];
	time: number[];
	lat: number[];
	lon: number[];
	depth: number[];
	mag: number[];
	magType: string[];
	region: string[];
	author: string[];
	updated: number[];
}

export interface QuakeFeed {
	/** When this payload was built, epoch ms. */
	generated: number;
	/** Where the data came from: our database, or EMSC directly when no database is configured. */
	origin: 'database' | 'emsc';
	columns: QuakeColumns;
}

/** Days back from now, or 'all' for the full history (loaded decade by decade). */
export type TimeWindow = 1 | 7 | 30 | 365 | 'all';

/** What a quake did, where an agency measured or modelled it. */
export interface Impact {
	/** People who reported feeling it, EMSC and USGS together. */
	felt: number;
	/** Strongest shaking people reported, Modified Mercalli scale. */
	cdi: number | null;
	/** Strongest shaking in the USGS ShakeMap, Modified Mercalli scale. */
	mmi: number | null;
	/** USGS PAGER estimate of losses. */
	alert: 'green' | 'yellow' | 'orange' | 'red' | null;
	tsunami: boolean;
}

/** GET /api/event: everything we know about one quake beyond its row on the map. */
export interface EventDetail {
	/** Null when the quake isn't in the database (or there is none). */
	quake: Quake | null;
	/** USGS event id, which opens its ShakeMap and fault data. */
	usgsId: string | null;
	impact: Impact | null;
	articles: Article[];
}

/** GET /api/near: the strongest quakes around a place in the whole catalogue. */
export interface NearbyHistory {
	/** Year of the oldest quake in the catalogue, so the page says how far back this looks. */
	since: number | null;
	km: number;
	minMag: number;
	count: number;
	strongest: Quake[];
}
