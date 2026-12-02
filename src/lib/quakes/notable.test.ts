/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import {
	findNotableForQuake,
	findQuakeForNotable,
	formatDamage,
	formatMmi,
	formatPhpMillions,
	formatUsdMillions,
	toTodaysPesos,
	type NotableEvent
} from './notable.js';
import type { Quake } from './types.js';
import cpi from './cpi.json' with { type: 'json' };

const BOHOL: NotableEvent = {
	id: 'noaa:1001',
	title: '2013 Bohol Earthquake',
	time: Date.parse('2013-10-15T00:12:32Z'),
	lat: 9.88,
	lon: 124.12,
	depth: 19,
	mag: 7.1,
	usgsId: 'usb000kdb4',
	deaths: 222,
	damageMillionsUsd: 51.8,
	tier: 'landmark'
};

const BOHOL_QUAKE: Quake = {
	id: 'usgs:usb000kdb4',
	source: 'usgs:usb000kdb4',
	time: Date.parse('2013-10-15T00:12:32Z'),
	lat: 9.88,
	lon: 124.12,
	depth: 19,
	mag: 7.1,
	magType: 'mww',
	region: '4 km SE of Sagbayan, Philippines',
	author: 'us',
	updated: Date.parse('2013-10-15T00:12:32Z')
};

describe('notable matching and formatting', () => {
	test('matches by USGS id and by spatiotemporal proximity', () => {
		expect(findNotableForQuake(BOHOL_QUAKE, [BOHOL])?.id).toBe('noaa:1001');
		const emscCopy = {
			...BOHOL_QUAKE,
			id: 'emsc:abc',
			source: 'emsc:abc',
			time: BOHOL.time + 8000
		};
		expect(findNotableForQuake(emscCopy, [BOHOL])?.id).toBe('noaa:1001');
		expect(findQuakeForNotable(BOHOL, [BOHOL_QUAKE])?.id).toBe('usgs:usb000kdb4');
	});

	test("formats damage in today's pesos, and Roman MMI numerals", () => {
		const at = (year: number) => Date.UTC(year, 6, 1);
		const { value: latest } = cpi.latest;
		const rate = cpi.usdPhp.rate;
		// Bohol 2013: US dollars of 2013 → today's dollars (US CPI) → pesos at this month's rate.
		const bohol = formatDamage({ damageMillionsUsd: 51.8, time: at(2013) })!;
		expect(bohol.note).toBe('Recorded as USD 51.8M in 2013');
		expect(bohol.adjusted).toBe(true);
		const expected = ((51.8 * latest) / cpi.annual['2013']) * rate;
		expect(toTodaysPesos(51.8, 2013)).toBeCloseTo(expected, 6);
		expect(bohol.value).toBe(formatPhpMillions(expected));
		expect(formatPhpMillions(4741)).toBe('₱4.74 billion');
		expect(formatPhpMillions(951.2)).toBe('₱951 million');
		// A NOAA damage class becomes a rough peso range.
		const severe = formatDamage({ damageOrder: 3, time: at(1937) })!;
		expect(severe.note).toBe('Severe: recorded as USD 5M–24M in 1937');
		expect(severe.value).toMatch(/^₱[\d.]+–[\d.]+ (million|billion)$/);
		// Before 1913 there is no index to adjust by, so the figure stays as recorded.
		expect(formatDamage({ damageOrder: 3, time: at(1902) })).toEqual({
			value: 'Severe',
			note: 'Recorded as USD 5M–24M in 1902, too early to adjust',
			adjusted: false
		});
		expect(formatDamage({ time: at(2000) })).toBeNull();
		expect(formatUsdMillions(1250)).toBe('USD 1.25B');
		expect(formatMmi(8.6)).toBe('MMI IX');
	});
});
