const DEG = Math.PI / 180;
const EARTH_RADIUS_KM = 6371;

/** The point `km` away from another along a compass bearing. */
export function offsetKm(
	at: { lon: number; lat: number },
	km: number,
	bearing: number
): [number, number] {
	const d = km / EARTH_RADIUS_KM;
	const lat1 = at.lat * DEG;
	const b = bearing * DEG;
	const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
	const dLon = Math.atan2(
		Math.sin(b) * Math.sin(d) * Math.cos(lat1),
		Math.cos(d) - Math.sin(lat1) * Math.sin(lat2)
	);
	return [at.lon + dLon / DEG, lat2 / DEG];
}
