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

describe('quake deduplication & agency ranking', () => {
	test('computes spherical distance and agency precedence (PHIVOLCS > USGS > others)', () => {
		expect(distanceKm({ lat: 0, lon: 120 }, { lat: 1, lon: 120 })).toBeCloseTo(111.19, 1);
		expect(rankOf({ sourceKey: 'emsc:1', author: 'PIVS' })).toBe(0);
		expect(rankOf({ sourceKey: 'usgs:1', author: 'us' })).toBe(1);
		expect(rankOf({ sourceKey: 'emsc:2', author: 'BMKG' })).toBe(2);
	});

	test('merges multi-agency reports of one quake and prefers the highest-trust agency', () => {
		// USGS beats BMKG
		const usgsOverBmkg = mergeRecords(
			[],
			[
				rec('emsc:a', { author: 'BMKG', mag: 4.6 }),
				rec('usgs:a', { time: T0 + 4_000, lat: 9.2, mag: 4.8 })
			]
		);
		expect(usgsOverBmkg.changed).toHaveLength(1);
		expect(usgsOverBmkg.changed[0].sources.sort()).toEqual(['emsc:a', 'usgs:a']);
		expect(usgsOverBmkg.changed[0].source).toBe('usgs:a');
		expect(usgsOverBmkg.changed[0].mag).toBe(4.8);

		// PHIVOLCS beats USGS
		const [pivsOverUsgs] = mergeRecords(
			[],
			[rec('usgs:a', { mag: 4.9, author: 'us' }), rec('emsc:a', { mag: 4.4, author: 'PIVS' })]
		).changed;
		expect(pivsOverUsgs.source).toBe('emsc:a');
		expect(pivsOverUsgs.mag).toBe(4.4);
		expect(pivsOverUsgs.rank).toBe(0);
	});

	test('keeps distinct earthquakes separate across time, space, magnitude, and same-agency aftershocks', () => {
		const farTimeSpace = mergeRecords(
			[],
			[rec('usgs:a'), rec('emsc:late', { time: T0 + 31_000 }), rec('emsc:far', { lat: 11 })]
		);
		expect(farTimeSpace.changed).toHaveLength(3);

		const diffMag = mergeRecords([], [rec('usgs:a', { mag: 6.5 }), rec('emsc:b', { mag: 4.0 })]);
		expect(diffMag.changed).toHaveLength(2);

		const aftershock = mergeRecords(
			[],
			[rec('emsc:main', { mag: 5.0 }), rec('emsc:after', { time: T0 + 10_000, mag: 4.2 })]
		);
		expect(aftershock.changed).toHaveLength(2);
	});

	test('links a third-agency record to the mainshock rather than its aftershock', () => {
		const first = mergeRecords(
			[],
			[rec('emsc:main', { mag: 5.0 }), rec('emsc:after', { time: T0 + 20_000, mag: 4.2 })]
		);
		const second = mergeRecords(stored(first), [rec('usgs:main', { time: T0 + 2_000, mag: 5.1 })]);
		expect(second.links).toEqual([{ sourceKey: 'usgs:main', quakeId: 'emsc:main' }]);
	});

	test('is idempotent on re-import, applies newer revisions, and ignores stale updates', () => {
		const records = [
			rec('usgs:a'),
			rec('emsc:a', { author: 'PIVS', depth: 30, updated: T0 + 1000 })
		];
		const first = mergeRecords([], records);
		const again = mergeRecords(stored(first), records);
		expect(again.changed).toHaveLength(0);
		expect(again.links).toHaveLength(0);

		const revised = mergeRecords(stored(first), [
			rec('emsc:a', { author: 'PIVS', depth: 45, updated: T0 + 3_600_000 })
		]);
		expect(revised.changed).toHaveLength(1);
		expect(revised.changed[0].depth).toBe(45);

		const stale = mergeRecords(stored(revised), [
			rec('emsc:a', { author: 'PIVS', depth: 20, updated: T0 })
		]);
		expect(stale.changed).toHaveLength(0);
	});

	test('preserves input immutability and stable quake id when a higher-rank source takes over', () => {
		const existing = stored(mergeRecords([], [rec('usgs:a')]));
		const snapshot = JSON.stringify(existing);
		const takeover = mergeRecords(existing, [rec('emsc:a', { author: 'PIVS' })]);
		expect(JSON.stringify(existing)).toBe(snapshot);
		expect(takeover.changed[0].id).toBe('usgs:a');
		expect(takeover.changed[0].source).toBe('emsc:a');
	});
});
