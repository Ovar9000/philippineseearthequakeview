/** The numbers behind the site's daily summary. Kept apart from the wording so it can be tested. */
import type { Quake } from '../quakes/types.js';
import type { Activity } from './types.js';

const DAY = 86_400_000;

const strongest = (list: Quake[]) =>
	list.reduce<Quake | null>((a, q) => (!a || q.mag > a.mag ? q : a), null);

/** `quakes` must cover the last 30 days. */
export function summarise(
	quakes: Quake[],
	felt: { quakeId: string; felt: number }[],
	now: number
): Activity {
	const since = (days: number) => quakes.filter((q) => q.time > now - days * DAY && q.time <= now);
	const day = since(1);
	const week = since(7);
	const byId = new Map(week.map((q) => [q.id, q]));
	const top = felt.find((f) => byId.has(f.quakeId));
	return {
		day: day.length,
		week: week.length,
		usualWeek: Math.round((since(28).length - week.length) / 3),
		strongestDay: strongest(day),
		strongestWeek: strongest(week),
		mostFelt: top ? { quake: byId.get(top.quakeId)!, felt: top.felt } : null
	};
}

/** How this week compares, in words. Small differences are normal, so they count as usual. */
export function compareWeek(a: Pick<Activity, 'week' | 'usualWeek'>): 'more' | 'fewer' | 'usual' {
	if (a.usualWeek === 0) return 'usual';
	const ratio = a.week / a.usualWeek;
	return ratio > 1.35 ? 'more' : ratio < 0.65 ? 'fewer' : 'usual';
}
