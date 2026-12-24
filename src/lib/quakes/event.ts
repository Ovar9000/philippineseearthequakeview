/**
 * Everything the site can tell about one quake, gathered from four places:
 *
 *   our database    felt reports and recent headlines (/api/event)
 *   news archive    headlines about major quakes since 2012 (a static file)
 *   USGS            how the fault moved, measured shaking (their public event page data)
 *   our estimate    shaking circles, drawn at once and replaced if USGS has measured lines
 *
 * Any of them can be missing or slow, so each part is handed over as soon as it arrives.
 */
import type { FeatureCollection } from 'geojson';
import { archivedCoverage, fromArchive, loadArchive, mergeCoverage } from '../news/archive.js';
import type { Article } from '../news/types.js';
import { fetchUsgsImpact, type UsgsImpactDetail } from './notable.js';
import { estimatedShaking, measuredShaking } from './shaking.js';
import type { EventDetail, Impact, Quake } from './types.js';

export interface Story {
	impact: Impact | null;
	usgs: UsgsImpactDetail | null;
	articles: Article[];
	shaking: FeatureCollection;
	/** True when the lines come from a USGS ShakeMap instead of our estimate. */
	measured: boolean;
	/** Nothing more is on its way. */
	complete: boolean;
}

const usgsIdOf = (quake: Quake) =>
	quake.source.startsWith('usgs:') ? quake.source.slice('usgs:'.length) : null;

async function fetchDetail(id: string): Promise<EventDetail | null> {
	try {
		const res = await fetch(`/api/event?id=${encodeURIComponent(id)}`);
		return res.ok ? ((await res.json()) as EventDetail) : null;
	} catch {
		return null;
	}
}

/**
 * Look one quake up by id, for shared links. The news archive knows the major ones even
 * when the database doesn't go back that far.
 */
export async function fetchQuake(id: string): Promise<Quake | null> {
	const stored = (await fetchDetail(id))?.quake;
	if (stored) return stored;
	const archived = (await loadArchive())?.events.find((e) => e.id === id);
	return archived ? fromArchive(archived) : null;
}

/** Starts gathering; `onchange` runs with each addition. Returns a function that stops it. */
export function gatherStory(
	quake: Quake,
	knownUsgsId: string | null,
	onchange: (story: Story) => void
): () => void {
	let stopped = false;
	let story: Story = {
		impact: null,
		usgs: null,
		articles: [],
		shaking: estimatedShaking(quake),
		measured: false,
		complete: false
	};
	const add = (part: Partial<Story>) => {
		if (stopped) return;
		story = { ...story, ...part };
		onchange(story);
	};
	add({});

	const detail = fetchDetail(quake.id).then((d) => {
		if (d) add({ impact: d.impact, articles: mergeCoverage(d.articles, story.articles) });
		return d;
	});
	const archive = archivedCoverage(quake).then((found) => {
		if (found.length > 0) add({ articles: mergeCoverage(story.articles, found) });
	});
	const usgs = (async () => {
		const id = knownUsgsId ?? usgsIdOf(quake) ?? (await detail)?.usgsId;
		if (!id || stopped) return;
		const found = await fetchUsgsImpact(id);
		if (!found) return;
		add({ usgs: found });
		const lines = found.contoursUrl ? await measuredShaking(found.contoursUrl) : null;
		if (lines && lines.features.length > 0) add({ shaking: lines, measured: true });
	})();
	Promise.allSettled([detail, archive, usgs]).then(() => add({ complete: true }));

	return () => {
		stopped = true;
	};
}
