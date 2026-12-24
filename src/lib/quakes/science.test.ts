/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { slabDepth, slabOfQuake, type SlabFile } from '../geology/slabs.js';
import { faultKind, firstPush } from './fault.js';
import { estimateIntensity, feelsLike, reachOfIntensity, roman } from './intensity.js';
import { estimatedShaking } from './shaking.js';
import { tourStops } from './tour.js';
import type { NotableEvent } from './notable.js';
import type { Quake } from './types.js';
import { arrivalSeconds, surfaceRadiusKm } from './waves.js';

describe('intensity', () => {
	test('falls with distance and depth, rises with magnitude', () => {
		expect(estimateIntensity(7, 20, 10)).toBeGreaterThan(estimateIntensity(7, 100, 10));
		expect(estimateIntensity(7, 20, 10)).toBeGreaterThan(estimateIntensity(7, 20, 150));
		expect(estimateIntensity(7, 20, 10)).toBeGreaterThan(estimateIntensity(5, 20, 10));
	});

	test('is close to what was recorded for the 2013 Bohol quake', () => {
		// M7.1 at 19 km. PHIVOLCS: VII in Tagbilaran (~40 km) and in Cebu City (~65 km).
		expect(estimateIntensity(7.1, 40, 19)).toBeGreaterThan(6);
		expect(estimateIntensity(7.1, 65, 19)).toBeWithin(5.5, 7.6);
	});

	test('the reach of a step is where the estimate drops below it', () => {
		const km = reachOfIntensity(5, 6.5, 20)!;
		expect(estimateIntensity(6.5, km - 1, 20)).toBeGreaterThan(5);
		expect(estimateIntensity(6.5, km + 1, 20)).toBeLessThan(5);
		expect(reachOfIntensity(9, 4, 10)).toBeNull();
	});

	test('names each step', () => {
		expect([roman(4.4), roman(4.6), feelsLike(7)]).toEqual(['IV', 'V', 'very strong']);
	});
});

describe('shaking lines', () => {
	test('are closed rings, marked as an estimate', () => {
		const { features } = estimatedShaking({ lat: 10, lon: 124, mag: 6.5, depth: 15 });
		expect(features.length).toBeGreaterThan(3);
		for (const f of features) {
			expect(f.properties!.estimated).toBe(true);
			const [ring] = (f.geometry as GeoJSON.Polygon).coordinates;
			expect(ring[0][0]).toBeCloseTo(ring.at(-1)![0], 6);
		}
	});
	test('a weak, deep quake has none', () => {
		expect(estimatedShaking({ lat: 10, lon: 124, mag: 3, depth: 300 }).features).toEqual([]);
	});
});

describe('waves', () => {
	test('the S wave trails the P wave, more so further away', () => {
		const near = arrivalSeconds(30, 10);
		const far = arrivalSeconds(300, 10);
		expect(near.p).toBeLessThan(near.s);
		expect(far.s - far.p).toBeGreaterThan(near.s - near.p);
	});
	test('a deep wave takes time to reach the surface', () => {
		expect(surfaceRadiusKm(90, 100)).toBeNull();
		expect(surfaceRadiusKm(125, 100)).toBeCloseTo(75, 6);
	});
});

describe('fault mechanisms', () => {
	test('names the kind from the direction of slip', () => {
		expect([90, -90, 0, 180, -175, 45].map(faultKind)).toEqual([
			'reverse',
			'normal',
			'strike-slip',
			'strike-slip',
			'strike-slip',
			'oblique'
		]);
	});
	test('a reverse fault is dark in the middle of the ball, a normal one light', () => {
		expect(firstPush({ strike: 0, dip: 45, rake: 90 }, 0, 0)!).toBeGreaterThan(0);
		expect(firstPush({ strike: 0, dip: 45, rake: -90 }, 0, 0)!).toBeLessThan(0);
	});
	test('a vertical strike-slip fault has four alternating quarters', () => {
		// Left-lateral on a north-south fault pushes the northwest and southeast... out or in,
		// but opposite quarters always agree and neighbours never do.
		const at = (x: number, y: number) =>
			Math.sign(firstPush({ strike: 0, dip: 90, rake: 0 }, x, y)!);
		expect(at(0.4, 0.4)).toBe(at(-0.4, -0.4));
		expect(at(0.4, -0.4)).toBe(at(-0.4, 0.4));
		expect(at(0.4, 0.4)).toBe(-at(0.4, -0.4));
		// Textbook case (Aki & Richards): northeast is pushed for strike 0, rake 0.
		expect(at(0.4, 0.4)).toBe(1);
	});
	test('there is nothing outside the ball', () => {
		expect(firstPush({ strike: 0, dip: 45, rake: 90 }, 0.9, 0.9)).toBeNull();
	});
});

describe('sinking plates', () => {
	const { slabs } = JSON.parse(
		readFileSync(new URL('../../../static/geology/slabs.json', import.meta.url), 'utf8')
	) as SlabFile;
	const slab = (id: string) => slabs.find((s) => s.id === id)!;

	test('triangles point at real points', () => {
		for (const s of slabs) {
			expect(s.triangles.length % 3).toBe(0);
			expect(Math.max(...s.triangles)).toBeLessThan(s.points.length / 3);
		}
	});
	test('the Philippine Sea slab deepens westward', () => {
		const east = slabDepth(slab('philippines'), 126.6, 8.5)!;
		const west = slabDepth(slab('philippines'), 126, 8.5)!;
		expect(west).toBeGreaterThan(east);
	});
	test('knows which plate a quake broke in', () => {
		// 600 km under the Celebes Sea there is only one candidate.
		const deep = slabOfQuake(slabs, { lon: 123.4, lat: 4.4, depth: 600 });
		expect(deep === null || deep.id === 'halmahera').toBe(true);
		// A shallow quake on land in Bohol is in the crust, not in any slab.
		expect(slabOfQuake(slabs, { lon: 124.1, lat: 9.9, depth: 10 })).toBeNull();
	});
});

describe('tour', () => {
	const quake = (id: string, time: number, mag: number, depth: number) =>
		({ id, time, mag, depth, lat: 10, lon: 124 }) as Quake;
	const landmark = { title: 'X', time: 0, deaths: 100, media: {} } as unknown as NotableEvent;

	test('visits each quake once, now first, then the ones people remember', () => {
		const a = quake('a', 3, 4, 10);
		const b = quake('b', 2, 6, 500);
		const stops = tourStops([a, b], [b], [landmark], 'last 7 days');
		expect(stops.map((s) => s.quake?.id ?? s.event?.title)).toEqual(['a', 'b', 'X']);
		expect(stops[2].caption).toBe('1970: 100 lives lost');
	});
	test('still runs when the map is empty', () => {
		expect(tourStops([], [], [landmark], 'last 24 hours')).toHaveLength(1);
		expect(tourStops([], [], [], 'last 24 hours')).toEqual([]);
	});
});
