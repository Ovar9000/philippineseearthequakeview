/**
 * Lines of equal shaking around a quake, for the map.
 *
 * Where USGS has made a ShakeMap we draw its lines, which follow the ground and the fault.
 * Everywhere else we draw plain circles from our own estimate, dashed so nobody mistakes
 * them for a measurement.
 */
import type { Feature, FeatureCollection, MultiLineString, Polygon } from 'geojson';
import { offsetKm } from '../map/geo.js';
import { reachOfIntensity, roman } from './intensity.js';
import type { Quake } from './types.js';

/** Below this nobody outside a tall building notices. */
const LOWEST = 3;

export function estimatedShaking(
	quake: Pick<Quake, 'lat' | 'lon' | 'mag' | 'depth'>
): FeatureCollection {
	const features: Feature<Polygon>[] = [];
	for (let mmi = LOWEST; mmi <= 9; mmi++) {
		const km = reachOfIntensity(mmi, quake.mag, quake.depth);
		// A ring of a few km would only hide the quake it surrounds.
		if (km === null || km < 6) break;
		const ring = Array.from({ length: 73 }, (_, i) => offsetKm(quake, km, i * 5));
		features.push({
			type: 'Feature',
			properties: { mmi, label: roman(mmi), estimated: true },
			geometry: { type: 'Polygon', coordinates: [ring] }
		});
	}
	return { type: 'FeatureCollection', features };
}

/** USGS draws a line every half step; whole steps are the ones with a name. */
export async function measuredShaking(url: string): Promise<FeatureCollection | null> {
	try {
		const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
		if (!res.ok) return null;
		const body = (await res.json()) as FeatureCollection<MultiLineString, { value: number }>;
		return {
			type: 'FeatureCollection',
			features: body.features
				.filter((f) => Number.isInteger(f.properties.value) && f.properties.value >= LOWEST)
				.map((f) => ({
					type: 'Feature',
					properties: {
						mmi: f.properties.value,
						label: roman(f.properties.value),
						estimated: false
					},
					geometry: f.geometry
				}))
		};
	} catch {
		return null;
	}
}
