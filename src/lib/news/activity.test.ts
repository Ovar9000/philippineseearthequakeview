/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { compareWeek, summarise } from './activity.js';
import type { Quake } from '../quakes/types.js';

const NOW = Date.UTC(2026, 11, 24);
const DAY = 86_400_000;
const quake = (id: string, daysAgo: number, mag: number) =>
	({ id, mag, time: NOW - daysAgo * DAY }) as Quake;

test('counts the week and compares it with the three before', () => {
	const quakes = [
		quake('today', 0.5, 3),
		quake('week', 5, 5),
		...Array.from({ length: 30 }, (_, i) => quake(`old${i}`, 8 + (i % 20), 6))
	];
	const a = summarise(
		quakes,
		[
			{ quakeId: 'old1', felt: 900 },
			{ quakeId: 'week', felt: 40 }
		],
		NOW
	);
	expect([a.day, a.week, a.usualWeek]).toEqual([1, 2, 10]);
	expect(a.strongestWeek?.id).toBe('week');
	// The most-felt quake must be from this week too.
	expect(a.mostFelt?.quake.id).toBe('week');
	expect(compareWeek(a)).toBe('fewer');
});

test('small differences count as usual', () => {
	expect(compareWeek({ week: 45, usualWeek: 40 })).toBe('usual');
	expect(compareWeek({ week: 80, usualWeek: 40 })).toBe('more');
	expect(compareWeek({ week: 5, usualWeek: 0 })).toBe('usual');
});
