/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import {
	lngLatDepthToMercator,
	packFilterMinutes,
	packQuakeColors,
	packQuakeGeometry,
	pickQuakeAtPoint,
	projectMercatorToScreen
} from './gpu-buffers.js';
import type { Quake } from '#lib/quakes/types.js';

function makeQuake(id: string, over: Partial<Quake> = {}): Quake {
	return {
		id,
		source: id,
		time: Date.UTC(2026, 11, 1, 0, 0, 0),
		lat: 14.6,
		lon: 121.0,
		depth: 50,
		mag: 5.2,
		magType: 'Mw',
		region: 'LUZON, PHILIPPINES',
		author: 'PIVS',
		updated: Date.UTC(2026, 11, 1, 0, 0, 0),
		...over
	};
}

describe('GPU Mercator buffer packer & screen-space picker', () => {
	test('converts lng/lat/depth into MapLibre Mercator space accurately', () => {
		const [x0, y0, z0] = lngLatDepthToMercator(0, 0, 0, true, 2);
		expect(x0).toBeCloseTo(0.5, 6);
		expect(y0).toBeCloseTo(0.5, 6);
		expect(z0).toBe(0);

		const [mx, my, mz] = lngLatDepthToMercator(121, 14.6, 100, true, 2);
		expect(mx).toBeCloseTo((121 + 180) / 360, 6);
		expect(my).toBeGreaterThan(0.45);
		expect(my).toBeLessThan(0.5);
		// 100 km * 2x exaggeration = -200,000 m underground -> negative z
		expect(mz).toBeLessThan(-0.004);
		expect(mz).toBeGreaterThan(-0.006);

		// Flat mode sets z = 0
		const [, , zFlat] = lngLatDepthToMercator(121, 14.6, 100, false, 2);
		expect(zFlat).toBe(0);
	});

	test('packs geometry, section-dimmed colors, and time filter minutes with zero NaNs', () => {
		const q1 = makeQuake('a', { mag: 2.5, depth: 10, time: 600_000 });
		const q2 = makeQuake('b', { mag: 6.4, depth: 300, time: 1_200_000 });
		const geom = packQuakeGeometry([q1, q2], true, 2);
		expect(geom.length).toBe(2);
		expect(geom.positions.length).toBe(6);
		expect(geom.surfacePositions[2]).toBe(0);
		expect(geom.positions[5]).toBeLessThan(geom.positions[2]); // deeper quake has more negative z
		expect(geom.radii[1]).toBeGreaterThan(geom.radii[0]);

		const inside = new Set(['b']);
		const colors = packQuakeColors([q1, q2], inside, false);
		expect(colors.fillColors[3]).toBe(40); // dimmed outside section
		expect(colors.fillColors[7]).toBe(235); // full alpha inside section
		expect(colors.dropColors[3]).toBe(8);
		expect(colors.dropColors[7]).toBe(30);

		const mins = packFilterMinutes([q1, q2], 0);
		expect(mins[0]).toBeCloseTo(10, 4);
		expect(mins[1]).toBeCloseTo(20, 4);
	});

	test('projects Mercator coordinates and picks visible topmost quake within hit radius', () => {
		// Identity matrix maps Mercator [0..1] directly into NDC [0..1]
		const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
		const pt = projectMercatorToScreen(identity, 0, 0, 0, 1000, 800);
		expect(pt).toEqual([500, 400]);

		const q1 = makeQuake('small', { lon: 0, lat: 0, depth: 0, mag: 3.0, time: 60_000 });
		const q2 = makeQuake('hidden', { lon: 0, lat: 0, depth: 0, mag: 7.0, time: 600_000 });
		const geom = packQuakeGeometry([q1, q2], false, 2);
		const filter = packFilterMinutes([q1, q2], 0);
		const [sx, sy] = projectMercatorToScreen(
			identity,
			geom.positions[0],
			geom.positions[1],
			0,
			1000,
			800
		)!;

		// Time filter excludes q2 (10 min), so q1 (1 min) must be picked
		expect(pickQuakeAtPoint(sx + 2, sy - 2, geom, filter, [0, 5], identity, 1000, 800, 1, 6)).toBe(
			0
		);
		// Widening time filter includes q2 (higher index / bigger mag) -> q2 wins
		expect(pickQuakeAtPoint(sx + 2, sy - 2, geom, filter, [0, 15], identity, 1000, 800, 1, 6)).toBe(
			1
		);
		// Far away click returns -1
		expect(pickQuakeAtPoint(10, 10, geom, filter, [0, 15], identity, 1000, 800, 1, 6)).toBe(-1);
	});

	test('packs 45,000 full-history quakes into GPU TypedArrays in under 40ms on CPU', () => {
		const bigSet: Quake[] = new Array(45_000);
		for (let i = 0; i < 45_000; i++) {
			bigSet[i] = makeQuake(`q${i}`, {
				lon: 116 + (i % 120) * 0.1,
				lat: 5 + (i % 160) * 0.1,
				depth: i % 650,
				mag: 2 + (i % 50) * 0.1,
				time: i * 60_000
			});
		}
		const t0 = performance.now();
		const geom = packQuakeGeometry(bigSet, true, 2);
		const colors = packQuakeColors(bigSet, null, true);
		const filter = packFilterMinutes(bigSet, 0);
		const elapsed = performance.now() - t0;

		expect(geom.length).toBe(45_000);
		expect(colors.fillColors.length).toBe(180_000);
		expect(filter.length).toBe(45_000);
		expect(elapsed).toBeLessThan(40);
	});
});
