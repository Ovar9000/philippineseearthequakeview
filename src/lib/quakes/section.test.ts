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

describe('sectionLengthKm', () => {
	test('one degree of longitude at the equator is ~111 km', () => {
		expect(sectionLengthKm(equator)).toBeCloseTo(111.32, 1);
	});

	test('longitude degrees shrink with latitude', () => {
		const at60: Section = { ...equator, a: [120, 60], b: [121, 60] };
		expect(sectionLengthKm(at60)).toBeCloseTo(111.32 * 0.5, 0);
	});
});

describe('projectOntoSection', () => {
	test('measures distance along the line from A', () => {
		const [p] = projectOntoSection([quake('mid', 120.5, 0)], equator);
		expect(p.along).toBeCloseTo(55.66, 1);
		expect(p.offset).toBeCloseTo(0, 5);
	});

	test('keeps quakes inside the swath and drops the rest', () => {
		const inside = quake('in', 120.5, 0.1); // ~11 km north of the line
		const outside = quake('out', 120.5, 0.5); // ~55 km north, beyond 20 km
		const beyondB = quake('past', 121.2, 0); // past the end of the line
		const ids = projectOntoSection([inside, outside, beyondB], equator).map((p) => p.quake.id);
		expect(ids).toEqual(['in']);
	});

	test('offset is positive to the left of A→B', () => {
		const [north] = projectOntoSection([quake('n', 120.5, 0.1)], equator);
		const [south] = projectOntoSection([quake('s', 120.5, -0.1)], equator);
		expect(north.offset).toBeGreaterThan(0);
		expect(south.offset).toBeLessThan(0);
	});

	test('works when the line runs east to west', () => {
		const reversed: Section = { ...equator, a: [121, 0], b: [120, 0] };
		const [p] = projectOntoSection([quake('q', 120.25, 0)], reversed);
		expect(p.along).toBeCloseTo(111.32 * 0.75, 1);
	});

	test('sorts results from A to B', () => {
		const points = projectOntoSection(
			[quake('far', 120.9, 0), quake('near', 120.1, 0), quake('mid', 120.5, 0)],
			equator
		);
		expect(points.map((p) => p.quake.id)).toEqual(['near', 'mid', 'far']);
	});

	test('a zero-length line returns nothing', () => {
		const dot: Section = { ...equator, b: equator.a };
		expect(projectOntoSection([quake('q', 120, 0)], dot)).toEqual([]);
	});
});

describe('swathPolygon', () => {
	test('corners sit half-width either side of the line', () => {
		const [aLeft, , , aRight] = swathPolygon(equator);
		// 20 km north/south of the equator is ~0.181 degrees of latitude.
		expect(aLeft[1]).toBeCloseTo(20 / 110.57, 4);
		expect(aRight[1]).toBeCloseTo(-20 / 110.57, 4);
		expect(aLeft[0]).toBeCloseTo(120, 6);
	});
});
