/** The catalogue starts in 1901 (USGS's earliest Philippine record in our area). */
export const FIRST_DECADE = 1900;

export function currentDecade(now = Date.now()): number {
	return Math.floor(new Date(now).getUTCFullYear() / 10) * 10;
}

/** Newest first, so the most relevant history appears first while the rest loads. */
export function decadesNewestFirst(now = Date.now()): number[] {
	const out: number[] = [];
	for (let d = currentDecade(now); d >= FIRST_DECADE; d -= 10) out.push(d);
	return out;
}
