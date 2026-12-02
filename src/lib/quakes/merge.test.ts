/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { distanceKm, mergeRecords, rankOf, type SourceRecord, type StoredQuake } from './merge.js';

const T0 = Date.UTC(2026, 5, 1, 12, 0, 0);

function rec(sourceKey: string, over: Partial<SourceRecord> = {}): SourceRecord {
	return {
		sourceKey,
		time: T0,
		lat: 9,
		lon: 126,
		depth: 30,
		mag: 4.5,
		magType: 'mb',
		region: 'MINDANAO, PHILIPPINES',
		author: sourceKey.startsWith('usgs:') ? 'us' : 'EMSC',
		updated: T0,
		...over
	};
}

/** Turn a merge result into the "existing" input of the next merge, like the database would. */
function stored(...results: ReturnType<typeof mergeRecords>[]): StoredQuake[] {
	const all = new Map<string, StoredQuake>();
	for (const r of results) for (const q of r.changed) all.set(q.id, q);
	return [...all.values()];
}

describe('distanceKm', () => {
	test('one degree of latitude is ~111 km', () => {
		expect(distanceKm({ lat: 0, lon: 120 }, { lat: 1, lon: 120 })).toBeCloseTo(111.19, 1);
	});
});

describe('rankOf', () => {
	test('PHIVOLCS beats USGS beats other agencies', () => {
		expect(rankOf({ sourceKey: 'emsc:1', author: 'PIVS' })).toBe(0);
		expect(rankOf({ sourceKey: 'usgs:1', author: 'us' })).toBe(1);
		expect(rankOf({ sourceKey: 'emsc:2', author: 'BMKG' })).toBe(2);
	});
});

describe('mergeRecords', () => {
	test('two agencies reporting the same quake become one earthquake', () => {
		const result = mergeRecords(
			[],
			[
				rec('usgs:a', { time: T0 + 4_000, lat: 9.2, mag: 4.7 }), // 4 s and ~22 km apart
				rec('emsc:a', { author: 'BMKG' })
			]
		);
		expect(result.changed).toHaveLength(1);
		expect(result.changed[0].sources.sort()).toEqual(['emsc:a', 'usgs:a']);
	});

	test('shows the most trusted agency: PHIVOLCS over USGS', () => {
		const [q] = mergeRecords(
			[],
			[rec('usgs:a', { mag: 4.9, author: 'us' }), rec('emsc:a', { mag: 4.4, author: 'PIVS' })]
		).changed;
		expect(q.source).toBe('emsc:a');
		expect(q.mag).toBe(4.4);
		expect(q.rank).toBe(0);
	});

	test('shows USGS over other agencies relayed by EMSC', () => {
		const [q] = mergeRecords(
			[],
			[rec('emsc:a', { author: 'BMKG', mag: 4.6 }), rec('usgs:a', { mag: 4.8 })]
		).changed;
		expect(q.source).toBe('usgs:a');
		expect(q.mag).toBe(4.8);
	});

	test('quakes too far apart in time or space stay separate', () => {
		const result = mergeRecords(
			[],
			[
				rec('usgs:a'),
				rec('emsc:late', { time: T0 + 31_000 }), // 31 s later
				rec('emsc:far', { lat: 11 }) // ~222 km away
			]
		);
		expect(result.changed).toHaveLength(3);
	});

	test('quakes with very different magnitudes stay separate', () => {
		const result = mergeRecords([], [rec('usgs:a', { mag: 6.5 }), rec('emsc:b', { mag: 4.0 })]);
		expect(result.changed).toHaveLength(2);
	});

	test('two records from the same agency are never merged (e.g. an aftershock)', () => {
		const result = mergeRecords(
			[],
			[rec('emsc:main', { mag: 5.0 }), rec('emsc:after', { time: T0 + 10_000, mag: 4.2 })]
		);
		expect(result.changed).toHaveLength(2);
	});

	test('a third agency record joins the right earthquake, not the aftershock', () => {
		const first = mergeRecords(
			[],
			[rec('emsc:main', { mag: 5.0 }), rec('emsc:after', { time: T0 + 20_000, mag: 4.2 })]
		);
		const second = mergeRecords(stored(first), [rec('usgs:main', { time: T0 + 2_000, mag: 5.1 })]);
		expect(second.links).toEqual([{ sourceKey: 'usgs:main', quakeId: 'emsc:main' }]);
	});

	test('re-importing the same records changes nothing', () => {
		const records = [rec('usgs:a'), rec('emsc:a', { author: 'PIVS' })];
		const first = mergeRecords([], records);
		const again = mergeRecords(stored(first), records);
		expect(again.changed).toHaveLength(0);
		expect(again.links).toHaveLength(0);
	});

	test('a revision of the shown record updates the earthquake', () => {
		const first = mergeRecords([], [rec('emsc:a', { author: 'PIVS', depth: 30 })]);
		const revised = mergeRecords(stored(first), [
			rec('emsc:a', { author: 'PIVS', depth: 45, updated: T0 + 3_600_000 })
		]);
		expect(revised.changed).toHaveLength(1);
		expect(revised.changed[0].depth).toBe(45);
	});

	test('an older copy of the shown record is ignored', () => {
		const first = mergeRecords([], [rec('emsc:a', { depth: 45, updated: T0 + 1000 })]);
		const stale = mergeRecords(stored(first), [rec('emsc:a', { depth: 30, updated: T0 })]);
		expect(stale.changed).toHaveLength(0);
	});

	test('does not modify its inputs', () => {
		const first = mergeRecords([], [rec('usgs:a')]);
		const existing = stored(first);
		const snapshot = JSON.stringify(existing);
		mergeRecords(existing, [rec('emsc:a', { author: 'PIVS' })]);
		expect(JSON.stringify(existing)).toBe(snapshot);
	});

	test('the id stays stable when a better record takes over', () => {
		const first = mergeRecords([], [rec('usgs:a')]);
		const second = mergeRecords(stored(first), [rec('emsc:a', { author: 'PIVS' })]);
		expect(second.changed[0].id).toBe('usgs:a');
		expect(second.changed[0].source).toBe('emsc:a');
	});
});
