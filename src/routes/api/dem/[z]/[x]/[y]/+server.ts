import type { RequestHandler } from './$types';

const UPSTREAM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';

/**
 * Valid tile bounding box around the Philippines + visible tilted horizon:
 * lon [104°E .. 144°E], lat [-8°S .. 34°N]. Keeps this edge cache scoped to the app.
 */
function inAllowedTileBounds(z: number, x: number, y: number): boolean {
	if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return false;
	if (z < 0 || z > 11) return false;
	const n = 1 << z;
	if (x < 0 || x >= n || y < 0 || y >= n) return false;
	if (z <= 3) return true;
	const lonW = (x / n) * 360 - 180;
	const lonE = ((x + 1) / n) * 360 - 180;
	const latN = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
	const latS = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) / Math.PI;
	return lonE >= 102 && lonW <= 146 && latN >= -10 && latS <= 36;
}

/**
 * GET /api/dem/{z}/{x}/{y}.png
 * Edge-cached proxy for AWS Open Data Terrarium elevation tiles.
 *
 * Why proxy through Cloudflare Pages?
 * - Direct s3.amazonaws.com serves from US-East-1 over HTTP/1.1 (6 concurrent connections),
 *   causing 10+ seconds of queueing from Southeast Asia.
 * - Serving from our own origin uses the already-open HTTP/2 or HTTP/3 connection to the
 *   nearest Cloudflare PoP and caches each immutable tile at the edge for 1 year.
 */
export const GET: RequestHandler = async ({ params, request, fetch }) => {
	const z = Number(params.z);
	const x = Number(params.x);
	const yRaw = params.y.endsWith('.png') ? params.y.slice(0, -4) : params.y;
	const y = Number(yRaw);

	if (!inAllowedTileBounds(z, x, y)) {
		return new Response('Tile out of bounds', { status: 404 });
	}

	const edgeCache = (globalThis.caches as { default?: Cache } | undefined)?.default;
	const cacheKey = new Request(request.url, { method: 'GET' });
	if (edgeCache) {
		const cached = await edgeCache.match(cacheKey);
		if (cached) return cached;
	}

	const upstream = await fetch(`${UPSTREAM}/${z}/${x}/${y}.png`);
	if (!upstream.ok) {
		return new Response('Tile unavailable', { status: upstream.status === 404 ? 404 : 502 });
	}

	const headers = new Headers({
		'content-type': 'image/png',
		'cache-control': 'public, max-age=31536000, immutable',
		'access-control-allow-origin': '*'
	});
	const body = await upstream.arrayBuffer();
	const response = new Response(body, { status: 200, headers });

	if (edgeCache) {
		await edgeCache.put(cacheKey, response.clone()).catch(() => {});
	}

	return response;
};
