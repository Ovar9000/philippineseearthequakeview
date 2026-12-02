/**
 * Geographic and seismological constants for the Philippines view.
 * Shared by the server (EMSC query) and the client (map, legend).
 */

/** Query/display box: Batanes to the Celebes Sea, Palawan to just past the Philippine Trench. */
export const PH_BOUNDS = {
	minLat: 4,
	maxLat: 21.5,
	minLon: 116,
	maxLon: 128.5
} as const;

/** [[west, south], [east, north]] for MapLibre fitBounds. */
export const PH_FIT: [[number, number], [number, number]] = [
	[PH_BOUNDS.minLon, PH_BOUNDS.minLat],
	[PH_BOUNDS.maxLon, PH_BOUNDS.maxLat]
];

export interface DepthBand {
	key: 'shallow' | 'intermediate' | 'deep';
	label: string;
	range: string;
	/** Upper bound in km (exclusive); Infinity for the last band. */
	max: number;
	hex: string;
	rgb: [number, number, number];
}

/**
 * Standard seismological depth classes. Ordinal, so one hue stepped light -> dark
 * ("deeper = darker"). Validated with the dataviz ordinal check against the dark
 * basemap's water colour #1b1b1d: monotone lightness, deep end 2.12:1.
 */
export const DEPTH_BANDS: DepthBand[] = [
	{
		key: 'shallow',
		label: 'Shallow',
		range: '0–70 km',
		max: 70,
		hex: '#b7d3f6',
		rgb: [183, 211, 246]
	},
	{
		key: 'intermediate',
		label: 'Intermediate',
		range: '70–300 km',
		max: 300,
		hex: '#3987e5',
		rgb: [57, 135, 229]
	},
	{
		key: 'deep',
		label: 'Deep',
		range: '300+ km',
		max: Infinity,
		hex: '#184f95',
		rgb: [24, 79, 149]
	}
];

export function depthBand(depthKm: number): DepthBand {
	return DEPTH_BANDS.find((b) => depthKm < b.max) ?? DEPTH_BANDS[DEPTH_BANDS.length - 1];
}

/** Marker radius in CSS pixels. Grows faster than linear so big quakes stand out. */
export function magRadius(mag: number): number {
	const m = Math.max(mag, 0);
	return 2 + 0.4 * m * m;
}

/**
 * Shrink markers when many quakes are shown at once, so 45,000 dots don't bury the map.
 * The legend uses the same factor, so its size key stays accurate.
 */
export function densityScale(count: number): number {
	if (count > 20000) return 0.45;
	if (count > 5000) return 0.65;
	return 1;
}

/** Agency codes seen in the EMSC and USGS feeds for this region. */
const AGENCIES: Record<string, string> = {
	PIVS: 'PHIVOLCS',
	NEIC: 'USGS NEIC',
	EMSC: 'EMSC',
	BMKG: 'BMKG (Indonesia)',
	GFZ: 'GFZ Potsdam',
	MMD: 'MetMalaysia',
	GSRAS: 'GS RAS',
	// USGS network codes
	us: 'USGS',
	iscgem: 'ISC-GEM (historical catalogue)',
	iscgemsup: 'ISC-GEM (historical catalogue)'
};

export function agencyName(code: string): string {
	return AGENCIES[code] ?? code;
}

/**
 * EMSC names are all caps: "MINDANAO, PHILIPPINES" -> "Mindanao, Philippines".
 * USGS names are already mixed case ("12 km SE of Tandag, Philippines"), so leave those.
 */
export function prettyRegion(region: string): string {
	if (region !== region.toUpperCase()) return region;
	return region.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
}
