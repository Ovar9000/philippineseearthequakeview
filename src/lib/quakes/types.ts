/** One earthquake, trimmed to what the map needs. */
export interface Quake {
	/** Stable event id from the source catalogue (EMSC unid). */
	id: string;
	/** Origin time, epoch milliseconds (UTC). */
	time: number;
	lat: number;
	lon: number;
	/** Hypocentre depth below sea level, km (positive down). */
	depth: number;
	mag: number;
	magType: string;
	/** Flynn-Engdahl region name, e.g. "MINDANAO, PHILIPPINES". */
	region: string;
	/** Agency that authored this solution, e.g. "PIVS" (PHIVOLCS). */
	author: string;
	/** Last time the source revised this event, epoch ms. */
	updated: number;
}

export interface QuakeFeed {
	/** When this payload was built, epoch ms. */
	generated: number;
	days: number;
	quakes: Quake[];
}

export type TimeWindow = 1 | 7 | 30 | 365;

export type MapView = 'map' | 'depth';
