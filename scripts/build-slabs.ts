/**
 * Builds static/geology/slabs.json: the sinking tectonic plates under the Philippines, as
 * 3D surfaces the map can draw.
 *
 *   bun run data:slabs
 *
 * Source: Slab2 (Hayes et al. 2018, USGS, public domain), a model of where the top of each
 * sinking plate lies, worked out from earthquakes and seismic surveys. USGS publishes it as
 * depth contours: lines joining points where the plate is 20 km deep, 40 km deep and so on.
 *
 * How contours become a surface: thin each contour to evenly spaced points, then sew a
 * ribbon of triangles between each contour and the next one down. (Joining all the points
 * at once, as for a landscape, fails here: these plates are nearly vertical in places, so
 * contours lie almost on top of each other on the map.)
 */
import { mkdir } from 'node:fs/promises';
import { unzipSync } from 'fflate';

const URL_KMZ =
	'https://www.sciencebase.gov/catalog/file/get/5aa1b00ee4b0b1c392e86467?name=Slab2_depth.kmz';
const CACHE = 'data/cache/slab2-depth.kmz';
const OUT = 'static/geology/slabs.json';

/** Slab2's names → what the site calls them. */
const SLABS: Record<string, { name: string; note: string }> = {
	Manila: {
		name: 'Manila slab',
		note: 'South China Sea floor sinking east under Luzon'
	},
	Philippines: {
		name: 'Philippine Sea slab',
		note: 'Philippine Sea Plate sinking west under Samar, Leyte and Mindanao'
	},
	Cotabato: {
		name: 'Cotabato slab',
		note: 'Celebes Sea floor sinking northeast under Mindanao'
	},
	Halmahera: {
		name: 'Molucca Sea slab',
		note: 'an older plate, now swallowed whole, sinking west to 660 km'
	},
	Sulawesi: {
		name: 'Sulawesi slab',
		note: 'Celebes Sea floor sinking south under Sulawesi'
	}
};

/** Area kept: the map's frame plus a margin, so surfaces run off the edge instead of stopping. */
const BOX = { w: 115, e: 130, s: 2.5, n: 22.8 };
/** Spacing of points along a contour, degrees (about 22 km). */
const STEP = 0.2;
/** Triangles with a side longer than this (degrees) bridge a gap in the model. */
const MAX_SIDE = 1.1;

type P2 = [number, number];

async function kmz(): Promise<Uint8Array> {
	const cached = Bun.file(CACHE);
	if ((await cached.exists()) && !process.argv.includes('--refresh')) return cached.bytes();
	const res = await fetch(URL_KMZ, { signal: AbortSignal.timeout(60_000) });
	if (!res.ok) throw new Error(`ScienceBase responded ${res.status}`);
	const bytes = await res.bytes();
	await mkdir('data/cache', { recursive: true });
	await Bun.write(CACHE, bytes);
	return bytes;
}

const inBox = ([x, y]: number[]) => x >= BOX.w && x <= BOX.e && y >= BOX.s && y <= BOX.n;

/** Walk along a line and keep a point every STEP degrees, plus the last one. */
function resample(line: [number, number][]): [number, number][] {
	const out: [number, number][] = [line[0]];
	let travelled = 0;
	for (let i = 1; i < line.length; i++) {
		travelled += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
		if (travelled >= STEP) {
			out.push(line[i]);
			travelled = 0;
		}
	}
	if (out.at(-1) !== line.at(-1)) out.push(line.at(-1)!);
	return out;
}

/** Split a contour where it leaves the box, so no segment jumps across the outside. */
function clip(line: [number, number][]): [number, number][][] {
	const parts: [number, number][][] = [];
	let part: [number, number][] = [];
	for (const p of line) {
		if (inBox(p)) part.push(p);
		else if (part.length) {
			parts.push(part);
			part = [];
		}
	}
	if (part.length) parts.push(part);
	return parts.filter((l) => l.length > 1);
}

const kml = new TextDecoder().decode(unzipSync(await kmz())['doc.kml']);
const contours = new Map<string, { depth: number; line: [number, number][] }[]>();
for (const mark of kml.split('<Placemark').slice(1)) {
	const region = mark.match(/<name>([^<]*)<\/name>/)?.[1] ?? '';
	const depth = Number(mark.match(/<td>DEPTH<\/td>\s*<td>([^<]*)<\/td>/)?.[1]);
	if (!SLABS[region] || !Number.isFinite(depth)) continue;
	const list = contours.get(region) ?? [];
	contours.set(region, list);
	for (const [, coords] of mark.matchAll(/<coordinates>([^<]*)<\/coordinates>/g)) {
		const line = coords
			.trim()
			.split(/\s+/)
			.map((c) => c.split(',').slice(0, 2).map(Number) as [number, number]);
		for (const part of clip(line)) list.push({ depth, line: resample(part) });
	}
}

const round = (n: number) => Math.round(n * 1000) / 1000;
const gap = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * Sew two contours together. Walk down both at once, always stepping along the side that
 * gives the shorter seam, so neither gets ahead. Returns triangles as [side, index] corners.
 */
function sew(upper: P2[], lower: P2[]): ['u' | 'l', number][][] {
	// Contours aren't all drawn in the same direction: turn one round if that fits better.
	const last = lower.length - 1;
	const flipped =
		gap(upper[0], lower[0]) + gap(upper.at(-1)!, lower[last]) >
		gap(upper[0], lower[last]) + gap(upper.at(-1)!, lower[0]);
	const low = (j: number) => (flipped ? last - j : j);
	const out: ['u' | 'l', number][][] = [];
	let i = 0;
	let j = 0;
	while (i < upper.length - 1 || j < last) {
		const along = i < upper.length - 1 ? gap(upper[i + 1], lower[low(j)]) : Infinity;
		const below = j < last ? gap(upper[i], lower[low(j + 1)]) : Infinity;
		if (along <= below) {
			if (along <= MAX_SIDE)
				out.push([
					['u', i],
					['l', low(j)],
					['u', i + 1]
				]);
			i++;
		} else {
			if (below <= MAX_SIDE)
				out.push([
					['u', i],
					['l', low(j)],
					['l', low(j + 1)]
				]);
			j++;
		}
	}
	return out;
}

const slabs = [];
for (const [region, lines] of contours) {
	const points: number[] = [];
	const first = new Map<P2[], number>();
	const byDepth = new Map<number, P2[][]>();
	for (const { depth, line } of lines) {
		first.set(line, points.length / 3);
		for (const [x, y] of line) points.push(round(x), round(y), depth);
		byDepth.set(depth, [...(byDepth.get(depth) ?? []), line]);
	}
	const depths = [...byDepth.keys()].sort((a, b) => a - b);
	const triangles: number[] = [];
	for (let d = 1; d < depths.length; d++)
		for (const upper of byDepth.get(depths[d - 1])!)
			for (const lower of byDepth.get(depths[d])!)
				for (const corners of sew(upper, lower))
					for (const [side, k] of corners)
						triangles.push(first.get(side === 'u' ? upper : lower)! + k);
	if (triangles.length === 0) continue;
	slabs.push({
		id: region.toLowerCase(),
		...SLABS[region],
		maxDepth: depths.at(-1)!,
		points,
		triangles
	});
}

await Bun.write(OUT, JSON.stringify({ source: 'Slab2, Hayes et al. 2018 (USGS)', slabs }));
for (const s of slabs)
	console.log(
		`${s.name}: ${s.points.length / 3} points, ${s.triangles.length / 3} triangles, to ${s.maxDepth} km`
	);
console.log(`${OUT}: ${(Bun.file(OUT).size / 1024).toFixed(0)} KB`);
