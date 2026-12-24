/**
 * Works out which earthquake a headline is about.
 *
 * Headlines carry three clues: a magnitude ("Magnitude 5.3 earthquake…"), a place ("…off
 * Davao Occidental") and the time they were published. We compare those with the catalogue.
 * If the clues don't clearly point to one quake, the article stays unmatched: a missing
 * link is better than a headline about deaths attached to the wrong earthquake.
 */
import { distanceKm } from '../quakes/merge.js';
import { normalise, PLACES, REGION_PLACES, type Place } from '../places/places.js';
import type { ArticleKind } from './types.js';

export interface Candidate {
	id: string;
	time: number;
	lat: number;
	lon: number;
	mag: number;
	/** km; a deep quake is felt widely but damages little, so it leaves no aftermath. */
	depth?: number;
}

export interface Clues {
	/** False for drills, volcanoes, politics, quakes abroad: anything we shouldn't keep. */
	relevant: boolean;
	magnitude: number | null;
	places: Place[];
	/** Relief, recovery, damage: points at a big quake some time ago. */
	aftermath: boolean;
	/** "jolts", "niyanig": reporting a quake that has just happened. */
	breaking: boolean;
	/** The strictest kind of breaking: "2 quakes strike off Sarangani". */
	striking: boolean;
	/** Suspended classes, tsunami advisories: only ever about a quake of the last day or two. */
	sameDay: boolean;
	/** Looks back at an old quake, so publication time says nothing about when it struck. */
	anniversary: boolean;
	/** Names somewhere outside the Philippines. */
	abroad: boolean;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const QUAKE = /\b(earth)?quakes?\b|\blindol\b|\baftershocks?\b|\bm\d\.\d\b/i;
/** Quake words used for something else, or for no particular quake. */
const NOT_NEWS =
	/\bdrills?\b|\bvolcan(o|ic|oes)\b|\bbulkan\b|\b(kanlaon|taal|mayon|bulusan|pinatubo)\b|political earthquake|\bquake-?(proof|resistant)\b|\| .*\bwrap\b/i;
const ABROAD =
	/\b(japan|hokkaido|honshu|noto|tokyo|china|tibet|sichuan|gansu|taiwan|hualien|indonesia|java|sumatra|sulawesi|lombok|bali|malaysia|sabah|vietnam|thailand|bangkok|myanmar|mandalay|india|nepal|bangladesh|pakistan|afghanistan|iran|iraq|turkey|t[uü]rkiye|syria|morocco|greece|crete|italy|russia|kamchatka|alaska|california|los angeles|san francisco|hawaii|mexico|guatemala|el salvador|panama|venezuela|colombia|ecuador|peru|chile|argentina|haiti|cuba|jamaica|vanuatu|fiji|tonga|samoa|solomon|papua|new zealand|new caledonia|guam|mariana|christchurch|ethiopia|antar[c]?tica|bosnia|herzegovina|croatia|albania|romania|serbia|kosovo|kazakhstan|kyrgyzstan|tajikistan|uzbekistan|armenia|azerbaijan|cyprus|israel|egypt|algeria|libya|portugal|spain|iceland|canada|korea|oregon|nevada|utah|puerto rico|dominican|honduras|nicaragua|costa rica|bolivia|brazil|australia|kermadec|kuril|sakhalin|macquarie)\b/gi;
const AFTERMATH =
	/\b(relief|aid|victims?|survivors?|evacuees?|displaced|recover\w*|rebuil\w*|rehab\w*|reconstruct\w*|shelters?|donat\w+|death toll|dead|killed|injured|missing|damage[sd]?|collapsed|calamity|assistance|nasawi|namatay|patay|sugatan|biktima|nasira\w*|tulong|ayuda|napinsala|pinsala|quake-?(hit|affected|stricken|damaged)|after (the )?quake|(weeks?|months?) after)\b/i;
const BREAKING =
	/\b(jolts?|strikes?|struck|hits?|rocks?|shakes?|shook|rattles?|felt|logs?|niyanig|yumanig|yayanig|inuga|naramdaman|tumama)\b/i;
/** Present tense, or its Filipino equal: the quake is the news, not what came of it. */
const STRIKING =
	/\b(jolts?|strikes?|hits?|rocks?|shakes?|rattles?|niyanig|yumanig|yayanig|inuga)\b/i;
const SAME_DAY = /\bsuspen\w+|\bwalang pasok\b|\bno classes\b|\btsunami\b/i;
const ANNIVERSARY =
	/\banniversary\b|\byears? (after|ago|old|since|later)\b|\bmarks? \d+|\b(19\d\d)\b/i;

/** "magnitude 5.3", "5.1-magnitude", "M7.8", "4.3 quake". */
const MAGNITUDES = [
	/\bmagnitude[\s-]*(\d(?:\.\d+)?)/i,
	/\b(\d(?:\.\d+)?)[\s-]*magnitude/i,
	/\bm[\s-]?(\d\.\d+)\b/i,
	/\b(\d\.\d+)[\s-]+(?:earth)?quake/i
];

/** Municipalities named after people or everyday words: too easily something else. */
const AMBIGUOUS = new Set(
	`marcos roxas luna jones real pilar victoria liberty trinidad alicia laurel mercedes union
	bato taft bonifacio aguinaldo magsaysay osmena garcia new san isidro sergio osmena sr
	hermosa rosario concepcion pinamalayan general nueva paz esperanza salvador socorro
	president carmen diffun libertad progreso mabini buenavista`
		.split(/\s+/)
		.filter(Boolean)
);

/** Other names for places in the list. */
const ALIASES: Record<string, string> = {
	gensan: 'general santos',
	'davao or': 'davao oriental',
	'davao occ': 'davao occidental',
	'davao sur': 'davao del sur',
	'davao norte': 'davao del norte',
	'surigao sur': 'surigao del sur',
	'surigao norte': 'surigao del norte',
	'agusan sur': 'agusan del sur',
	'agusan norte': 'agusan del norte',
	'north cotabato': 'cotabato',
	'compostela valley': 'davao de oro',
	'western samar': 'samar',
	socsargen: 'soccsksargen',
	soccsargen: 'soccsksargen',
	ncr: 'metro manila',
	'cebu city': 'cebu city',
	masbateno: 'masbate'
};

/** Every place by name. One name can mean several towns; distance to the quake decides. */
const INDEX = new Map<string, Place[]>();
function index(key: string, place: Place) {
	const list = INDEX.get(key);
	if (list) list.push(place);
	else INDEX.set(key, [place]);
}
for (const p of [...PLACES, ...REGION_PLACES]) {
	const key = normalise(p.name);
	if (p.kind === 'municipality' && AMBIGUOUS.has(key)) continue;
	index(key, p);
}
for (const [alias, key] of Object.entries(ALIASES))
	for (const p of INDEX.get(key) ?? []) if (alias !== key) index(alias, p);
const LONGEST_NAME = 4;

/** Place names in a headline, longest match first: "South Cotabato" is not "Cotabato". */
export function findPlaces(title: string): Place[] {
	// Names start with a capital. Requiring one keeps "real" and "carmen" out of trouble.
	const words = title.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
	const keys = words.map(normalise);
	const found: Place[] = [];
	for (let i = 0; i < words.length;) {
		let used = 1;
		if (/^\p{Lu}/u.test(words[i])) {
			for (let n = Math.min(LONGEST_NAME, words.length - i); n > 0; n--) {
				const places = INDEX.get(keys.slice(i, i + n).join(' '));
				if (!places) continue;
				found.push(...places);
				used = n;
				break;
			}
		}
		i += used;
	}
	return found;
}

export function readHeadline(title: string): Clues {
	let magnitude: number | null = null;
	for (const re of MAGNITUDES) {
		const m = title.match(re);
		if (m && +m[1] >= 1 && +m[1] < 10) {
			magnitude = +m[1];
			break;
		}
	}
	// Take foreign names out before looking for ours, so "Los Angeles" isn't Angeles City.
	// Headlines like "Davao feels quake off Indonesia" are still ours: both are named.
	const local = title.replace(ABROAD, ' ');
	const abroad = local !== title;
	const places = findPlaces(local);
	return {
		relevant: QUAKE.test(title) && !NOT_NEWS.test(title) && !(abroad && places.length === 0),
		magnitude,
		places,
		aftermath: AFTERMATH.test(title),
		breaking: BREAKING.test(title),
		striking: STRIKING.test(title),
		sameDay: SAME_DAY.test(title),
		anniversary: ANNIVERSARY.test(title),
		abroad
	};
}

/** How long after a quake of this size stories about it are still likely, in days. */
export function coverageDays(mag: number): number {
	if (mag >= 7) return 400; // Rebuilding, and the first anniversary, are still in the news.
	if (mag >= 6.5) return 60;
	if (mag >= 6) return 30;
	if (mag >= 5.5) return 10;
	if (mag >= 4.5) return 4;
	return 2;
}

/** How far from the epicentre a quake is reported as having struck or been felt, km. */
const reach = (mag: number) => 60 + 45 * Math.max(0, mag - 4);

function placeFits(places: Place[], quake: Candidate): boolean {
	return places.some((p) => distanceKm(p, quake) <= p.radius + reach(quake.mag));
}

/** 0 when the quake struck in (or beside) a place the headline names, 1 at the edge of reach. */
function remoteness(places: Place[], quake: Candidate): number {
	if (places.length === 0) return 0;
	const gap = Math.min(...places.map((p) => distanceKm(p, quake) - p.radius));
	return Math.max(0, gap) / reach(quake.mag);
}

export interface Match {
	quakeId: string;
	kind: Exclude<ArticleKind, 'general'>;
}

/**
 * How far a headline's magnitude may be from the catalogue's. PHIVOLCS's first figure is
 * often revised, and is usually a little higher than the one other agencies settle on.
 */
const MAG_TOLERANCE = 0.45;
/** With the place and the day both right, a bigger gap is still the same quake. */
const MAG_TOLERANCE_FRESH = 0.75;
/** "Magnitude 5.3 earthquake strikes…" is about a quake of the last day or two. */
const FRESH_MS = 60 * HOUR;
/** Below this gap, two quakes are too alike in size to say which one a story means. */
const CLEARLY_BIGGER = 1;

const DEEP_KM = 200;

const strongest = (list: Candidate[]) =>
	list.reduce<Candidate | null>((a, q) => (!a || q.mag > a.mag ? q : a), null);

export function matchArticle(
	article: { title: string; published: number },
	quakes: Candidate[],
	clues = readHeadline(article.title)
): Match | null {
	if (!clues.relevant || clues.anniversary) return null;
	const { magnitude, places } = clues;
	// With neither clue there is nothing to compare.
	if (magnitude === null && places.length === 0) return null;

	const age = (q: Candidate) => article.published - q.time;
	// Time first: it rules out most quakes without any trigonometry.
	const near = quakes.filter(
		(q) =>
			age(q) >= -5 * 60_000 &&
			age(q) <= Math.max(FRESH_MS, coverageDays(q.mag) * DAY) &&
			(places.length === 0 || placeFits(places, q))
	);
	const fresh = near.filter((q) => age(q) <= FRESH_MS);
	/** The quake most likely still being written about: big ones stay in the news longest. */
	const lasting = (list: Candidate[]) => {
		const weight = (q: Candidate) =>
			q.mag - age(q) / DAY / coverageDays(q.mag) - 2 * remoteness(places, q);
		return list
			.filter(
				(q) => q.mag >= 5.5 && (q.depth ?? 0) < DEEP_KM && age(q) <= coverageDays(q.mag) * DAY
			)
			.reduce<Candidate | null>((a, q) => (!a || weight(q) > weight(a) ? q : a), null);
	};

	if (magnitude !== null) {
		const off = (q: Candidate) => Math.abs(q.mag - magnitude);
		const tolerance = places.length > 0 ? MAG_TOLERANCE_FRESH : MAG_TOLERANCE;
		// Without a place, only a strong quake is unmistakable.
		const today = fresh.filter((q) => off(q) <= tolerance && (places.length > 0 || q.mag >= 5));
		const older = lasting(near.filter((q) => off(q) <= MAG_TOLERANCE));
		if (today.length > 0) {
			const score = (q: Candidate) => off(q) * 2 + age(q) / FRESH_MS;
			const best = today.reduce((a, q) => (score(q) < score(a) ? q : a));
			// "…hit by the magnitude 7.4 quake", three days on and after a 6.9 aftershock.
			if (older && !clues.striking && off(best) > MAG_TOLERANCE && off(older) < off(best))
				return { quakeId: older.id, kind: 'aftermath' };
			return { quakeId: best.id, kind: clues.aftermath ? 'aftermath' : 'report' };
		}
		// "Magnitude 4.6 quake jolts…" with no such quake in the catalogue: leave it unmatched
		// rather than pin it on an older one.
		if (clues.breaking && !clues.aftermath) return null;
		return older && { quakeId: older.id, kind: 'aftermath' };
	}

	// No magnitude given. After a big quake come weeks of aftershocks in the same place, and
	// a story there is nearly always about the big one, above all if it counts casualties.
	const now = strongest(
		fresh.filter((q) => q.mag >= 4 && !(clues.aftermath && (q.depth ?? 0) >= DEEP_KM))
	);
	const big = lasting(near);
	/** What is left of the big one's pull when a new strong quake strikes the same area. */
	const faded = big ? big.mag - (3 * age(big)) / DAY / coverageDays(big.mag) : 0;
	if (now && big && now !== big && now.mag >= 5.5 && now.mag > faded)
		return { quakeId: now.id, kind: clues.aftermath ? 'aftermath' : 'report' };
	if (clues.sameDay && now) return { quakeId: now.id, kind: 'report' };
	// "2 quakes strike off Sarangani" weeks after the big one is about two new quakes.
	if (clues.striking && !clues.aftermath && big && age(big) > FRESH_MS)
		return now && { quakeId: now.id, kind: 'report' };
	if (!big || big === now)
		return now && { quakeId: now.id, kind: clues.aftermath ? 'aftermath' : 'report' };
	if (clues.aftermath || !now || big.mag - now.mag >= CLEARLY_BIGGER) {
		// "…quake shakes Glan" after a fresh, strong aftershock could be either. Don't guess.
		if (!clues.aftermath && clues.breaking && now && now.mag >= 5.5) return null;
		return { quakeId: big.id, kind: 'aftermath' };
	}
	return { quakeId: now.id, kind: 'report' };
}

/** Worth keeping even without a match: earthquake news from the Philippines. */
export const worthKeeping = (clues: Clues, match: Match | null) =>
	clues.relevant && (match !== null || !clues.abroad);
