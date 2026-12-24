/**
 * Builds src/lib/places/places.json: every Philippine province, city and municipality with
 * its coordinates. The site uses it to say where a quake struck ("18 km SW of Glan,
 * Sarangani"), to search for a place, and to work out which quake a headline is about.
 *
 *   bun run data:places
 *
 * Source: Wikidata (CC0), through its public query service.
 */
import { mkdir } from 'node:fs/promises';

const ENDPOINT = 'https://query.wikidata.org/sparql';
const OUT = 'src/lib/places/places.json';

/** Names that are the same in every language are stored as "mul" on Wikidata, not "en". */
const LABELS = 'SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul,tl,ceb". }';

/** Q24746: province of the Philippines. */
const PROVINCES = `SELECT ?p ?pLabel (SAMPLE(?c) AS ?at) WHERE {
	?p wdt:P31 wd:Q24746; wdt:P625 ?c.
	FILTER NOT EXISTS { ?p wdt:P576 ?dissolved }
	${LABELS}
} GROUP BY ?p ?pLabel`;

/** Q104157: city of the Philippines (with its subclasses); Q24764: municipality. */
const towns = (
	type: string
) => `SELECT ?p ?pLabel (SAMPLE(?c) AS ?at) (MAX(?n) AS ?pop) (SAMPLE(?pr) AS ?prov) WHERE {
	?p ${type}; wdt:P625 ?c.
	FILTER NOT EXISTS { ?p wdt:P576 ?dissolved }
	OPTIONAL { ?p wdt:P1082 ?n }
	OPTIONAL { ?p wdt:P131 ?pr. ?pr wdt:P31 wd:Q24746 }
	${LABELS}
} GROUP BY ?p ?pLabel`;

interface Binding {
	p: { value: string };
	pLabel: { value: string };
	at: { value: string };
	pop?: { value: string };
	prov?: { value: string };
}

async function query(sparql: string): Promise<Binding[]> {
	const res = await fetch(`${ENDPOINT}?${new URLSearchParams({ query: sparql })}`, {
		headers: {
			accept: 'application/sparql-results+json',
			'user-agent': 'Mozilla/5.0 (compatible; open data script)'
		},
		signal: AbortSignal.timeout(40_000)
	});
	if (!res.ok) throw new Error(`Wikidata responded ${res.status}`);
	return ((await res.json()) as { results: { bindings: Binding[] } }).results.bindings;
}

/** "Point(125.1 6.1)" → [125.1, 6.1], rounded to about 100 m. */
function point(wkt: string): [number, number] {
	const [lon, lat] = wkt.slice(6, -1).split(' ').map(Number);
	return [Math.round(lon * 1000) / 1000, Math.round(lat * 1000) / 1000];
}
/** Inside the country's own box: a few Wikidata coordinates are typos on other continents. */
const inCountry = ([lon, lat]: [number, number]) =>
	lon > 114 && lon < 127.5 && lat > 4.4 && lat < 21.5;

const [provinces, cities, municipalities] = await Promise.all([
	query(PROVINCES),
	query(towns('wdt:P31/wdt:P279* wd:Q104157')),
	query(towns('wdt:P31 wd:Q24764'))
]);

const provinceName = new Map(provinces.map((b) => [b.p.value, b.pLabel.value]));

/** [name, kind, lon, lat, population in thousands, province]: arrays keep the file small. */
type Row = [string, 'p' | 'c' | 'm', number, number, number, string];
const rows = new Map<string, Row>();
const skipped: string[] = [];
function add(b: Binding, kind: Row[1]) {
	const name = b.pLabel.value.replace(/^City of /, '');
	const at = point(b.at.value);
	if (/^Q\d+$/.test(name) || !inCountry(at)) return void skipped.push(name);
	if (rows.has(b.p.value)) return;
	rows.set(b.p.value, [
		name,
		kind,
		...at,
		Math.round(Number(b.pop?.value ?? 0) / 1000),
		(b.prov && provinceName.get(b.prov.value)) ?? ''
	]);
}
for (const b of provinces) add(b, 'p');
for (const b of cities) add(b, 'c');
for (const b of municipalities) add(b, 'm');

const order = { p: 0, c: 1, m: 2 };
const list = [...rows.values()].sort(
	(a, b) => order[a[1]] - order[b[1]] || a[0].localeCompare(b[0])
);
await mkdir('src/lib/places', { recursive: true });
await Bun.write(OUT, `[\n${list.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`);
const count = (k: Row[1]) => list.filter((r) => r[1] === k).length;
console.log(
	`${OUT}: ${count('p')} provinces, ${count('c')} cities, ${count('m')} municipalities, ${(Bun.file(OUT).size / 1024).toFixed(0)} KB; skipped ${skipped.length}: ${skipped.slice(0, 8).join(', ')}`
);
