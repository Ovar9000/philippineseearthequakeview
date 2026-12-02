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

/** How far the camera may wander: the archipelago plus its immediate seas, no further. */
export const MAX_BOUNDS: [[number, number], [number, number]] = [
	[112, 0.5],
	[133.5, 24.5]
];

/** The same on phones: a little more sea around it, so the whole archipelago fits the narrow screen. */
export const MAX_BOUNDS_COMPACT: [[number, number], [number, number]] = [
	[108, -3],
	[137.5, 27.5]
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
 * colours only mark the depth filter and chart bands. Neutral greys stepped light ->
 * dark ("deeper = darker"), so they never compete with the magnitude colours.
 * Checked with the dataviz ordinal validator on the panel (#131417): deep end 3.06:1.
 */
export const DEPTH_BANDS: DepthBand[] = [
	{
		key: 'shallow',
		label: 'Shallow',
		range: '0–70 km',
		max: 70,
		hex: '#d8d7d2',
		rgb: [216, 215, 210]
	},
	{
		key: 'intermediate',
		label: 'Intermediate',
		range: '70–300 km',
		max: 300,
		hex: '#9a9994',
		rgb: [154, 153, 148]
	},
	{
		key: 'deep',
		label: 'Deep',
		range: '300+ km',
		max: Infinity,
		hex: '#64635f',
		rgb: [100, 99, 95]
	}
];

/** The depth filter's scale: the deepest Philippine quakes are just under 700 km. */
export const DEPTH_MAX_KM = 700;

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
 * Magnitude is shown by colour, in five classes: pale yellow → salmon → pink → magenta
 * → violet, the colour deepening as the quakes grow. Each step is ~10× more ground motion
 * than the one before. Generated in OKLCH; checked with the dataviz ordinal validator
 * (monotone lightness, visible steps) against the sea (#0e0f12, darkest step 3.83:1),
 * the coastal shelf (#25282d, 2.95:1) and the highest land tint (#3a3835, 2.33:1).
 * The darkest classes are the rarest and most important, so the map also rings every
 * M6+ in light ink (see BIG_MAG) to keep them from sinking into the land.
 */
export const MAG_CLASSES: MagClass[] = [
	{ label: 'Under 3', min: -Infinity, hex: '#feeba6', rgb: [254, 235, 166] },
	{ label: '3–4', min: 3, hex: '#ffa8a0', rgb: [255, 168, 160] },
	{ label: '4–5', min: 4, hex: '#fc69ab', rgb: [252, 105, 171] },
	{ label: '5–6', min: 5, hex: '#ce50c7', rgb: [206, 80, 199] },
	{ label: '6+', min: 6, hex: '#8557c8', rgb: [133, 87, 200] }
];

/** Quakes this strong or stronger get a light ring on the map and in the legend. */
export const BIG_MAG = 6;

/** The magnitude filter's scale. At its minimum the filter is off (shows everything). */
export const MAG_SLIDER = { min: 1, max: 7, step: 0.1 } as const;

export function magClass(mag: number): MagClass {
	for (let i = MAG_CLASSES.length - 1; i >= 0; i--)
		if (mag >= MAG_CLASSES[i].min) return MAG_CLASSES[i];
	return MAG_CLASSES[0];
}

/**
 * Marker radius in CSS pixels. Colour carries magnitude, so size only nudges: an M7 is
 * about 2.4× the width of an M1 (a "true" energy scale would need 20×+, which is what
 * turns big quakes into blobs that hide their neighbours). Kept small so clusters keep
 * their shape instead of merging into one patch.
 */
export function magRadius(mag: number): number {
	return 1.3 + 0.3 * Math.max(mag - 1, 0);
}

/** Shrink markers a little more when many quakes are shown at once (full history ~45,000). */
export function densityScale(count: number): number {
	if (count > 20000) return 0.8;
	if (count > 5000) return 0.9;
	return 1;
}

/**
 * Markers grow gently as you zoom in (they're tiny at country scale), up to 2× at
 * street-ish zoom (from zoom 6.5, just past the whole-country view). Applied on the GPU as deck.gl's radiusScale.
 */
export function zoomScale(zoom: number): number {
	return Math.min(2, Math.max(1, 1 + (zoom - 6.5) * 0.3));
}

/** Agency codes seen in the EMSC, ISC and USGS feeds for this region. */
const AGENCIES: Record<string, string> = {
	PIVS: 'PHIVOLCS',
	MAN: 'PHIVOLCS (via ISC)',
	ISC: 'ISC Reviewed',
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
