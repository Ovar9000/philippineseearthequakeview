/**
 * The newsrooms we follow. Each publishes a free RSS feed meant for other sites and apps to
 * read, so we never scrape pages. Where an outlet has a feed for its earthquake topic, we
 * use that: it is smaller and goes further back.
 *
 * "National" outlets cover the whole country. "Local" ones report from their own region,
 * and are often first with what a quake did to a particular town.
 */
export interface Outlet {
	id: string;
	name: string;
	scope: 'national' | 'local';
	/** Where a local outlet reports from. */
	area?: string;
	/** Not set for outlets we only have archive coverage from. */
	feed: string;
	/**
	 * This feed writes Philippine time but labels it "+0000". Taken at its word, every story
	 * would appear eight hours after it was published.
	 */
	manilaClock?: boolean;
	/** WordPress site whose public API can be searched by date (used for the archive). */
	wp?: string;
}

export const OUTLETS: Outlet[] = [
	{
		id: 'inquirer',
		name: 'Inquirer',
		scope: 'national',
		feed: 'https://newsinfo.inquirer.net/tag/earthquake/feed',
		manilaClock: true
	},
	{
		id: 'gma',
		name: 'GMA News',
		scope: 'national',
		feed: 'https://data.gmanetwork.com/gno/rss/news/nation/feed.xml'
	},
	{
		id: 'philstar',
		name: 'Philstar',
		scope: 'national',
		feed: 'https://www.philstar.com/rss/nation'
	},
	{
		id: 'rappler',
		name: 'Rappler',
		scope: 'national',
		feed: 'https://www.rappler.com/topic/earthquakes-in-the-philippines/feed/',
		wp: 'https://www.rappler.com'
	},
	{
		id: 'bombo',
		name: 'Bombo Radyo',
		scope: 'national',
		feed: 'https://www.bomboradyo.com/tag/lindol/feed/',
		wp: 'https://www.bomboradyo.com'
	},
	{
		id: 'mb',
		name: 'Manila Bulletin',
		scope: 'national',
		feed: 'https://mb.com.ph/rss/news'
	},
	{
		id: 'manilatimes',
		name: 'Manila Times',
		scope: 'national',
		feed: 'https://www.manilatimes.net/news/feed/'
	},
	{
		id: 'bworld',
		name: 'BusinessWorld',
		scope: 'national',
		feed: 'https://www.bworldonline.com/feed/',
		wp: 'https://www.bworldonline.com'
	},
	{
		id: 'rmn',
		name: 'RMN',
		scope: 'national',
		feed: 'https://rmn.ph/feed/',
		wp: 'https://rmn.ph'
	},
	{
		id: 'brigada',
		name: 'Brigada News',
		scope: 'local',
		area: 'General Santos',
		feed: 'https://www.brigadanews.ph/feed/',
		wp: 'https://www.brigadanews.ph'
	},
	{
		id: 'mindanews',
		name: 'MindaNews',
		scope: 'local',
		area: 'Mindanao',
		feed: 'https://mindanews.com/tag/earthquake/feed/',
		wp: 'https://mindanews.com'
	},
	{
		id: 'edgedavao',
		name: 'Edge Davao',
		scope: 'local',
		area: 'Davao',
		feed: 'https://edgedavao.net/feed/',
		wp: 'https://edgedavao.net'
	},
	{
		id: 'gmaregional',
		name: 'GMA Regional TV',
		scope: 'local',
		area: 'Regions',
		feed: 'https://data.gmanetwork.com/gno/rss/news/regions/feed.xml'
	},
	{
		id: 'sunstar',
		name: 'SunStar',
		scope: 'local',
		area: 'Cebu and Davao',
		feed: 'https://www.sunstar.com.ph/stories.rss'
	},
	{
		id: 'cdn',
		name: 'Cebu Daily News',
		scope: 'local',
		area: 'Cebu',
		feed: 'https://cebudailynews.inquirer.net/tag/earthquake/feed',
		manilaClock: true
	},
	{
		id: 'panaynews',
		name: 'Panay News',
		scope: 'local',
		area: 'Iloilo',
		feed: 'https://www.panaynews.net/feed/',
		manilaClock: true
	},
	{
		id: 'dailyguardian',
		name: 'Daily Guardian',
		scope: 'local',
		area: 'Iloilo',
		feed: 'https://dailyguardian.com.ph/feed/'
	}
];

const BY_ID = new Map(OUTLETS.map((o) => [o.id, o]));
export const outletById = (id: string): Outlet | undefined => BY_ID.get(id);
