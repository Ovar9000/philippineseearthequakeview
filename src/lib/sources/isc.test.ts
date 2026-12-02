/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { parseIsc } from './isc.js';
import { rankOf } from '../quakes/merge.js';

const SAMPLE = `#EventID|Time|Latitude|Longitude|Depth/km|Author|Catalog|Contributor|ContributorID|MagType|Magnitude|MagAuthor|EventLocationName|EventType
611019465|2015-01-01T00:26:53.960|8.2270|125.2380|34.0|MAN|MAN|MAN|609078749|mb|4.20|MAN|Mindanao|earthquake
606930653|2015-01-01T08:45:49.394|5.2183|126.4389|57.7|ISC|ISC|ISC|609453765|mb|3.89|ISC|Mindanao|earthquake
999999999|2015-01-02T01:00:00.000|14.0|121.0|10.0|ISC|ISC|ISC|1|mb|2.5|ISC|Luzon|quarry blast
`;

describe('parseIsc', () => {
	test('parses valid earthquake rows and skips comments and non-earthquakes', () => {
		const records = parseIsc(SAMPLE);
		expect(records).toHaveLength(2);
		expect(records[0]).toMatchObject({
			sourceKey: 'isc:611019465',
			lat: 8.227,
			lon: 125.238,
			depth: 34,
			mag: 4.2,
			author: 'MAN',
			region: 'Mindanao'
		});
		expect(records[0].time).toBe(Date.parse('2015-01-01T00:26:53.960Z'));
	});

	test('ranks PHIVOLCS MAN highest and ISC reviewed alongside USGS', () => {
		const [man, isc] = parseIsc(SAMPLE);
		expect(rankOf(man)).toBe(0);
		expect(rankOf(isc)).toBe(1);
	});
});
