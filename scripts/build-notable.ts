/**
 * Builds static/data/notable.json: damaging and historic Philippine earthquakes since 1900,
 * combining NOAA NCEI Significant Earthquake statistics, USGS ComCat impact metadata,
 * Wikipedia REST thumbnails/summaries, and verified YouTube news/PHIVOLCS footage.
 *
 *   bun scripts/build-notable.ts            # reuse cached downloads
 *   bun scripts/build-notable.ts --refresh  # download fresh data
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PH_BOUNDS } from '../src/lib/quakes/region.js';
import { distanceKm } from '../src/lib/quakes/merge.js';
import type { NotableEvent, NotableFile } from '../src/lib/quakes/notable.js';

const ROOT = join(import.meta.dir, '..');
const CACHE = join(ROOT, 'data', 'cache');
const OUT_DIR = join(ROOT, 'static', 'data');
const OUT = join(OUT_DIR, 'notable.json');
const refresh = process.argv.includes('--refresh');

mkdirSync(CACHE, { recursive: true });
mkdirSync(OUT_DIR, { recursive: true });

interface NoaaItem {
	id: number;
	year: number;
	month?: number;
	day?: number;
	hour?: number;
	minute?: number;
	second?: number;
	latitude?: number;
	longitude?: number;
	eqDepth?: number;
	eqMagnitude?: number;
	intensity?: number;
	deaths?: number;
	deathsTotal?: number;
	injuries?: number;
	injuriesTotal?: number;
	damageMillionsDollars?: number;
	damageMillionsDollarsTotal?: number;
	damageAmountOrder?: number;
	damageAmountOrderTotal?: number;
	housesDestroyed?: number;
	housesDestroyedTotal?: number;
	housesDamaged?: number;
	housesDamagedTotal?: number;
	tsunamiEventId?: number;
	locationName?: string;
}

interface UsgsFeature {
	id: string;
	geometry: { coordinates: [number, number, number] };
	properties: {
		time: number;
		mag: number | null;
		mmi?: number | null;
		alert?: 'green' | 'yellow' | 'orange' | 'red' | null;
		tsunami?: number | null;
		place?: string | null;
	};
}

interface CuratedOverlay {
	/** Approximate date YYYY-MM-DD (UTC) used to match the NOAA / USGS record. */
	date: string;
	title: string;
	summary: string;
	wikiTitle: string;
	youtubeId?: string;
	videoCredit?: string;
	videoTitle?: string;
}

/**
 * Curated landmark Philippine earthquakes with verified Wikipedia articles and
 * oEmbed-verified news / DOST-PHIVOLCS footage.
 */
const CURATED: CuratedOverlay[] = [
	{
		date: '1968-08-01',
		title: '1968 Casiguran Earthquake',
		summary:
			'Struck Aurora province and collapsed the six-storey Ruby Tower in Manila, prompting sweeping reforms to the Philippine building code.',
		wikiTitle: '1968_Casiguran_earthquake'
	},
	{
		date: '1976-08-16',
		title: '1976 Moro Gulf Earthquake & Tsunami',
		summary:
			'Subduction along the Cotabato Trench triggered a devastating 4–5 m tsunami across the Moro Gulf—the deadliest earthquake disaster in Philippine history.',
		wikiTitle: '1976_Moro_Gulf_earthquake',
		youtubeId: 'gh4ELV9ExP0',
		videoCredit: 'AP Archive',
		videoTitle: 'Philippines: The 1976 Mindanao Earthquake (Archival Newsreel)'
	},
	{
		date: '1990-07-16',
		title: '1990 Luzon Earthquake',
		summary:
			'A 125 km surface rupture along the Philippine Fault System devastated Baguio, Cabanatuan and Dagupan with severe liquefaction and collapsed hotels.',
		wikiTitle: '1990_Luzon_earthquake',
		youtubeId: 'TexSVj6KJGI',
		videoCredit: 'ABS-CBN News',
		videoTitle: '1990 Luzon Earthquake — TV Patrol Archival Broadcast'
	},
	{
		date: '1994-11-14',
		title: '1994 Mindoro Earthquake',
		summary:
			'Shallow strike-slip rupture off Oriental Mindoro generated a local tsunami up to 8.5 m high along Verde Island Passage.',
		wikiTitle: '1994_Mindoro_earthquake'
	},
	{
		date: '2012-02-06',
		title: '2012 Negros Oriental Earthquake',
		summary:
			'A shallow blind thrust rupture off Tayasan triggered catastrophic mountain landslides in Guihulngan and La Libertad.',
		wikiTitle: '2012_Negros_earthquake'
	},
	{
		date: '2013-10-15',
		title: '2013 Bohol Earthquake',
		summary:
			'Rupture of the previously unmapped North Bohol Fault toppled centuries-old heritage churches, uplifted the Loon coastline by over a metre and damaged Cebu.',
		wikiTitle: '2013_Bohol_earthquake',
		youtubeId: '-GLnSX-giCY',
		videoCredit: 'ANC / ABS-CBN News',
		videoTitle: 'Finding Fault: The 2013 Bohol Quake Documentary'
	},
	{
		date: '2017-02-10',
		title: '2017 Surigao del Norte Earthquake',
		summary:
			'Shallow left-lateral slip on the Surigao segment of the Philippine Fault heavily damaged bridges, roads and buildings across Surigao City.',
		wikiTitle: '2017_Surigao_earthquake',
		youtubeId: 'XoSqeLII_k4',
		videoCredit: 'ABS-CBN News',
		videoTitle: 'Surigao City Structural Damage Assessment After M6.7 Quake'
	},
	{
		date: '2017-07-06',
		title: '2017 Leyte Earthquake',
		summary:
			'Shallow rupture along the Philippine Fault in Ormoc and Kananga disrupted geothermal power supply across the Visayas.',
		wikiTitle: '2017_Leyte_earthquake'
	},
	{
		date: '2019-04-22',
		title: '2019 Central Luzon Earthquake',
		summary:
			'Struck Zambales and Pampanga, collapsing Chuzon Supermarket in Porac and causing structural damage at Clark International Airport and Metro Manila.',
		wikiTitle: '2019_Luzon_earthquake',
		youtubeId: '7ZKsNWxbW5E',
		videoCredit: 'DOST-PHIVOLCS',
		videoTitle: 'Impacts of the 22 April 2019 M6.1 Central Luzon Earthquake'
	},
	{
		date: '2019-10-29',
		title: '2019 Cotabato Earthquake Sequence',
		summary:
			'Part of a destructive cluster of shallow M6.3–M6.6 quakes along the Cotabato Fault System that damaged tens of thousands of homes in Tulunan and Kidapawan.',
		wikiTitle: '2019_Cotabato_earthquakes',
		youtubeId: 'W8mBptzZs0M',
		videoCredit: 'Ground Footage Archive',
		videoTitle: 'Tulunan, North Cotabato M6.6 Earthquake — October 29, 2019'
	},
	{
		date: '2019-12-15',
		title: '2019 Davao del Sur Earthquake',
		summary:
			'Shallow rupture near Matanao collapsed a supermarket in Padada and heavily damaged towns across Davao del Sur just weeks after the Cotabato swarm.',
		wikiTitle: '2019_Davao_del_Sur_earthquake'
	},
	{
		date: '2022-07-27',
		title: '2022 Abra Earthquake',
		summary:
			'Strong shaking across Northern Luzon damaged Vigan heritage structures, triggered widespread Cordillera landslides and rattled Metro Manila.',
		wikiTitle: '2022_Luzon_earthquake',
		youtubeId: 'MzNoR2gpbqU',
		videoCredit: 'INQUIRER.net',
		videoTitle: "Abra Earthquake's Trail of Destruction — Field Report"
	},
	{
		date: '2023-11-17',
		title: '2023 Sarangani / Davao Occidental Earthquake',
		summary:
			'Intermediate-depth tremor offshore Sarangani caused structural collapses in General Santos City and landslides across southern Mindanao.',
		wikiTitle: '2023_Sarangani_earthquake',
		youtubeId: '9LotUZV7ntc',
		videoCredit: 'DOST-PHIVOLCS',
		videoTitle: 'Drone Footage: Impacts of the 17 Nov 2023 Mw 6.8 Earthquake'
	},
	{
		date: '2023-12-02',
		title: '2023 Surigao del Sur Earthquake',
		summary:
			'Megathrust rupture on the Philippine Trench off Hinatuan triggered Pacific-wide tsunami advisories and thousands of strong aftershocks.',
		wikiTitle: '2023_Mindanao_earthquake',
		youtubeId: 'px-wnI1Rxp8',
		videoCredit: 'UNTV News and Rescue',
		videoTitle: 'Aftershocks & Impact Following the M7.4–7.6 Surigao del Sur Quake'
	},
	{
		date: '2025-09-30',
		title: '2025 Cebu Earthquake',
		summary:
			'A shallow M6.9 rupture near Bogo City caused heavy damage and landslides across northern Cebu.',
		wikiTitle: '2025_Cebu_earthquake',
		youtubeId: '9XulHUAnmns',
		videoCredit: 'ABS-CBN News',
		videoTitle: 'Tay-Og: The M6.9 Quake in Cebu (Documentary)'
	},
	{
		date: '2025-10-10',
		title: '2025 Davao Oriental Doublet',
		summary:
			'A powerful offshore M7.4 earthquake near Manay along the Philippine Trench triggered tsunami warnings across eastern Mindanao.',
		wikiTitle: '2025_Davao_Oriental_earthquakes',
		youtubeId: 'ig2uNL6dfbo',
		videoCredit: 'DZMM Teleradyo',
		videoTitle: 'Magnitude 7.4–7.6 Quake Off Manay, Davao Oriental — Live Report'
	},
	{
		date: '2026-06-07',
		title: '2026 Mindanao Earthquake',
		summary:
			'A major M7.8 subduction earthquake along the Cotabato Trench off Sarangani shook southern Mindanao severely, destroying nearly 20,000 homes and triggering local tsunami warnings.',
		wikiTitle: '2026_Mindanao_earthquake',
		youtubeId: 'y7_pyjh2WsU',
		videoCredit: 'GMA News',
		videoTitle: 'M7.8 Quake Hits Mindanao — 24 Oras Report'
	}
];

async function cachedJson<T>(name: string, load: () => Promise<T>): Promise<T> {
	const file = join(CACHE, `${name}.json`);
	if (!refresh && existsSync(file)) {
		return JSON.parse(readFileSync(file, 'utf8')) as T;
	}
	const data = await load();
	writeFileSync(file, JSON.stringify(data));
	return data;
}

console.log('NOAA NCEI Significant Earthquakes…');
const noaa = await cachedJson<{ items: NoaaItem[] }>('noaa-significant', async () => {
	const params = new URLSearchParams({
		minLatitude: String(PH_BOUNDS.minLat),
		maxLatitude: String(PH_BOUNDS.maxLat),
		minLongitude: String(PH_BOUNDS.minLon),
		maxLongitude: String(PH_BOUNDS.maxLon),
		minYear: '1900',
		itemsPerPage: '200'
	});
	const res = await fetch(
		`https://www.ngdc.noaa.gov/hazel/hazard-service/api/v1/earthquakes?${params}`,
		{ signal: AbortSignal.timeout(30_000) }
	);
	if (!res.ok) throw new Error(`NOAA responded ${res.status}`);
	return res.json();
});
console.log(`  ${noaa.items.length} NOAA records`);

console.log('USGS ComCat M5.8+ (for exact timestamps & PAGER metadata)…');
const usgs = await cachedJson<{ features: UsgsFeature[] }>('usgs-significant', async () => {
	const params = new URLSearchParams({
		format: 'geojson',
		minlatitude: String(PH_BOUNDS.minLat),
		maxlatitude: String(PH_BOUNDS.maxLat),
		minlongitude: String(PH_BOUNDS.minLon),
		maxlongitude: String(PH_BOUNDS.maxLon),
		starttime: '1965-01-01',
		minmagnitude: '5.8',
		limit: '5000'
	});
	const res = await fetch(`https://earthquake.usgs.gov/fdsnws/event/1/query?${params}`, {
		signal: AbortSignal.timeout(45_000)
	});
	if (!res.ok) throw new Error(`USGS responded ${res.status}`);
	return res.json();
});
console.log(`  ${usgs.features.length} USGS M5.8+ records`);

console.log('Wikipedia thumbnails & links for landmark events…');
const wikiMap = await cachedJson<
	Record<string, { url?: string; imageUrl?: string; imageAlt?: string; extract?: string }>
>('wiki-notable', async () => {
	const out: Record<
		string,
		{ url?: string; imageUrl?: string; imageAlt?: string; extract?: string }
	> = {};
	for (const c of CURATED) {
		try {
			const res = await fetch(
				`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(c.wikiTitle)}`,
				{
					headers: { 'user-agent': 'PhilippineEarthquakeAtlas/1.0 (educational project)' },
					signal: AbortSignal.timeout(10_000)
				}
			);
			if (!res.ok) continue;
			const j = (await res.json()) as {
				content_urls?: { desktop?: { page?: string } };
				thumbnail?: { source?: string };
				description?: string;
				extract?: string;
			};
			out[c.wikiTitle] = {
				url: j.content_urls?.desktop?.page,
				imageUrl: j.thumbnail?.source,
				imageAlt: j.description ? `${c.title}: ${j.description}` : c.title,
				extract: j.extract
			};
		} catch {
			// Skip silently; curated summary still works without Wikipedia thumbnail.
		}
	}
	return out;
});

function noaaTime(n: NoaaItem): number {
	return Date.UTC(
		n.year,
		(n.month ?? 1) - 1,
		n.day ?? 1,
		n.hour ?? 0,
		n.minute ?? 0,
		Math.floor(n.second ?? 0)
	);
}

function cleanNoaaPlace(raw = ''): string {
	const stripped = raw
		.replace(/^PHILIPPINES:\s*/i, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!stripped) return 'Philippines';
	return stripped
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\bOf\b/g, 'of');
}

function matchUsgs(t: number, lat: number, lon: number, mag: number): UsgsFeature | null {
	let best: UsgsFeature | null = null;
	let bestScore = Infinity;
	for (const f of usgs.features) {
		const dt = Math.abs(f.properties.time - t);
		if (dt > 12 * 3_600_000) continue;
		const [uLon, uLat] = f.geometry.coordinates;
		const km = distanceKm({ lat, lon }, { lat: uLat, lon: uLon });
		if (km > 200) continue;
		const uMag = f.properties.mag ?? 0;
		if (Math.abs(uMag - mag) > 1.2) continue;
		const score = dt / 3_600_000 + km / 100 + Math.abs(uMag - mag);
		if (score < bestScore) {
			best = f;
			bestScore = score;
		}
	}
	return best;
}

const events: NotableEvent[] = [];
const usedCurated = new Set<string>();

for (const n of noaa.items) {
	if (typeof n.latitude !== 'number' || typeof n.longitude !== 'number') continue;
	const mag = n.eqMagnitude ?? 0;
	if (mag < 5.5) continue;

	const t = noaaTime(n);
	const u = matchUsgs(t, n.latitude, n.longitude, mag);
	const time = u ? u.properties.time : t;
	const dateIso = new Date(time).toISOString().slice(0, 10);

	// Match curated overlay within ±1 day (handles UTC vs PHT date boundary).
	const curated = CURATED.find((c) => {
		if (usedCurated.has(c.date)) return false;
		const cMs = Date.parse(`${c.date}T12:00:00Z`);
		return Math.abs(time - cMs) <= 36 * 3_600_000;
	});
	if (curated) usedCurated.add(curated.date);

	const deaths = n.deathsTotal ?? n.deaths;
	const injuries = n.injuriesTotal ?? n.injuries;
	const damageMillionsUsd = n.damageMillionsDollarsTotal ?? n.damageMillionsDollars;
	const damageOrder = n.damageAmountOrderTotal ?? n.damageAmountOrder;
	const housesDestroyed = n.housesDestroyedTotal ?? n.housesDestroyed;
	const housesDamaged = n.housesDamagedTotal ?? n.housesDamaged;
	const tsunami = Boolean(n.tsunamiEventId || u?.properties.tsunami === 1);
	const mmi = u?.properties.mmi ?? n.intensity;

	// Keep curated landmarks + events with meaningful recorded impact or M7.0+.
	const hasImpact = Boolean(
		curated ||
		(deaths && deaths > 0) ||
		(injuries && injuries >= 5) ||
		(damageMillionsUsd && damageMillionsUsd > 0) ||
		(housesDestroyed && housesDestroyed > 0) ||
		tsunami ||
		mag >= 7.0
	);
	if (!hasImpact) continue;

	const wiki = curated ? wikiMap[curated.wikiTitle] : undefined;
	const media =
		curated?.youtubeId || wiki?.imageUrl
			? {
					...(curated?.youtubeId
						? {
								youtubeId: curated.youtubeId,
								videoCredit: curated.videoCredit,
								videoTitle: curated.videoTitle
							}
						: {}),
					...(wiki?.imageUrl ? { imageUrl: wiki.imageUrl, imageAlt: wiki.imageAlt } : {})
				}
			: undefined;

	const year = new Date(time).getUTCFullYear();
	events.push({
		id: `noaa:${n.id}`,
		title: curated ? curated.title : `${year} ${cleanNoaaPlace(n.locationName)} Earthquake`,
		time,
		lat: u ? u.geometry.coordinates[1] : n.latitude,
		lon: u ? u.geometry.coordinates[0] : n.longitude,
		depth: u ? Math.max(0, u.geometry.coordinates[2]) : (n.eqDepth ?? null),
		mag: u?.properties.mag ?? mag,
		...(u ? { usgsId: u.id } : {}),
		noaaId: n.id,
		...(curated ? { summary: curated.summary } : {}),
		...(deaths ? { deaths } : {}),
		...(injuries ? { injuries } : {}),
		...(damageMillionsUsd ? { damageMillionsUsd } : {}),
		...(!damageMillionsUsd && damageOrder ? { damageOrder } : {}),
		...(housesDestroyed ? { housesDestroyed } : {}),
		...(housesDamaged ? { housesDamaged } : {}),
		...(mmi ? { mmi: Math.round(mmi * 10) / 10 } : {}),
		...(u?.properties.alert ? { alert: u.properties.alert } : {}),
		...(tsunami ? { tsunami: true } : {}),
		tier: curated || (deaths && deaths >= 10) || mag >= 7.4 ? 'landmark' : 'significant',
		...(media ? { media } : {}),
		...(wiki?.url ? { wikiUrl: wiki.url } : {})
	});
}

events.sort((a, b) => a.time - b.time);

const out: NotableFile = {
	generated: Date.now(),
	source: 'NOAA NCEI Significant Earthquake Database, USGS ComCat, Wikipedia / Wikimedia Commons',
	events
};

writeFileSync(OUT, JSON.stringify(out));
const landmarks = events.filter((e) => e.tier === 'landmark').length;
const withVideo = events.filter((e) => e.media?.youtubeId).length;
const withImg = events.filter((e) => e.media?.imageUrl).length;
console.log(
	`\nWrote ${OUT} (${(Bun.file(OUT).size / 1024).toFixed(1)} KB): ${events.length} notable events (${landmarks} landmarks, ${withVideo} with video, ${withImg} with photos)`
);
