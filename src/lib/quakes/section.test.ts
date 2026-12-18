/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { projectOntoSection, sectionLengthKm, swathPolygon, type Section } from './section.js';
import type { Quake } from './types.js';

function quake(id: string, lon: number, lat: number, depth = 10): Quake {
	return {
		id,
		source: id,
		time: 0,
		lat,
		lon,
		depth,
		mag: 4,
		magType: 'mb',
		region: '',
		author: 'PIVS',
		updated: 0
	};
}

// A 1-degree west→east line along the equator: ~111 km long.
const equator: Section = {
	id: 't',
	name: 'test',
	description: '',
	a: [120, 0],
	b: [121, 0],
	halfWidthKm: 20
};

describe('cross-section geometry & projection', () => {
	test('computes section length and cosine latitude shrinkage accurately', () => {
		expect(sectionLengthKm(equator)).toBeCloseTo(111.32, 1);
		const at60: Section = { ...equator, a: [120, 60], b: [121, 60] };
		expect(sectionLengthKm(at60)).toBeCloseTo(111.32 * 0.5, 0);
	});

	test('projects along-line distance, signed offset, A→B sorting, and reversed east→west lines', () => {
		const points = projectOntoSection(
			[
				quake('far', 120.9, 0),
				quake('near', 120.1, 0),
				quake('midN', 120.5, 0.1),
				quake('midS', 120.5, -0.1)
			],
			equator
		);
		expect(points.map((p) => p.quake.id)).toEqual(['near', 'midN', 'midS', 'far']);
		expect(points[1].along).toBeCloseTo(55.66, 1);
		expect(points[1].offset).toBeGreaterThan(0); // left of A→B is north
		expect(points[2].offset).toBeLessThan(0); // right of A→B is south

		const reversed: Section = { ...equator, a: [121, 0], b: [120, 0] };
		const [rev] = projectOntoSection([quake('q', 120.25, 0)], reversed);
		expect(rev.along).toBeCloseTo(111.32 * 0.75, 1);
	});

	test('filters out quakes outside swath, beyond endpoints, and on zero-length lines', () => {
		const inside = quake('in', 120.5, 0.1);
		const outside = quake('out', 120.5, 0.5);
		const beyondB = quake('past', 121.2, 0);
		expect(projectOntoSection([inside, outside, beyondB], equator).map((p) => p.quake.id)).toEqual([
			'in'
		]);

		const dot: Section = { ...equator, b: equator.a };
		expect(projectOntoSection([quake('q', 120, 0)], dot)).toEqual([]);
	});

	test('builds swath polygon corners half-width on either side of the line', () => {
		const [aLeft, , , aRight] = swathPolygon(equator);
		expect(aLeft[1]).toBeCloseTo(20 / 110.57, 4);
		expect(aRight[1]).toBeCloseTo(-20 / 110.57, 4);
		expect(aLeft[0]).toBeCloseTo(120, 6);
	});
});
