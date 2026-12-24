/**
 * Reads RSS. Every outlet we follow uses plain RSS 2.0, and we only need three fields from
 * each item, so a small text scan does the job. A full XML parser would cost more of the
 * scheduled Worker's CPU allowance (10 ms per run on Cloudflare's free plan) than the rest
 * of the job put together.
 */
import type { Outlet } from './outlets.js';

export interface FeedItem {
	title: string;
	url: string;
	published: number;
	outlet: string;
}

/** Some sites refuse requests that don't say what they are. */
export const READER = 'Mozilla/5.0 (compatible; RSS reader)';

const NAMED: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
	ndash: '–',
	mdash: '—',
	lsquo: '‘',
	rsquo: '’',
	ldquo: '“',
	rdquo: '”',
	hellip: '…',
	ntilde: 'ñ',
	Ntilde: 'Ñ'
};

/** Turn "&#8217;" and "&amp;" back into characters. Unknown names are left alone. */
export function decodeEntities(s: string): string {
	return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
		if (code[0] !== '#') return NAMED[code] ?? whole;
		const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : +code.slice(1);
		return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
	});
}

/** Text of the first <tag> inside an item. */
function field(item: string, tag: string): string {
	const open = item.indexOf(`<${tag}`);
	if (open < 0) return '';
	const start = item.indexOf('>', open) + 1;
	const end = item.indexOf(`</${tag}>`, start);
	if (start === 0 || end < 0) return '';
	let text = item.slice(start, end).trim();
	if (text.startsWith('<![CDATA[')) text = text.slice(9, text.lastIndexOf(']]>'));
	return text;
}

/** Plain text on one line. Some feeds escape twice ("&amp;#8217;"), so decode twice. */
export function cleanTitle(raw: string): string {
	return decodeEntities(decodeEntities(raw))
		.replace(/<[^>]*>/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

/** The same story shared with tracking parameters is still the same story. */
export function cleanUrl(raw: string): string | null {
	try {
		const url = new URL(decodeEntities(raw).trim());
		// Only ever link to web pages: a feed must not be able to hand us a javascript: link.
		if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
		url.protocol = 'https:';
		url.hash = '';
		for (const key of [...url.searchParams.keys()])
			if (/^(utm_|fbclid|gclid)/i.test(key)) url.searchParams.delete(key);
		return url.href;
	} catch {
		return null;
	}
}

/** Publication time. Philippine time is UTC+8 all year, so a mislabelled clock is easy to fix. */
function readDate(text: string, manilaClock: boolean): number {
	return Date.parse(manilaClock ? text.replace(/(\+0000|GMT|UTC|Z)\s*$/i, '+0800') : text);
}

export function parseFeed(
	xml: string,
	outlet: Pick<Outlet, 'id' | 'manilaClock'>,
	now = Date.now()
): FeedItem[] {
	const items: FeedItem[] = [];
	for (const chunk of xml.split(/<item[\s>]/).slice(1)) {
		const title = cleanTitle(field(chunk, 'title')).slice(0, 300);
		const url = cleanUrl(field(chunk, 'link'));
		const published = readDate(field(chunk, 'pubDate'), outlet.manilaClock ?? false);
		if (!title || !url || !Number.isFinite(published)) continue;
		// A date in the future is a mistake or a scheduled post; treat it as "now".
		items.push({ title, url, published: Math.min(published, now), outlet: outlet.id });
	}
	return items;
}

export async function fetchOutlet(
	outlet: Outlet,
	fetchFn: typeof fetch = fetch
): Promise<FeedItem[]> {
	const res = await fetchFn(outlet.feed, {
		headers: {
			accept: 'application/rss+xml, application/xml, text/xml',
			'user-agent': READER
		},
		signal: AbortSignal.timeout(12_000)
	});
	if (!res.ok) throw new Error(`${outlet.name} responded ${res.status}`);
	return parseFeed(await res.text(), outlet);
}
