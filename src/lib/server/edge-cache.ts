/**
 * Serve a GET from Cloudflare's edge cache, or build the response and keep it there.
 * The response's own cache-control header decides how long it lives.
 */
export async function edgeCached(
	request: Request,
	build: () => Promise<Response>
): Promise<Response> {
	const cache = (globalThis.caches as { default?: Cache } | undefined)?.default;
	const key = new Request(request.url, { method: 'GET' });
	const hit = await cache?.match(key);
	if (hit) return hit;
	const response = await build();
	if (response.ok) await cache?.put(key, response.clone()).catch(() => {});
	return response;
}
