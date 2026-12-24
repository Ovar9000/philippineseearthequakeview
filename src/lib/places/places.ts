/**
 * Philippine places: naming where a quake struck, and finding place names in text.
 *
 * EMSC calls most local quakes just "MINDANAO, PHILIPPINES". PHIVOLCS describes them as
 * "18 km S 45° W of Glan (Sarangani)", which is far more useful. We have the coordinates of
 * every municipality, so we can work out the same description ourselves.
 */
import { distanceKm } from '../quakes/merge.js';
import data from './places.json' with { type: 'json' };

export type PlaceKind = 'province' | 'city' | 'municipality' | 'region';

export interface Place {
	name: string;
	kind: PlaceKind;
	lat: number;
	lon: number;
	/** Population in thousands (0 when unknown). */
	pop: number;
	province: string;
	/** Roughly how far the place reaches from its centre, km. */
	radius: number;
}

type Row = [string, 'p' | 'c' | 'm', number, number, number, string];
const KIND = { p: 'province', c: 'city', m: 'municipality' } as const;
const RADIUS = { p: 55, c: 15, m: 12 } as const;

export const PLACES: Place[] = (data as Row[]).map(([name, k, lon, lat, pop, province]) => ({
	name,
	kind: KIND[k],
	lat,
	lon,
	pop,
	province,
	radius: RADIUS[k]
}));
const TOWNS = PLACES.filter((p) => p.kind !== 'province');

/** Island groups and regions the news uses, with a rough centre and reach. */
const REGIONS: [string, number, number, number][] = [
	['Mindanao', 125, 7.4, 330],
	['Luzon', 121, 16, 400],
	['Visayas', 123.6, 10.9, 260],
	['Metro Manila', 121.03, 14.58, 25],
	['Soccsksargen', 124.8, 6.3, 120],
	['Davao', 125.8, 6.9, 130],
	['Caraga', 125.9, 9, 140],
	['Bicol', 123.5, 13.4, 150],
	['Ilocos', 120.6, 17.4, 120],
	['Cordillera', 121, 17.2, 100],
	['Negros', 123, 10, 110],
	['Panay', 122.5, 11.2, 90],
	['Mindoro', 121.1, 13, 80],
	['Zamboanga', 122.4, 7.3, 130],
	['Surigao', 125.9, 9.1, 100],
	['Agusan', 125.7, 8.7, 90],
	['Maguindanao', 124.4, 7, 70],
	['Balut Island', 125.38, 5.4, 25],
	['Siargao', 126.05, 9.87, 25],
	['Polillo', 121.93, 14.8, 30],
	['Boracay', 121.92, 11.97, 8],
	['Bantayan', 123.73, 11.2, 12]
];
export const REGION_PLACES: Place[] = REGIONS.map(([name, lon, lat, radius]) => ({
	name,
	kind: 'region',
	lat,
	lon,
	pop: 0,
	province: '',
	radius
}));

/** Lower case, no accents, single spaces: "Biñan City" → "binan city". */
export function normalise(s: string): string {
	return s
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const COMPASS_WORDS: Record<string, string> = {
	N: 'north',
	NE: 'northeast',
	E: 'east',
	SE: 'southeast',
	S: 'south',
	SW: 'southwest',
	W: 'west',
	NW: 'northwest'
};

/** Compass direction from `a` to `b`, to the nearest of eight points. */
export function compass(a: { lat: number; lon: number }, b: { lat: number; lon: number }): string {
	const dx = (b.lon - a.lon) * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
	const deg = (Math.atan2(dx, b.lat - a.lat) * 180) / Math.PI;
	return COMPASS[Math.round((deg + 360) / 45) % 8];
}

export interface NearPlace {
	place: Place;
	km: number;
	dir: string;
}

/** The nearest city or municipality centre. */
export function nearestTown(at: { lat: number; lon: number }): NearPlace {
	let place = TOWNS[0];
	let km = Infinity;
	for (const p of TOWNS) {
		// Skip anything clearly further away before doing the trigonometry.
		if (Math.abs(p.lat - at.lat) * 111 > km) continue;
		const d = distanceKm(p, at);
		if (d < km) {
			km = d;
			place = p;
		}
	}
	return { place, km, dir: compass(place, at) };
}

/** Beyond this, "340 km NW of…" says less than the agency's own region name. */
const NEAR_LIMIT_KM = 250;

const label = (p: Place) =>
	p.province && p.province !== p.name ? `${p.name}, ${p.province}` : p.name;

/** "18 km southwest of Glan, Sarangani", or null when no Philippine town is near. */
export function describeLocation(at: { lat: number; lon: number }): string | null {
	const { place, km, dir } = nearestTown(at);
	if (km > NEAR_LIMIT_KM) return null;
	if (km < 3) return `At ${label(place)}`;
	return `${Math.round(km)} km ${COMPASS_WORDS[dir]} of ${label(place)}`;
}

/** The biggest cities within reach, nearest first: used for the shaking estimate. */
export function citiesAround(
	at: { lat: number; lon: number },
	maxKm: number,
	limit: number
): NearPlace[] {
	const near = TOWNS.filter((p) => p.kind === 'city')
		.map((place) => ({ place, km: distanceKm(place, at), dir: compass(place, at) }))
		.filter((n) => n.km <= maxKm);
	// Prefer the nearest, but let a big city further out beat a small one close by.
	return near
		.sort((a, b) => a.km / Math.sqrt(a.place.pop + 50) - b.km / Math.sqrt(b.place.pop + 50))
		.slice(0, limit)
		.sort((a, b) => a.km - b.km);
}

const SEARCHABLE = [...PLACES, ...REGION_PLACES].map((place) => ({
	place,
	key: normalise(place.name)
}));
const KIND_ORDER: Record<PlaceKind, number> = { region: 0, province: 1, city: 2, municipality: 3 };

/** Places whose name starts with the query (then those containing it), bigger ones first. */
export function searchPlaces(query: string, limit = 7): Place[] {
	const q = normalise(query);
	if (q.length < 2) return [];
	return SEARCHABLE.map(({ place, key }) => ({
		place,
		score: key === q ? 0 : key.startsWith(q) ? 1 : key.includes(` ${q}`) ? 2 : 9
	}))
		.filter((r) => r.score < 9)
		.sort(
			(a, b) =>
				a.score - b.score ||
				KIND_ORDER[a.place.kind] - KIND_ORDER[b.place.kind] ||
				b.place.pop - a.place.pop
		)
		.slice(0, limit)
		.map((r) => r.place);
}
