import type { Quake, QuakeColumns } from './types.js';

const FIELDS = [
	'id',
	'source',
	'time',
	'lat',
	'lon',
	'depth',
	'mag',
	'magType',
	'region',
	'author',
	'updated'
] as const satisfies readonly (keyof Quake)[];

export function toColumns(quakes: Quake[]): QuakeColumns {
	const cols = Object.fromEntries(FIELDS.map((f) => [f, [] as unknown[]])) as unknown as Record<
		(typeof FIELDS)[number],
		unknown[]
	>;
	for (const q of quakes) for (const f of FIELDS) cols[f].push(q[f]);
	return cols as unknown as QuakeColumns;
}

export function fromColumns(c: QuakeColumns): Quake[] {
	const out: Quake[] = new Array(c.id.length);
	for (let i = 0; i < c.id.length; i++) {
		out[i] = {
			id: c.id[i],
			source: c.source[i],
			time: c.time[i],
			lat: c.lat[i],
			lon: c.lon[i],
			depth: c.depth[i],
			mag: c.mag[i],
			magType: c.magType[i],
			region: c.region[i],
			author: c.author[i],
			updated: c.updated[i]
		};
	}
	return out;
}
