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
import type { FaultFile, FaultLine, TrenchLabel } from '../src/lib/geology/types.js';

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

const out: FaultFile = {
	source:
		'GEM Global Active Faults Database (CC BY-SA 4.0); coastline: Natural Earth (public domain)',
	faults,
	trenches,
	labels,
	coast
};
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(OUT, JSON.stringify(out));
console.log(
	`Wrote ${OUT}: ${faults.length} faults, ${trenches.length} trench segments, ${coast.length} coast lines, ${(Bun.file(OUT).size / 1024).toFixed(0)} KB`
);
