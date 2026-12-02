/**
 * Cross-sections: slice the Earth along a line and look at it from the side.
 *
 * Seismologists draw a line A→B on the map, take every quake within some
 * distance of that line (the "swath"), and plot it by
 *   x = how far along the line it is (km from A)
 *   y = how deep it is (km)
 * Across a subduction zone this reveals the sinking plate as a slanted band of quakes.
 */
import type { Quake } from './types.js';

export type LonLat = [lon: number, lat: number];

export interface Section {
	id: string;
	name: string;
	/** One or two sentences a learner can read next to the chart. */
	description: string;
	a: LonLat;
	b: LonLat;
	/** Quakes up to this far either side of the line are included. */
	halfWidthKm: number;
}

export interface SectionPoint {
	quake: Quake;
	/** Distance along the line from A, km. */
	along: number;
	/** Signed distance from the line, km (positive = left of A→B). */
	offset: number;
}

/** km per degree of latitude (close enough everywhere for this purpose). */
const KM_PER_DEG_LAT = 110.57;
/** km per degree of longitude at the equator; shrinks with cos(latitude). */
const KM_PER_DEG_LON = 111.32;

/**
 * Project lon/lat into a flat x/y grid in km, centred on `origin`.
 * This "local equirectangular" approximation is accurate to well under 1%
 * over a few hundred km near the equator, which is plenty for a chart.
 */
function toKm([lon, lat]: LonLat, origin: LonLat, cosLat: number): [number, number] {
	return [(lon - origin[0]) * KM_PER_DEG_LON * cosLat, (lat - origin[1]) * KM_PER_DEG_LAT];
}

export function sectionLengthKm(s: Pick<Section, 'a' | 'b'>): number {
	const mid: LonLat = [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2];
	const cosLat = Math.cos((mid[1] * Math.PI) / 180);
	const [bx, by] = toKm(s.b, s.a, cosLat);
	return Math.hypot(bx, by);
}

/** Quakes inside the swath, with their position along the line. Sorted A→B. */
export function projectOntoSection(quakes: Quake[], s: Section): SectionPoint[] {
	const midLat = (s.a[1] + s.b[1]) / 2;
	const cosLat = Math.cos((midLat * Math.PI) / 180);

	// Unit vector pointing from A to B, in km space.
	const [bx, by] = toKm(s.b, s.a, cosLat);
	const length = Math.hypot(bx, by);
	if (length === 0) return [];
	const ux = bx / length;
	const uy = by / length;

	const points: SectionPoint[] = [];
	for (const quake of quakes) {
		const [px, py] = toKm([quake.lon, quake.lat], s.a, cosLat);
		// Dot product: how far along the line. Cross product: how far off it.
		const along = px * ux + py * uy;
		const offset = ux * py - uy * px;
		if (along >= 0 && along <= length && Math.abs(offset) <= s.halfWidthKm) {
			points.push({ quake, along, offset });
		}
	}
	return points.sort((p, q) => p.along - q.along);
}

/**
 * The four corners of the swath on the map, for drawing it as a polygon.
 * Goes A-left, B-left, B-right, A-right.
 */
export function swathPolygon(s: Section): LonLat[] {
	const midLat = (s.a[1] + s.b[1]) / 2;
	const cosLat = Math.cos((midLat * Math.PI) / 180);
	const [bx, by] = toKm(s.b, s.a, cosLat);
	const length = Math.hypot(bx, by) || 1;
	// Perpendicular (left-hand) unit vector, scaled to the half-width.
	const nx = (-by / length) * s.halfWidthKm;
	const ny = (bx / length) * s.halfWidthKm;
	// Convert that km offset back into degrees.
	const dLon = nx / (KM_PER_DEG_LON * cosLat);
	const dLat = ny / KM_PER_DEG_LAT;
	return [
		[s.a[0] + dLon, s.a[1] + dLat],
		[s.b[0] + dLon, s.b[1] + dLat],
		[s.b[0] - dLon, s.b[1] - dLat],
		[s.a[0] - dLon, s.a[1] - dLat]
	];
}

/**
 * Preset profiles across the main Philippine subduction zones.
 * Placed using a year of EMSC data (Dec 2025 – Dec 2026) so each one actually
 * crosses a band of intermediate or deep quakes.
 */
export const SECTION_PRESETS: Section[] = [
	{
		id: 'manila-trench',
		name: 'Manila Trench',
		description:
			'West to east off Batangas and Mindoro. The South China Sea plate sinks east under Luzon here, so quakes get deeper toward the east.',
		a: [118.4, 14.0],
		b: [122.6, 14.0],
		halfWidthKm: 80
	},
	{
		id: 'philippine-trench',
		name: 'Philippine Trench',
		description:
			'East to west off Surigao. The Philippine Sea plate sinks west under Mindanao and Leyte, so quakes get deeper toward the west.',
		a: [128.2, 9.3],
		b: [124.2, 9.3],
		halfWidthKm: 100
	},
	{
		id: 'moro-gulf',
		name: 'Moro Gulf',
		description:
			'West to east across southern Mindanao. Follow the band of quakes slanting from about 100 km under eastern Mindanao down to 600 km beneath the Moro Gulf: it traces a plate sinking toward the west. These are the deepest earthquakes in the Philippines.',
		a: [121.8, 6.6],
		b: [127.2, 6.6],
		halfWidthKm: 110
	}
];

export const CUSTOM_HALF_WIDTH_KM = 75;
