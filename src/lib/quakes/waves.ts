/**
 * How earthquake waves travel, simplified for the map.
 *
 * Two kinds leave the source together. P waves squeeze the rock and are faster but weak:
 * the first small jolt. S waves shake it sideways, follow behind, and do the damage.
 * Real waves speed up with depth and bend; one average speed each is within about 10%
 * at the distances shown here.
 */
export const P_KM_S = 7.6;
export const S_KM_S = 4.3;

/** The map plays waves this many times faster than they travel. */
export const WAVE_SPEEDUP = 20;

/** Straight-line distance from the source, which is underground, to a surface point. */
export const slantKm = (surfaceKm: number, depthKm: number) => Math.hypot(surfaceKm, depthKm);

/** Seconds from the start of the quake until each wave reaches a place. */
export function arrivalSeconds(surfaceKm: number, depthKm: number): { p: number; s: number } {
	const km = slantKm(surfaceKm, depthKm);
	return { p: km / P_KM_S, s: km / S_KM_S };
}

/** Radius on the surface of a wave `km` from its source; null while still underground. */
export function surfaceRadiusKm(km: number, depthKm: number): number | null {
	return km > depthKm ? Math.sqrt(km * km - depthKm * depthKm) : null;
}

/** How far out the map follows the waves: roughly as far as people could feel them. */
export const waveReachKm = (mag: number) => Math.min(1100, Math.max(180, 180 + (mag - 4) * 230));
