/**
 * The basemap, styled like a bathymetric chart rather than a road map, in graphite.
 *
 * - Elevation tiles (one DEM covering land AND seafloor) are tinted by height/depth
 *   and hill-shaded, so trenches like the 10 km deep Philippine Trench are visible.
 * - Vector tiles add only what helps read the quakes: coastlines, borders, seas,
 *   islands and big cities. No roads.
 * - Everything outside the Philippine focus box is dimmed behind a thin "neatline",
 *   the frame printed maps put around their subject area.
 */
import type { Feature, FeatureCollection } from 'geojson';
import type { StyleSpecification } from 'maplibre-gl';
import { PH_BOUNDS } from '#lib/quakes/region.js';

/** Colours shared with the overlay layers and the page CSS (app.css). */
export const ABYSS = '#0e0f12';

/**
 * Elevation in metres → colour, in graphite: near-neutral greys, sea a touch cool and
 * land a touch warm so the coast still reads. Deeper water is darker; the highest land
 * (#3a3835) stays dark enough for the dimmest quake colour to clear 2:1.
 */
const RELIEF: [number, string][] = [
	[-10500, '#08090b'],
	[-7000, '#0b0c0e'],
	[-5000, '#0e0f12'],
	[-3000, '#121316'],
	[-1500, '#16181b'],
	[-200, '#1c1e22'],
	[-1, '#25282d'],
	[0, '#28272a'],
	[300, '#2b2a2a'],
	[1000, '#302f2d'],
	[2000, '#353331'],
	[3000, '#3a3835']
];

/** The focus box, slightly larger than the quake query box so edge quakes don't touch the frame. */
const FOCUS = {
	w: PH_BOUNDS.minLon - 0.5,
	e: PH_BOUNDS.maxLon + 0.5,
	s: PH_BOUNDS.minLat - 0.5,
	n: PH_BOUNDS.maxLat + 0.5
};

const rect = (w: number, s: number, e: number, n: number) => [
	[w, s],
	[e, s],
	[e, n],
	[w, n],
	[w, s]
];

/**
 * Dimming outside the focus box, as three rings that get darker with distance.
 * Fill layers can't blur, so stepping the opacity is how the edge stays soft.
 */
function maskRing(inset: number, outset: number | null, opacity: number): Feature {
	const inner = rect(FOCUS.w - inset, FOCUS.s - inset, FOCUS.e + inset, FOCUS.n + inset).reverse();
	const outer =
		outset === null
			? rect(-180, -85, 180, 85)
			: rect(FOCUS.w - outset, FOCUS.s - outset, FOCUS.e + outset, FOCUS.n + outset);
	return {
		type: 'Feature',
		properties: { opacity },
		geometry: { type: 'Polygon', coordinates: [outer, inner] }
	};
}

const mask: FeatureCollection = {
	type: 'FeatureCollection',
	features: [maskRing(0, 1.2, 0.35), maskRing(1.2, 3, 0.55), maskRing(3, null, 0.72)]
};

const neatline: Feature = {
	type: 'Feature',
	properties: {},
	geometry: { type: 'LineString', coordinates: rect(FOCUS.w, FOCUS.s, FOCUS.e, FOCUS.n) }
};

/** Degree ticks along the neatline's west and south edges, like a printed chart. */
const ticks: FeatureCollection = {
	type: 'FeatureCollection',
	features: [
		...[116, 118, 120, 122, 124, 126, 128].map((lon) => ({
			type: 'Feature' as const,
			properties: { label: `${lon}°E`, anchor: 'top' },
			geometry: { type: 'Point' as const, coordinates: [lon, FOCUS.s] }
		})),
		...[4, 8, 12, 16, 20].map((lat) => ({
			type: 'Feature' as const,
			properties: { label: `${lat}°N`, anchor: 'right' },
			geometry: { type: 'Point' as const, coordinates: [FOCUS.w, lat] }
		}))
	]
};

const LABEL_FONT = ['Noto Sans Regular'];
const ITALIC_FONT = ['Noto Sans Italic'];

export const ATTRIBUTION_TERRAIN =
	'<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener noreferrer">Terrain: Mapzen / AWS (SRTM, GMTED, ETOPO1 and others)</a>';

export function createMapStyle(origin = ''): StyleSpecification {
	const demUrl = origin
		? `${origin}/api/dem/{z}/{x}/{y}.png`
		: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
	return {
		version: 8,
		glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
		sources: {
			openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
			dem: {
				type: 'raster-dem',
				// Terrarium-encoded elevation incl. bathymetry, served through our edge-cached
				// same-origin route (HTTP/2+HTTP/3 multiplexing, Cloudflare PoP caching).
				// Bounded to the archipelago + visible tilted horizon so distant tiles beyond the
				// 72% dark mask are never downloaded. tileSize: 512 keeps z=5/z=6 ~1:1 with CSS pixels
				// at country scale while still loading up to z=11 when zoomed in.
				tiles: [demUrl],
				bounds: [110, -2, 136, 26],
				encoding: 'terrarium',
				tileSize: 512,
				maxzoom: 11,
				attribution: ATTRIBUTION_TERRAIN
			},
			mask: { type: 'geojson', data: mask },
			neatline: { type: 'geojson', data: neatline },
			ticks: { type: 'geojson', data: ticks }
		},
		layers: mapStyleLayers
	};
}

const mapStyleLayers: StyleSpecification['layers'] = [
	{ id: 'background', type: 'background', paint: { 'background-color': ABYSS } },
	{
		id: 'relief',
		type: 'color-relief',
		source: 'dem',
		paint: {
			'color-relief-color': [
				'interpolate',
				['linear'],
				['elevation'],
				...RELIEF.flatMap(([m, c]) => [m, c])
			]
		}
	},
	{
		id: 'hillshade',
		type: 'hillshade',
		source: 'dem',
		paint: {
			'hillshade-exaggeration': 0.45,
			'hillshade-shadow-color': 'rgba(0, 0, 0, 0.55)',
			'hillshade-highlight-color': 'rgba(235, 232, 225, 0.09)',
			'hillshade-accent-color': 'rgba(0, 0, 0, 0)'
		}
	},
	{
		id: 'coastline',
		type: 'line',
		source: 'openmaptiles',
		'source-layer': 'water',
		filter: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
		paint: {
			'line-color': 'rgba(225, 222, 215, 0.24)',
			'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.5, 9, 1.1]
		}
	},
	{
		id: 'border',
		type: 'line',
		source: 'openmaptiles',
		'source-layer': 'boundary',
		filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
		paint: {
			'line-color': 'rgba(210, 208, 200, 0.3)',
			'line-width': 0.8,
			'line-dasharray': [3, 2]
		}
	},
	{
		id: 'sea-names',
		type: 'symbol',
		source: 'openmaptiles',
		'source-layer': 'water_name',
		filter: ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false],
		layout: {
			'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
			'text-font': ITALIC_FONT,
			'text-size': ['match', ['get', 'class'], 'ocean', 15, 'sea', 13, 11],
			'text-letter-spacing': 0.12,
			'text-max-width': 7
		},
		paint: {
			'text-color': 'rgba(165, 168, 172, 0.7)',
			'text-halo-color': ABYSS,
			'text-halo-width': 1
		}
	},
	{
		id: 'islands',
		type: 'symbol',
		source: 'openmaptiles',
		'source-layer': 'place',
		minzoom: 5,
		filter: ['==', ['get', 'class'], 'island'],
		layout: {
			'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
			'text-font': ITALIC_FONT,
			'text-size': 11
		},
		paint: {
			'text-color': 'rgba(200, 196, 188, 0.6)',
			'text-halo-color': ABYSS,
			'text-halo-width': 1
		}
	},
	{
		id: 'countries',
		type: 'symbol',
		source: 'openmaptiles',
		'source-layer': 'place',
		maxzoom: 6,
		filter: ['==', ['get', 'class'], 'country'],
		layout: {
			'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
			'text-font': LABEL_FONT,
			'text-size': 12,
			'text-letter-spacing': 0.08
		},
		paint: {
			'text-color': 'rgba(190, 190, 186, 0.45)',
			'text-halo-color': ABYSS,
			'text-halo-width': 1
		}
	},
	// Only the biggest cities at country scale; smaller ones appear as you zoom in.
	...cityLayers('cities-major', ['<=', ['get', 'rank'], 4], 0),
	...cityLayers('cities-minor', ['all', ['>', ['get', 'rank'], 4], ['<=', ['get', 'rank'], 9]], 7),
	// Last, so the dimming covers labels outside the focus box too; the frame and its
	// degree ticks stay crisp on top.
	{ id: 'mask', type: 'fill', source: 'mask', paint: maskPaint() },
	{
		id: 'neatline',
		type: 'line',
		source: 'neatline',
		paint: { 'line-color': 'rgba(215, 212, 205, 0.3)', 'line-width': 1 }
	},
	{
		id: 'ticks',
		type: 'symbol',
		source: 'ticks',
		layout: {
			'text-field': ['get', 'label'],
			'text-font': LABEL_FONT,
			'text-size': 10,
			'text-anchor': ['get', 'anchor'] as unknown as 'top',
			'text-offset': [
				'match',
				['get', 'anchor'],
				'top',
				['literal', [0, 0.5]],
				['literal', [-0.5, 0]]
			] as unknown as [number, number],
			'text-allow-overlap': true
		},
		paint: { 'text-color': 'rgba(170, 170, 166, 0.7)' }
	}
];

export const mapStyle: StyleSpecification = createMapStyle();

function cityLayers(
	id: string,
	rankFilter: unknown[],
	minzoom: number
): StyleSpecification['layers'] {
	const filter = ['all', ['==', ['get', 'class'], 'city'], rankFilter] as never;
	return [
		{
			id: `${id}-dot`,
			type: 'circle',
			source: 'openmaptiles',
			'source-layer': 'place',
			minzoom,
			filter,
			paint: {
				'circle-radius': 2,
				'circle-color': 'rgba(236, 235, 230, 0.75)',
				'circle-stroke-color': ABYSS,
				'circle-stroke-width': 1
			}
		},
		{
			id,
			type: 'symbol',
			source: 'openmaptiles',
			'source-layer': 'place',
			minzoom,
			filter,
			layout: {
				'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
				'text-font': LABEL_FONT,
				'text-size': ['interpolate', ['linear'], ['zoom'], 5, 10.5, 9, 13],
				'text-anchor': 'left',
				'text-offset': [0.6, 0]
			},
			paint: {
				'text-color': 'rgba(236, 235, 230, 0.82)',
				'text-halo-color': 'rgba(14, 15, 18, 0.9)',
				'text-halo-width': 1.2
			}
		}
	];
}

function maskPaint() {
	return {
		'fill-color': ABYSS,
		'fill-opacity': ['get', 'opacity'] as unknown as number
	};
}
