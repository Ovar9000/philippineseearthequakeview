/**
 * The sinking plates ("slabs") under the Philippines, from the USGS Slab2 model.
 * scripts/build-slabs.ts turns the model's depth contours into the small triangle meshes
 * in static/geology/slabs.json.
 */
export interface Slab {
	id: string;
	name: string;
	/** One line on which plate this is and where it is going. */
	note: string;
	maxDepth: number;
	/** Flat [lon, lat, depthKm, …]. */
	points: number[];
	/** Flat vertex indices, three per triangle. */
	triangles: number[];
}

export interface SlabFile {
	source: string;
	slabs: Slab[];
}

/** Depth of the slab's upper surface under a point, km. Null where the slab isn't. */
export function slabDepth(slab: Slab, lon: number, lat: number): number | null {
	const { points: p, triangles: t } = slab;
	for (let i = 0; i < t.length; i += 3) {
		const a = t[i] * 3;
		const b = t[i + 1] * 3;
		const c = t[i + 2] * 3;
		const det = (p[b + 1] - p[c + 1]) * (p[a] - p[c]) + (p[c] - p[b]) * (p[a + 1] - p[c + 1]);
		if (det === 0) continue;
		const u = ((p[b + 1] - p[c + 1]) * (lon - p[c]) + (p[c] - p[b]) * (lat - p[c + 1])) / det;
		const v = ((p[c + 1] - p[a + 1]) * (lon - p[c]) + (p[a] - p[c]) * (lat - p[c + 1])) / det;
		if (u < 0 || v < 0 || u + v > 1) continue;
		return u * p[a + 2] + v * p[b + 2] + (1 - u - v) * p[c + 2];
	}
	return null;
}

/**
 * The slab a quake broke in, if any. Quakes happen in the slab's cold upper part, so from
 * a little above its surface (the model is good to 10–20 km) to about 50 km inside.
 */
export function slabOfQuake(
	slabs: Slab[],
	quake: { lon: number; lat: number; depth: number }
): Slab | null {
	let best: Slab | null = null;
	let bestGap = Infinity;
	for (const slab of slabs) {
		const top = slabDepth(slab, quake.lon, quake.lat);
		if (top === null) continue;
		const inside = quake.depth - top;
		if (inside < -20 || inside > 50) continue;
		if (Math.abs(inside) < bestGap) {
			best = slab;
			bestGap = Math.abs(inside);
		}
	}
	return best;
}
