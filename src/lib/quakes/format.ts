/** Philippine Standard Time is UTC+8 with no daylight saving. */
const PHT = new Intl.DateTimeFormat('en-PH', {
	timeZone: 'Asia/Manila',
	dateStyle: 'medium',
	timeStyle: 'short'
});

const RELATIVE = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

export function formatPht(ms: number): string {
	return `${PHT.format(ms)} PHT`;
}

export function formatRelative(ms: number, now = Date.now()): string {
	const diffMin = Math.round((ms - now) / 60_000);
	if (Math.abs(diffMin) < 60) return RELATIVE.format(diffMin, 'minute');
	const diffH = Math.round(diffMin / 60);
	if (Math.abs(diffH) < 48) return RELATIVE.format(diffH, 'hour');
	return RELATIVE.format(Math.round(diffH / 24), 'day');
}

export function formatCoord(lat: number, lon: number): string {
	const ns = lat >= 0 ? 'N' : 'S';
	const ew = lon >= 0 ? 'E' : 'W';
	return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lon).toFixed(2)}°${ew}`;
}
