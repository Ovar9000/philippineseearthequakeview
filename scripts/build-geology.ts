/**
 * Builds static/geology/faults.json: active faults and trenches around the Philippines.
 *
 *   bun scripts/build-geology.ts            # download (or reuse cached) GEM data
 *   bun scripts/build-geology.ts --refresh  # download again
 *
 * Source: GEM Global Active Faults Database (Styron & Pagani 2020), which includes
 * the PHIVOLCS-derived Philippine fault catalogue and trench traces.
 * Licence: CC BY-SA 4.0, so the generated file is CC BY-SA 4.0 too (see README).
 *
 * The full database is ~10 MB for the whole world; the Philippine part is ~60 KB,
 * small enough to ship as a static file and draw on the map in one request.
 *
 * Also adds the coastline from Natural Earth (1:50m, public domain), which deck.gl draws
 * overhead when the camera dives below the surface and the basemap fades out.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FaultFile, FaultLine, TrenchLabel, Volcano } from '../src/lib/geology/types.js';

const ROOT = join(import.meta.dir, '..');
const CACHE = join(ROOT, 'data', 'cache', 'gem_active_faults.geojson');
const OUT_DIR = join(ROOT, 'static', 'geology');
const OUT = join(OUT_DIR, 'faults.json');
const URL =
	'https://raw.githubusercontent.com/GEMScienceTools/gem-global-active-faults/master/geojson/gem_active_faults_harmonized.geojson';
const COAST_CACHE = join(ROOT, 'data', 'cache', 'ne_50m_coastline.geojson');
const COAST_URL =
	'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_coastline.geojson';

/** A little wider than the map's focus box, so lines run off the edge instead of stopping short. */
const BOX = { minLon: 113, maxLon: 131, minLat: 2, maxLat: 24 };

/**
 * Where to label the trenches. Approximate positions from published tectonic maps;
 * each label snaps to the nearest vertex of an actual trench line in the data and is
 * dropped if none lies within SNAP_KM, so a label can never float in the wrong place.
 */
const TRENCHES: { name: string; near: [number, number] }[] = [
	{ name: 'Manila Trench', near: [119.4, 16.5] },
	{ name: 'East Luzon Trough', near: [123.6, 16.5] },
	{ name: 'Philippine Trench', near: [126.9, 9.5] },
	{ name: 'Negros Trench', near: [122.0, 10.0] },
	{ name: 'Sulu Trench', near: [121.3, 7.6] },
	{ name: 'Cotabato Trench', near: [123.4, 6.3] }
];
const SNAP_KM = 80;

interface GemFeature {
	geometry: { type: string; coordinates: [number, number][] } | null;
	properties: { name?: string | null; slip_type?: string | null; catalog_name?: string };
}

mkdirSync(join(ROOT, 'data', 'cache'), { recursive: true });
if (process.argv.includes('--refresh') || !existsSync(CACHE)) {
	process.stdout.write('Downloading GEM active faults… ');
	const res = await fetch(URL);
	if (!res.ok) throw new Error(`GEM download failed: ${res.status}`);
	writeFileSync(CACHE, await res.text());
	console.log('done');
}
const gem = JSON.parse(readFileSync(CACHE, 'utf8')) as { features: GemFeature[] };
if (process.argv.includes('--refresh') || !existsSync(COAST_CACHE)) {
	process.stdout.write('Downloading Natural Earth coastline… ');
	const res = await fetch(COAST_URL);
	if (!res.ok) throw new Error(`Natural Earth download failed: ${res.status}`);
	writeFileSync(COAST_CACHE, await res.text());
	console.log('done');
}
const ne = JSON.parse(readFileSync(COAST_CACHE, 'utf8')) as {
	features: { geometry: { type: string; coordinates: [number, number][] } | null }[];
};

const inBox = ([lon, lat]: [number, number]) =>
	lon >= BOX.minLon && lon <= BOX.maxLon && lat >= BOX.minLat && lat <= BOX.maxLat;
/** ~100 m precision: plenty for a map, and it keeps the file small. */
const round = (n: number) => Math.round(n * 1000) / 1000;

const faults: FaultLine[] = [];
const trenches: FaultLine[] = [];
for (const f of gem.features) {
	if (f.geometry?.type !== 'LineString' || !f.geometry.coordinates.some(inBox)) continue;
	const slip = f.properties.slip_type ?? '';
	const line: FaultLine = {
		name: f.properties.name ?? '',
		slip: slip.replaceAll('_', ' '),
		path: f.geometry.coordinates.map(([lon, lat]) => [round(lon), round(lat)])
	};
	(slip === 'Subduction_Thrust' ? trenches : faults).push(line);
}

// Coastline: keep each run of points inside the box (a line leaving and re-entering
// becomes two lines). ~1 km precision is plenty at country scale.
const coast: [number, number][][] = [];
const coarse = (n: number) => Math.round(n * 100) / 100;
for (const f of ne.features) {
	if (f.geometry?.type !== 'LineString') continue;
	let run: [number, number][] = [];
	for (const p of f.geometry.coordinates) {
		if (inBox(p)) run.push([coarse(p[0]), coarse(p[1])]);
		else {
			if (run.length > 1) coast.push(run);
			run = [];
		}
	}
	if (run.length > 1) coast.push(run);
}

function distanceKm([lon1, lat1]: [number, number], [lon2, lat2]: [number, number]) {
	const rad = Math.PI / 180;
	const dLat = (lat2 - lat1) * rad;
	const dLon = (lon2 - lon1) * rad;
	const h =
		Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
	return 2 * 6371 * Math.asin(Math.sqrt(h));
}

const labels: TrenchLabel[] = [];
for (const t of TRENCHES) {
	let best: { at: [number, number]; km: number } | null = null;
	for (const line of trenches)
		for (const p of line.path) {
			const km = distanceKm(t.near, p);
			if (!best || km < best.km) best = { at: p, km };
		}
	if (best && best.km <= SNAP_KM) {
		labels.push({ name: t.name, at: best.at });
		console.log(`  label ${t.name.padEnd(18)} snapped ${best.km.toFixed(0)} km`);
	} else {
		console.log(`  label ${t.name.padEnd(18)} dropped (no trench line within ${SNAP_KM} km)`);
	}
}

/**
 * PHIVOLCS's 24 active volcanoes (coordinates from Smithsonian Global Volcanism Program /
 * PHIVOLCS). Plotting them on the surface shows how the volcanic arc tracks directly above
 * the ~100 km depth contour of the subducting Manila, Philippine, Negros and Cotabato slabs.
 */
const VOLCANOES: Volcano[] = [
	{ name: 'Iraya', at: [122.01, 20.469], elevationM: 1009, province: 'Batanes' },
	{ name: 'Smith', at: [121.917, 19.534], elevationM: 688, province: 'Cagayan (Babuyan)' },
	{ name: 'Babuyan Claro', at: [121.95, 19.524], elevationM: 1080, province: 'Cagayan (Babuyan)' },
	{ name: 'Didicas', at: [122.202, 19.077], elevationM: 228, province: 'Cagayan (Babuyan)' },
	{
		name: 'Camiguin de Babuyanes',
		at: [121.86, 18.83],
		elevationM: 712,
		province: 'Cagayan (Babuyan)'
	},
	{ name: 'Cagua', at: [122.123, 18.222], elevationM: 1133, province: 'Cagayan' },
	{
		name: 'Pinatubo',
		at: [120.35, 15.13],
		elevationM: 1486,
		province: 'Zambales / Tarlac / Pampanga'
	},
	{ name: 'Taal', at: [120.993, 14.002], elevationM: 311, province: 'Batangas' },
	{ name: 'Banahaw', at: [121.492, 14.067], elevationM: 2158, province: 'Laguna / Quezon' },
	{ name: 'Isarog', at: [123.38, 13.658], elevationM: 1966, province: 'Camarines Sur' },
	{ name: 'Iriga', at: [123.457, 13.457], elevationM: 1196, province: 'Camarines Sur' },
	{ name: 'Mayon', at: [123.685, 13.257], elevationM: 2462, province: 'Albay' },
	{ name: 'Bulusan', at: [124.05, 12.77], elevationM: 1565, province: 'Sorsogon' },
	{ name: 'Biliran', at: [124.535, 11.523], elevationM: 1301, province: 'Biliran' },
	{ name: 'Kanlaon', at: [123.132, 10.412], elevationM: 2435, province: 'Negros' },
	{ name: 'Cabalian', at: [125.221, 10.287], elevationM: 945, province: 'Southern Leyte' },
	{ name: 'Hibok-Hibok', at: [124.673, 9.203], elevationM: 1332, province: 'Camiguin' },
	{ name: 'Musuan', at: [125.068, 7.877], elevationM: 646, province: 'Bukidnon' },
	{ name: 'Makaturing', at: [124.32, 7.647], elevationM: 1940, province: 'Lanao del Sur' },
	{ name: 'Ragang', at: [124.505, 7.692], elevationM: 2815, province: 'Lanao del Sur / Cotabato' },
	{ name: 'Leonard Kniaseff', at: [126.047, 7.382], elevationM: 1190, province: 'Davao de Oro' },
	{ name: 'Matutum', at: [125.074, 6.361], elevationM: 2286, province: 'South Cotabato' },
	{
		name: 'Parker (Melibengoy)',
		at: [124.892, 6.113],
		elevationM: 1824,
		province: 'South Cotabato'
	},
	{ name: 'Bud Dajo', at: [121.057, 6.013], elevationM: 620, province: 'Sulu' }
];

const out: FaultFile = {
	source:
		'GEM Global Active Faults Database (CC BY-SA 4.0); coastline: Natural Earth (public domain); volcanoes: PHIVOLCS / Smithsonian GVP',
	faults,
	trenches,
	labels,
	coast,
	volcanoes: VOLCANOES
};
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(OUT, JSON.stringify(out));
console.log(
	`Wrote ${OUT}: ${faults.length} faults, ${trenches.length} trench segments, ${coast.length} coast lines, ${VOLCANOES.length} volcanoes, ${(Bun.file(OUT).size / 1024).toFixed(0)} KB`
);
