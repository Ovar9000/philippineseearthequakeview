/**
 * The guided tour: which quakes it visits, and why each is worth a stop.
 * It starts with what is happening now and ends with the ones people remember.
 */
import type { NotableEvent } from './notable.js';
import type { Quake } from './types.js';

export type TourStop = { caption: string } & (
	{ quake: Quake; event?: undefined } | { event: NotableEvent; quake?: undefined }
);

const LANDMARKS = 4;

export function tourStops(
	quakes: Quake[],
	/** Quakes in the news, most covered first. */
	inTheNews: Quake[],
	notable: NotableEvent[],
	period: string
): TourStop[] {
	const stops: TourStop[] = [];
	const visited = new Set<string>();
	const visit = (quake: Quake | undefined, caption: string) => {
		if (!quake || visited.has(quake.id)) return;
		visited.add(quake.id);
		stops.push({ quake, caption });
	};
	const top = (value: (q: Quake) => number) =>
		quakes.reduce<Quake | undefined>((a, q) => (!a || value(q) > value(a) ? q : a), undefined);

	visit(
		top((q) => q.time),
		'The latest quake'
	);
	visit(
		top((q) => q.mag),
		`The strongest, ${period}`
	);
	visit(inTheNews[0], 'The quake most in the news');
	visit(
		top((q) => q.depth),
		`The deepest, ${period}`
	);

	const landmarks = notable
		.filter((e) => e.media)
		.sort((a, b) => (b.deaths ?? 0) - (a.deaths ?? 0))
		.slice(0, LANDMARKS)
		.sort((a, b) => b.time - a.time);
	for (const event of landmarks) {
		const year = new Date(event.time).getUTCFullYear();
		const lost = event.deaths?.toLocaleString('en');
		stops.push({ event, caption: lost ? `${year}: ${lost} lives lost` : event.title });
	}
	return stops;
}
