/**
 * Notable Philippine earthquakes: historical & modern impact statistics, damage estimates,
 * casualties, verified photography and video footage (built by scripts/build-notable.ts).
 *
 * Also includes a tiny on-demand USGS Event Detail helper for live PAGER / ShakeMap / DYFI
 * impact metadata on any USGS-sourced earthquake.
 */
import cpi from './cpi.json' with { type: 'json' };
import { distanceKm } from './merge.js';
import type { Plane } from './fault.js';
import type { Quake } from './types.js';

export interface NotableMedia {
	/** Verified YouTube video id (loaded via privacy-enhanced click-to-play facade). */
	youtubeId?: string;
	/** Channel / broadcast credit for the footage. */
	videoCredit?: string;
	/** Video title shown on the click-to-play card. */
	videoTitle?: string;
	/** Verified Wikimedia Commons thumbnail URL (from Wikipedia REST summary). */
	imageUrl?: string;
	imageAlt?: string;
}

export interface NotableEvent {
	id: string;
	/** Human-readable title, e.g. "2013 Bohol Earthquake". */
	title: string;
	/** Origin time, epoch ms UTC (matched to USGS/catalogue when available, else NOAA). */
	time: number;
	lat: number;
	lon: number;
	depth: number | null;
	mag: number;
	/** USGS event id when matched (enables live PAGER/ShakeMap enrichment and direct link). */
	usgsId?: string;
	/** NOAA NCEI Significant Earthquake id. */
	noaaId?: number;
	/** Short factual summary of what happened and what fault/trench ruptured. */
	summary?: string;
	/** Recorded fatalities (NOAA NCEI / NDRRMC). */
	deaths?: number;
	/** Recorded injuries. */
	injuries?: number;
	/** Estimated economic damage in millions of USD at the time of the quake (NOAA NCEI). */
	damageMillionsUsd?: number;
	/** Qualitative NOAA damage order (1: <$1M, 2: $1-5M, 3: $5-24M, 4: >$25M) when exact USD missing. */
	damageOrder?: number;
	/** Houses destroyed (NOAA NCEI). */
	housesDestroyed?: number;
	/** Houses damaged (NOAA NCEI). */
	housesDamaged?: number;
	/** Max Modified Mercalli Intensity (MMI, 1–12). */
	mmi?: number;
	/** USGS PAGER alert level when available. */
	alert?: 'green' | 'yellow' | 'orange' | 'red';
	/** Whether a tsunami was generated or tsunami warnings were triggered. */
	tsunami?: boolean;
	/** Highlight tier: 'landmark' events have verified footage/curated context and trigger playback slowdown. */
	tier: 'landmark' | 'significant';
	media?: NotableMedia;
	wikiUrl?: string;
}

export interface NotableFile {
	generated: number;
	source: string;
	events: NotableEvent[];
}

export interface UsgsImpactDetail {
	mmi?: number;
	cdi?: number;
	felt?: number;
	alert?: 'green' | 'yellow' | 'orange' | 'red';
	tsunami?: boolean;
	sig?: number;
	url?: string;
	/** Which way the fault moved (one of the two planes that fit the recordings). */
	plane?: Plane;
	/** Address of the ShakeMap's lines of equal shaking, as GeoJSON. */
	contoursUrl?: string;
}

/**
 * NOAA's damage classes, for quakes without a dollar figure. The dollar bounds are in US
 * dollars at the time of the quake (NOAA NCEI, "Damage Amount Order").
 */
const DAMAGE_ORDER: Record<number, { name: string; lo?: number; hi?: number }> = {
	1: { name: 'Limited', hi: 1 },
	2: { name: 'Moderate', lo: 1, hi: 5 },
	3: { name: 'Severe', lo: 5, hi: 24 },
	4: { name: 'Extreme', lo: 25 }
};

/** "Today" for prices: the newest month of the US consumer price index we have. */
export const PRICE_MONTH = new Intl.DateTimeFormat('en', {
	month: 'long',
	year: 'numeric',
	timeZone: 'UTC'
}).format(Date.UTC(cpi.latest.year, cpi.latest.month - 1, 1));

/** Pesos per US dollar, averaged over PRICE_MONTH (ECB reference rates). */
export const USD_PHP = cpi.usdPhp.rate;

/**
 * What `millions` US dollars in `year` are worth in today's dollars (US CPI-U), or null
 * before 1913, where the index starts.
 */
export function toTodaysDollars(millions: number, year: number): number | null {
	const then = (cpi.annual as Record<string, number>)[year];
	return then ? (millions * cpi.latest.value) / then : null;
}

/**
 * What `millions` US dollars in `year` are worth in today's pesos: brought to today's
 * dollars by the US price index (the amount was recorded in dollars, so US inflation is
 * the one that applies), then converted at this month's exchange rate. Null before 1913.
 */
export function toTodaysPesos(millions: number, year: number): number | null {
	const usd = toTodaysDollars(millions, year);
	return usd === null ? null : usd * USD_PHP;
}

/** Dollar amounts given in millions, as recorded: "USD 51.8M", "USD 369.6M", "USD 1.25B". */
export function formatUsdMillions(m: number): string {
	if (m >= 1000) return `USD ${(m / 1000).toFixed(m >= 10_000 ? 1 : 2)}B`;
	if (m >= 100) return `USD ${m.toLocaleString('en', { maximumFractionDigits: 1 })}M`;
	return `USD ${m >= 10 ? m.toFixed(1) : m.toFixed(2)}M`;
}

/** Three significant figures, with thousands separators: 60.3, 4.74, 1,230. */
function sig3(n: number): string {
	return Number(n.toPrecision(3)).toLocaleString('en', { maximumFractionDigits: 2 });
}

/** Peso amounts given in millions: "₱4.74 billion", "₱951 million". */
export function formatPhpMillions(m: number): string {
	return m >= 1000 ? `₱${sig3(m / 1000)} billion` : `₱${sig3(m)} million`;
}

/** A rough peso range (two significant figures; the bounds are rough to begin with). */
function phpRange(lo: number | undefined, hi: number | undefined): string {
	const r = (m: number) => Number(m.toPrecision(2));
	const part = (m: number) => (m >= 1000 ? `${r(m) / 1000}` : `${r(m)}`);
	const unit = (m: number) => (r(m) >= 1000 ? 'billion' : 'million');
	if (lo === undefined) return `Under ₱${part(hi!)} ${unit(hi!)}`;
	if (hi === undefined) return `Over ₱${part(lo)} ${unit(lo)}`;
	return unit(lo) === unit(hi)
		? `₱${part(lo)}–${part(hi)} ${unit(hi)}`
		: `₱${part(lo)} ${unit(lo)} – ${part(hi)} ${unit(hi)}`;
}

export interface DamageText {
	/** The headline figure: in today's pesos when it can be adjusted. */
	value: string;
	/** Where the figure comes from: the amount as recorded, or why it can't be adjusted. */
	note: string;
	/** Whether `value` is in today's pesos (false before 1913, where the price index starts). */
	adjusted: boolean;
}

/**
 * Economic damage in today's Philippine pesos, with the recorded figure as a note.
 * NOAA records damage in US dollars at the time of the quake; we bring it to today's
 * dollars by the US consumer price index (BLS CPI-U), then convert at this month's rate.
 */
export function formatDamage(
	event: Pick<NotableEvent, 'damageMillionsUsd' | 'damageOrder' | 'time'>
): DamageText | null {
	const year = new Date(event.time).getUTCFullYear();
	const m = event.damageMillionsUsd;
	if (m && m > 0) {
		const pesos = toTodaysPesos(m, year);
		if (pesos === null)
			return {
				value: `${formatUsdMillions(m)} in ${year}`,
				note: 'Too early to adjust for inflation',
				adjusted: false
			};
		return {
			value: formatPhpMillions(pesos),
			note: `Recorded as ${formatUsdMillions(m)} in ${year}`,
			adjusted: true
		};
	}
	const order = event.damageOrder ? DAMAGE_ORDER[event.damageOrder] : undefined;
	if (!order) return null;
	const then =
		order.lo === undefined
			? `under USD ${order.hi}M`
			: order.hi === undefined
				? `over USD ${order.lo}M`
				: `USD ${order.lo}M–${order.hi}M`;
	const scale = toTodaysPesos(1, year);
	if (scale === null)
		return {
			value: order.name,
			note: `Recorded as ${then} in ${year}, too early to adjust`,
			adjusted: false
		};
	const lo = order.lo === undefined ? undefined : order.lo * scale;
	const hi = order.hi === undefined ? undefined : order.hi * scale;
	return {
		value: phpRange(lo, hi),
		note: `${order.name}: recorded as ${then} in ${year}`,
		adjusted: true
	};
}

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

export function formatMmi(mmi: number): string {
	const r = Math.min(12, Math.max(1, Math.round(mmi)));
	return `MMI ${ROMAN[r]}`;
}

/**
 * Find the notable event matching a specific earthquake from the catalogue, if any.
 * Historical NOAA timestamps occasionally lack seconds or differ slightly from USGS/EMSC,
 * so match within 12 hours, 200 km and 1.2 magnitude, picking the closest pair.
 */
export function findNotableForQuake(
	quake: Pick<Quake, 'time' | 'lat' | 'lon' | 'mag' | 'source'>,
	events: NotableEvent[]
): NotableEvent | null {
	const usgsId = quake.source.startsWith('usgs:') ? quake.source.slice(5) : null;
	if (usgsId) {
		const exact = events.find((e) => e.usgsId === usgsId);
		if (exact) return exact;
	}

	const MAX_DT = 12 * 3_600_000;
	let best: NotableEvent | null = null;
	let bestScore = Infinity;

	for (const e of events) {
		const dt = Math.abs(e.time - quake.time);
		if (dt > MAX_DT) continue;
		if (Math.abs(e.mag - quake.mag) > 1.2) continue;
		const km = distanceKm(e, quake);
		if (km > 200) continue;
		const score = dt / MAX_DT + km / 200;
		if (score < bestScore) {
			best = e;
			bestScore = score;
		}
	}
	return best;
}

/** Find the best matching catalogue quake for a notable event (for focusing/ringing on the map). */
export function findQuakeForNotable(event: NotableEvent, quakes: Quake[]): Quake | null {
	if (event.usgsId) {
		const key = `usgs:${event.usgsId}`;
		const exact = quakes.find((q) => q.source === key || q.id === key);
		if (exact) return exact;
	}
	const MAX_DT = 12 * 3_600_000;
	let best: Quake | null = null;
	let bestScore = Infinity;
	for (const q of quakes) {
		const dt = Math.abs(q.time - event.time);
		if (dt > MAX_DT) continue;
		if (Math.abs(q.mag - event.mag) > 1.2) continue;
		const km = distanceKm(event, q);
		if (km > 200) continue;
		// Prefer larger magnitude when mainshock + aftershocks fall in the same 12 h window.
		const score = dt / 600_000 + km / 100 + Math.abs(q.mag - event.mag) * 4;
		if (score < bestScore) {
			best = q;
			bestScore = score;
		}
	}
	return best;
}

interface UsgsProduct {
	properties?: Record<string, string>;
	contents?: Record<string, { url: string }>;
}

function readPlane(product: UsgsProduct | undefined): Plane | undefined {
	const p = product?.properties;
	if (!p) return undefined;
	const n = (key: string) => Number.parseFloat(p[key] ?? '');
	// Older records call the rake "slip".
	const rake = n('nodal-plane-1-rake');
	const plane = {
		strike: n('nodal-plane-1-strike'),
		dip: n('nodal-plane-1-dip'),
		rake: Number.isFinite(rake) ? rake : n('nodal-plane-1-slip')
	};
	return Object.values(plane).every(Number.isFinite) ? plane : undefined;
}

/** In-memory cache for on-demand USGS event impact fetches. */
const usgsImpactCache = new Map<string, Promise<UsgsImpactDetail | null>>();

/**
 * Fetch live USGS impact properties (ShakeMap MMI, DYFI felt reports, PAGER alert, tsunami)
 * directly from USGS ComCat (CORS-enabled). Safe to call repeatedly; memoized by event id.
 */
export function fetchUsgsImpact(usgsId: string): Promise<UsgsImpactDetail | null> {
	const cached = usgsImpactCache.get(usgsId);
	if (cached) return cached;

	const req = (async () => {
		try {
			const res = await fetch(
				`https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=${encodeURIComponent(usgsId)}&format=geojson`,
				{ signal: AbortSignal.timeout(8000) }
			);
			if (!res.ok) return null;
			const body = (await res.json()) as {
				properties?: {
					mmi?: number | null;
					cdi?: number | null;
					felt?: number | null;
					alert?: 'green' | 'yellow' | 'orange' | 'red' | null;
					tsunami?: number | null;
					sig?: number | null;
					url?: string | null;
					products?: Record<string, UsgsProduct[] | undefined>;
				};
			};
			const p = body.properties;
			if (!p) return null;
			const products = p.products ?? {};
			return {
				mmi: p.mmi ?? undefined,
				cdi: p.cdi ?? undefined,
				felt: p.felt ?? undefined,
				alert: p.alert ?? undefined,
				tsunami: p.tsunami === 1 ? true : undefined,
				sig: p.sig ?? undefined,
				url: p.url ?? undefined,
				plane: readPlane(products['moment-tensor']?.[0] ?? products['focal-mechanism']?.[0]),
				contoursUrl: products.shakemap?.[0]?.contents?.['download/cont_mmi.json']?.url
			};
		} catch {
			return null;
		}
	})();

	usgsImpactCache.set(usgsId, req);
	return req;
}
