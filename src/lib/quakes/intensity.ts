/**
 * A rough estimate of how strongly a quake shook places at different distances.
 *
 * Magnitude is the size of the quake; intensity is what it did where you were standing.
 * This is the equation of Allen, Wald and Worden (2012) for quakes in the Earth's crust,
 * in its simplest form: distance from the source and nothing about the local ground. Soft
 * soil can shake a full step harder, so always present the result as an estimate, and
 * prefer a measured ShakeMap where there is one.
 */
const C = { c0: 2.085, c1: 1.428, c2: -1.402, c4: 0.078, m1: -0.209, m2: 2.042 };

/** Estimated intensity on the Modified Mercalli scale (1–12, as a decimal). */
export function estimateIntensity(mag: number, surfaceKm: number, depthKm: number): number {
	const r = Math.hypot(surfaceKm, Math.max(depthKm, 1));
	const rm = C.m1 + C.m2 * Math.exp(mag - 5);
	const mmi =
		C.c0 +
		C.c1 * mag +
		C.c2 * Math.log(Math.sqrt(r * r + rm * rm)) +
		(r > 50 ? C.c4 * Math.log(r / 50) : 0);
	return Math.min(10, Math.max(1, mmi));
}

/** How far on the surface the shaking still reached `mmi`, km. Null if it never did. */
export function reachOfIntensity(mmi: number, mag: number, depthKm: number): number | null {
	if (estimateIntensity(mag, 0, depthKm) < mmi) return null;
	let near = 0;
	let far = 2000;
	for (let i = 0; i < 40; i++) {
		const mid = (near + far) / 2;
		if (estimateIntensity(mag, mid, depthKm) >= mmi) near = mid;
		else far = mid;
	}
	return near;
}

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
export const roman = (mmi: number) => ROMAN[Math.min(12, Math.max(1, Math.round(mmi)))];

/** What each step feels like, in a few words. */
const FEELS: Record<number, string> = {
	1: 'not felt',
	2: 'barely felt',
	3: 'weak',
	4: 'light',
	5: 'moderate',
	6: 'strong',
	7: 'very strong',
	8: 'severe',
	9: 'violent',
	10: 'extreme'
};
export const feelsLike = (mmi: number) => FEELS[Math.min(10, Math.max(1, Math.round(mmi)))];
