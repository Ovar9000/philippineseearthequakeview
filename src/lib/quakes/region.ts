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

/** How far the camera may wander: the archipelago plus its neighbouring seas, no further. */
export const MAX_BOUNDS: [[number, number], [number, number]] = [
	[106, -4],
	[139, 29]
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
 * Standard seismological depth classes. Quakes are coloured by magnitude, so depth
 * colours now only mark the depth filter and the cross-section's depth bands. Ordinal,
 * one cool hue stepped light -> dark ("deeper = darker"), the opposite temperature to
 * the magnitude ramp so the two never read as the same scale.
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

export interface MagClass {
	label: string;
	/** Lower bound (inclusive); the first class starts at -Infinity. */
	min: number;
	hex: string;
	rgb: [number, number, number];
}

/**
 * Magnitude is shown by colour, in five classes. Ordinal, so one hue (orange) with
 * lightness rising toward the big quakes: on a dark map the strongest shaking is the
 * brightest, like heat. Each step is ~10× more ground motion than the one before.
 * Generated in OKLCH and checked with the dataviz ordinal validator against the
 * ocean (#0a1420, dimmest step 3.25:1) and the highest land tint (#343b33, 2.03:1).
 */
export const MAG_CLASSES: MagClass[] = [
	{ label: 'Under 3', min: -Infinity, hex: '#985535', rgb: [152, 85, 53] },
	{ label: '3–4', min: 3, hex: '#c7692c', rgb: [199, 105, 44] },
	{ label: '4–5', min: 4, hex: '#ed8725', rgb: [237, 135, 37] },
	{ label: '5–6', min: 5, hex: '#ffb256', rgb: [255, 178, 86] },
	{ label: '6+', min: 6, hex: '#ffdf9f', rgb: [255, 223, 159] }
];

export function magClass(mag: number): MagClass {
	for (let i = MAG_CLASSES.length - 1; i >= 0; i--)
		if (mag >= MAG_CLASSES[i].min) return MAG_CLASSES[i];
	return MAG_CLASSES[0];
}

/**
 * Marker radius in CSS pixels. Colour carries magnitude, so size only nudges: an M7
 * is under 3× the width of an M1 instead of the 20× a "true" energy scale would need,
 * which is what turned big quakes into blobs that hid everything around them.
 */
export function magRadius(mag: number): number {
	return 1.8 + 0.5 * Math.max(mag - 1, 0);
}

/**
 * Shrink markers a little when many quakes are shown at once (the full history is
 * ~45,000). The legend uses the same factor, so its size key stays accurate.
 */
export function densityScale(count: number): number {
	if (count > 20000) return 0.75;
	if (count > 5000) return 0.85;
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
