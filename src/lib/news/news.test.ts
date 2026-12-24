import { describe, expect, test } from 'bun:test';
import { cleanUrl, parseFeed } from './feed.js';
import { matchArticle, readHeadline, worthKeeping, type Candidate } from './match.js';
import { describeLocation, searchPlaces } from '../places/places.js';

/** Real quakes from the catalogue, and real headlines about them (2026). */
const t = (iso: string) => Date.parse(`2026-${iso}Z`);
const MAIN: Candidate = { id: 'main', time: t('06-07T23:37:00'), lat: 5.6, lon: 125.06, mag: 7.8 };
const AFTERSHOCK: Candidate = {
	id: 'aftershock',
	time: t('06-11T01:56:00'),
	lat: 4.9,
	lon: 125.46,
	mag: 5.5
};
const AUGUST: Candidate = {
	id: 'august',
	time: t('08-05T04:14:00'),
	lat: 5.28,
	lon: 125.27,
	mag: 6.3
};
const MINDORO: Candidate = {
	id: 'mindoro',
	time: t('09-30T01:34:00'),
	lat: 13.22,
	lon: 120.68,
	mag: 4.8
};
const ALL = [MAIN, AFTERSHOCK, AUGUST, MINDORO];
const match = (title: string, published: string) =>
	matchArticle({ title, published: t(published) }, ALL);

describe('matching headlines to quakes', () => {
	test('a report names the magnitude and the place', () => {
		expect(match('Magnitude 5 earthquake jolts Occidental Mindoro', '09-30T11:27:00')).toEqual({
			quakeId: 'mindoro',
			kind: 'report'
		});
		expect(match('Davao Occidental, niyanig ng magnitude 6.4 na lindol', '08-05T06:00:00')).toEqual(
			{
				quakeId: 'august',
				kind: 'report'
			}
		);
	});

	test('casualties go to the main quake, never to an aftershock', () => {
		for (const [title, at] of [
			['Quake aftermath in Sarangani: 20 dead, 12 missing, 150 injured', '06-11T08:03:00'],
			['Quake update: 7 dead, 12 missing in Jose Abad Santos', '06-12T10:38:00'],
			['Sarangani earthquake victims to help build shelters', '11-26T05:02:00']
		])
			expect(match(title, at)).toEqual({ quakeId: 'main', kind: 'aftermath' });
	});

	test('suspended classes are about the latest quake, even after a bigger one', () => {
		expect(
			match('WALANG PASOK: Class suspensions due to southern Mindanao quake', '08-05T15:39:00')
		).toEqual({ quakeId: 'august', kind: 'report' });
	});

	test('new quakes in the same area are not the big one from weeks ago', () => {
		// Nothing in the catalogue that evening: say so, rather than blame June's M7.8.
		expect(match('2 quakes strike off Sarangani in Davao Occidental', '07-29T22:48:00')).toBeNull();
		const evening: Candidate = { ...AUGUST, id: 'evening', time: t('07-29T12:00:00'), mag: 4.6 };
		expect(
			matchArticle(
				{
					title: '2 quakes strike off Sarangani in Davao Occidental',
					published: t('07-29T22:48:00')
				},
				[...ALL, evening]
			)
		).toEqual({ quakeId: 'evening', kind: 'report' });
	});

	test('recovery stories go to the big quake nearest the place they name', () => {
		const doublet: Candidate = {
			id: 'doublet',
			time: Date.parse('2025-10-10T01:43:00Z'),
			lat: 7.27,
			lon: 126.76,
			mag: 7.4
		};
		const find = (title: string) =>
			matchArticle({ title, published: t('08-06T02:35:00') }, [...ALL, doublet])?.quakeId;
		expect(find('Plan for quake-damaged Davao Oriental hospital being finalized')).toBe('doublet');
		expect(find('Relief for quake-hit General Santos continues')).toBe('main');
	});

	test('a fresh strong quake outweighs a big one from five months ago', () => {
		const old: Candidate = {
			id: 'old',
			time: Date.parse('2018-12-29T03:39:00Z'),
			lat: 5.9,
			lon: 126.92,
			mag: 7
		};
		const fresh: Candidate = {
			id: 'fresh',
			time: Date.parse('2019-05-31T10:13:00Z'),
			lat: 6.28,
			lon: 126.48,
			mag: 6.1
		};
		expect(
			matchArticle(
				{
					title: 'No damage from 2 strong earthquakes off Davao Oriental, PDRRMO reports',
					published: Date.parse('2019-06-02T16:05:00Z')
				},
				[old, fresh]
			)
		).toEqual({ quakeId: 'fresh', kind: 'aftermath' });
	});

	test('the size named decides between a main quake and its big aftershock', () => {
		const main: Candidate = {
			id: 'hinatuan',
			time: Date.parse('2023-12-02T14:37:00Z'),
			lat: 8.53,
			lon: 126.42,
			mag: 7.6
		};
		const second = { ...main, id: 'second', time: Date.parse('2023-12-03T19:50:00Z'), mag: 6.9 };
		const find = (title: string, depth: number) =>
			matchArticle({ title, published: Date.parse('2023-12-05T11:04:00Z') }, [
				{ ...main, depth },
				second
			])?.quakeId;
		const title = '12 katao, sugatan sa magnitude 7.4 na lindol sa Surigao del Sur – NDRRMC';
		expect(find(title, 40)).toBe('hinatuan');
		// 600 km down, it would not have hurt anyone.
		expect(find(title, 600)).toBe('second');
	});

	test('no guess when the clues do not fit', () => {
		// Right size, wrong end of the country.
		expect(match('Magnitude 4.8 earthquake jolts Batanes', '09-30T11:27:00')).toBeNull();
		// Right place, no such quake that week.
		expect(
			match('Magnitude 5.3 earthquake strikes off Davao Occidental', '12-12T18:29:00')
		).toBeNull();
		// Nothing to go on.
		expect(match('45 deaths reported so far in earthquake, says OCD', '06-10T08:55:00')).toBeNull();
		// Published before the quake.
		expect(match('Magnitude 6.3 quake hits Sarangani', '08-04T04:14:00')).toBeNull();
		// An anniversary story, not a new quake.
		expect(match('Sarangani marks 3 years after magnitude 6.3 quake', '08-05T10:00:00')).toBeNull();
	});
});

describe('which headlines are ours', () => {
	const keep = (title: string) => worthKeeping(readHeadline(title), null);
	test('drops quakes abroad, volcanoes and drills', () => {
		expect(keep('No tsunami threat to PH from magnitude 7.5 quake in Alaska')).toBe(false);
		expect(keep('Earthquake, series of aftershocks shake Los Angeles')).toBe(false);
		expect(keep('Bosnia and Herzegovina region, niyanig ng magnitude 6 na lindol')).toBe(false);
		expect(keep('Leyte quake, North Korea, Pell | Midday wRap')).toBe(false);
		expect(keep('Panama niyanig ng magnitude 7.6 na lindol')).toBe(false);
		expect(keep('Kanlaon records 249 volcanic earthquakes in 24 hours')).toBe(false);
		expect(keep('PCG, AFP, PNP hold drills on major earthquake response')).toBe(false);
		expect(keep('Senate approves the national budget')).toBe(false);
	});
	test('keeps ours, in English and Filipino', () => {
		expect(keep('Agencies complete quake damage assessment in Region 12')).toBe(true);
		expect(keep('Price freeze, umiiral na dahil sa lindol')).toBe(true);
	});
	test('reads the magnitude however it is written', () => {
		for (const title of ['Magnitude 5.1 quake', '5.1-magnitude quake', 'M5.1 quake', '5.1 quake'])
			expect(readHeadline(title).magnitude).toBe(5.1);
	});
	test('South Cotabato is not Cotabato', () => {
		const names = readHeadline('Quake jolts South Cotabato').places.map((p) => p.name);
		expect(names).toEqual(['South Cotabato']);
	});
});

describe('reading feeds', () => {
	const feed = (link: string, title = 'A &amp;#8216;strong&amp;#8217; quake') =>
		`<rss><channel><title>Site</title><item><title><![CDATA[${title}]]></title><link>${link}</link><pubDate>Wed, 30 Sep 2026 11:27:00 +0800</pubDate></item></channel></rss>`;
	test('decodes titles and strips tracking parameters', () => {
		const [item] = parseFeed(feed('https://a.ph/x?utm_source=rss&#038;id=3'), { id: 'a' });
		expect(item).toEqual({
			title: 'A ‘strong’ quake',
			url: 'https://a.ph/x?id=3',
			published: Date.parse('2026-09-30T03:27:00Z'),
			outlet: 'a'
		});
	});
	test('never passes on a link that is not a web page', () => {
		expect(cleanUrl('javascript:alert(1)')).toBeNull();
		expect(parseFeed(feed('javascript:alert(1)'), { id: 'a' })).toEqual([]);
	});
	test('corrects a feed that labels Manila time as UTC', () => {
		const xml = feed('https://a.ph/x').replace('+0800', '+0000');
		const [item] = parseFeed(xml, { id: 'a', manilaClock: true });
		expect(item.published).toBe(Date.parse('2026-09-30T03:27:00Z'));
	});
	test('dates in the future count as now', () => {
		expect(parseFeed(feed('https://a.ph/x'), { id: 'a' }, 1000)[0].published).toBe(1000);
	});
});

describe('places', () => {
	test('describes a location the way PHIVOLCS does', () => {
		expect(describeLocation(MAIN)).toMatch(/^\d+ km south\w* of \w+, Sarangani$/);
		expect(describeLocation({ lat: 0, lon: 140 })).toBeNull();
	});
	test('search ignores accents and puts bigger places first', () => {
		expect(searchPlaces('binan')[0].name).toBe('Biñan');
		expect(searchPlaces('davao')[0].kind).toBe('region');
		expect(searchPlaces('x')).toEqual([]);
	});
});
