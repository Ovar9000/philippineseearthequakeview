/**
 * Builds src/lib/quakes/cpi.json: the US Consumer Price Index (CPI-U, all items, US city
 * average, not seasonally adjusted; BLS series CUUR0000SA0), used to show NOAA's damage
 * figures (US dollars at the time of each quake) in today's dollars.
 *
 * - `annual`: yearly averages from 1913 (where the series starts). BLS's own annual average
 *   where it publishes one, otherwise the mean of the year's months. The current year,
 *   still incomplete, averages the months so far.
 * - `latest`: the newest monthly value, which "today's dollars" means.
 * - `usdPhp`: pesos per US dollar, averaged over that same month (European Central Bank
 *   reference rates, via the Frankfurter API), to turn today's dollars into today's pesos.
 *
 * Run: bun scripts/build-cpi.ts [--refresh]   (the keyless BLS API allows 10 years per
 * request and 25 requests a day, so each decade's answer is cached in data/cache and only
 * the current decade is fetched again; --refresh fetches them all)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SERIES = 'CUUR0000SA0';
const OUT = join(import.meta.dir, '..', 'src', 'lib', 'quakes', 'cpi.json');
const CACHE_DIR = join(import.meta.dir, '..', 'data', 'cache');
const FIRST = 1913;
const now = new Date().getUTCFullYear();

type Row = { year: string; period: string; value: string };
const byYear = new Map<number, Map<string, number>>();

type Answer = { status: string; message: string[]; Results?: { series: { data: Row[] }[] } };
mkdirSync(CACHE_DIR, { recursive: true });

async function decade(start: number): Promise<Answer> {
	const end = start + 9;
	const file = join(CACHE_DIR, `bls-cpi-${start}.json`);
	// Past decades never change; the current one gets a new month every few weeks.
	if (existsSync(file) && end < now && !process.argv.includes('--refresh'))
		return JSON.parse(readFileSync(file, 'utf8')) as Answer;
	const res = await fetch('https://api.bls.gov/publicAPI/v1/timeseries/data/', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			seriesid: [SERIES],
			startyear: String(start),
			endyear: String(end)
		})
	});
	const body = (await res.json()) as Answer;
	if (body.status !== 'REQUEST_SUCCEEDED') {
		// Over the daily limit: fall back to the last answer we kept, if any.
		if (existsSync(file)) {
			console.warn(
				`BLS refused ${start}–${end} (${body.message.join(' ')}); using the cached copy`
			);
			return JSON.parse(readFileSync(file, 'utf8')) as Answer;
		}
		throw new Error(`BLS: ${body.message.join(' ')}`);
	}
	writeFileSync(file, JSON.stringify(body));
	return body;
}

for (let start = FIRST; start <= now; start += 10) {
	const body = await decade(start);
	for (const r of body.Results!.series[0].data) {
		const v = Number(r.value);
		// BLS marks months it never collected (e.g. October 2025, during the shutdown) "-".
		if (!Number.isFinite(v)) continue;
		const y = Number(r.year);
		if (!byYear.has(y)) byYear.set(y, new Map());
		byYear.get(y)!.set(r.period, v);
	}
}

const annual: Record<string, number> = {};
let latest: { year: number; month: number; value: number } | null = null;
for (const [year, months] of [...byYear].sort((a, b) => a[0] - b[0])) {
	const monthly = [...months].filter(([p]) => p !== 'M13');
	const official = months.get('M13');
	if (official) annual[year] = official;
	else if (monthly.length > 0)
		annual[year] = Number((monthly.reduce((s, [, v]) => s + v, 0) / monthly.length).toFixed(3));
	for (const [p, value] of monthly) {
		const month = Number(p.slice(1));
		if (!latest || year > latest.year || (year === latest.year && month > latest.month))
			latest = { year, month, value };
	}
}
if (!latest) throw new Error('BLS returned no data');

// Pesos per dollar over the same month as the price index, so both say "today" alike.
const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = new Date(Date.UTC(latest.year, latest.month, 0)).getUTCDate();
const from = `${latest.year}-${pad(latest.month)}-01`;
const to = `${latest.year}-${pad(latest.month)}-${pad(lastDay)}`;
const fx = await fetch(`https://api.frankfurter.dev/v1/${from}..${to}?base=USD&symbols=PHP`);
if (!fx.ok) throw new Error(`Frankfurter: ${fx.status}`);
const fxDays = Object.values(
	((await fx.json()) as { rates: Record<string, { PHP: number }> }).rates
);
if (fxDays.length === 0) throw new Error(`No USD/PHP rates for ${from}..${to}`);
const usdPhp = {
	rate: Number((fxDays.reduce((s, d) => s + d.PHP, 0) / fxDays.length).toFixed(3)),
	days: fxDays.length,
	source: 'European Central Bank reference rates (via Frankfurter)'
};

writeFileSync(
	OUT,
	JSON.stringify(
		{
			source: `US Bureau of Labor Statistics, CPI-U (${SERIES})`,
			fetched: new Date().toISOString().slice(0, 10),
			latest,
			usdPhp,
			annual
		},
		null,
		'\t'
	) + '\n'
);
console.log(
	`Wrote ${OUT}: ${Object.keys(annual).length} years, latest ${latest.year}-${latest.month} = ${latest.value}, USD 1 = PHP ${usdPhp.rate} (${usdPhp.days} days)`
);
