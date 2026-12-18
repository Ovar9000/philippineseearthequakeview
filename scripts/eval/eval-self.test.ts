/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { analyzeMapScreenshot, compareScreenshots, decodePng } from './png.js';
import { categorizeRequest, runShowcaseEval, summarize } from './showcase.js';

/** Build a tiny valid 8-bit RGBA PNG in memory to test our PNG decoder + visual metrics without disk fixtures. */
function makeSolidPng(
	width: number,
	height: number,
	fill: (x: number, y: number) => [number, number, number, number]
): Uint8Array {
	const crcTable = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		crcTable[n] = c >>> 0;
	}
	const crc32 = (buf: Uint8Array) => {
		let c = 0xffffffff;
		for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
		return (c ^ 0xffffffff) >>> 0;
	};
	const chunk = (type: string, data: Uint8Array) => {
		const out = new Uint8Array(12 + data.length);
		const view = new DataView(out.buffer);
		view.setUint32(0, data.length);
		for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
		out.set(data, 8);
		view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
		return out;
	};

	const ihdr = new Uint8Array(13);
	const ihdrView = new DataView(ihdr.buffer);
	ihdrView.setUint32(0, width);
	ihdrView.setUint32(4, height);
	ihdr[8] = 8; // 8-bit
	ihdr[9] = 6; // RGBA

	const raw = new Uint8Array(height * (1 + width * 4));
	for (let y = 0; y < height; y++) {
		const row = y * (1 + width * 4);
		raw[row] = 0; // filter None
		for (let x = 0; x < width; x++) {
			const [r, g, b, a] = fill(x, y);
			const p = row + 1 + x * 4;
			raw[p] = r;
			raw[p + 1] = g;
			raw[p + 2] = b;
			raw[p + 3] = a;
		}
	}

	const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
	const c1 = chunk('IHDR', ihdr);
	const c2 = chunk('IDAT', deflateSync(raw));
	const c3 = chunk('IEND', new Uint8Array(0));
	const full = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
	full.set(sig, 0);
	full.set(c1, sig.length);
	full.set(c2, sig.length + c1.length);
	full.set(c3, sig.length + c1.length + c2.length);
	return full;
}

describe('eval harness self-test (testing the test)', () => {
	test('PNG decoder + visual analyzer catches blank abyss vs rich map+quakes', () => {
		// Synthetic blank abyss (#0e0f12) must fail visual quality threshold
		const blank = decodePng(makeSolidPng(200, 140, () => [14, 15, 18, 255]));
		const blankVis = analyzeMapScreenshot(blank);
		expect(blankVis.richnessScore).toBe(0);
		expect(blankVis.quakeColorRatio).toBe(0);

		// Synthetic map with bathymetry gradient + pink/yellow quake dots must score high
		const rich = decodePng(
			makeSolidPng(200, 140, (x, y) => {
				if ((x % 17 === 0 && y % 13 === 0) || (x === 110 && y === 60)) return [252, 105, 171, 255];
				if (x > 80 && x < 160) return [42 + ((x + y) % 16), 40 + ((x + y) % 16), 44, 255];
				return [14, 15, 18, 255];
			})
		);
		const richVis = analyzeMapScreenshot(rich);
		expect(richVis.richnessScore).toBeGreaterThanOrEqual(80);
		expect(richVis.reliefRatio).toBeGreaterThan(0.25);
		expect(richVis.quakeColorRatio).toBeGreaterThan(0.002);

		// SSIM detects visual regression (rich vs blank << 0.85, rich vs rich === 1)
		const same = compareScreenshots(rich, rich);
		expect(same.ssim).toBe(1);
		expect(same.mae).toBe(0);

		const degraded = compareScreenshots(rich, blank);
		expect(degraded.ssim).toBeLessThan(0.8);
		expect(degraded.mae).toBeGreaterThan(10);
	});

	test('statistical aggregator rejects single-run outlier noise via median & MAD', () => {
		const noisy = summarize([1200, 1250, 1220, 1180, 9500]);
		expect(noisy.median).toBe(1220);
		expect(noisy.mad).toBeLessThan(50);
		expect(noisy.p95).toBe(9500);
	});

	test('network categorizer accurately classifies map tiles, API, and bundles', () => {
		const origin = 'https://earthquake.masba.tech';
		expect(
			categorizeRequest(
				'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/5/26/14.png',
				origin
			)
		).toBe('aws-dem');
		expect(categorizeRequest('https://tiles.openfreemap.org/planet/2026/5/26/14.pbf', origin)).toBe(
			'openfreemap'
		);
		expect(
			categorizeRequest(
				'https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/0-255.pbf',
				origin
			)
		).toBe('map-fonts');
		expect(categorizeRequest('https://earthquake.masba.tech/api/quakes?days=30', origin)).toBe(
			'api'
		);
		expect(
			categorizeRequest('https://earthquake.masba.tech/_app/immutable/chunks/app.js', origin)
		).toBe('js');
	});

	test('end-to-end GPU harness fails loudly on a blank/errored page and stays well under 30s', async () => {
		const server = Bun.serve({
			port: 0,
			fetch: () =>
				new Response(
					`<!doctype html><html><body style="margin:0;background:#0e0f12"><div class="summary">Loading…</div><script>console.error("synthetic-regression");</script></body></html>`,
					{ headers: { 'content-type': 'text/html' } }
				)
		});
		const t0 = performance.now();
		try {
			// Use tiny maxWait via direct runShowcaseEval? Run 1 fast pass against broken fixture.
			const report = await runShowcaseEval({
				url: `http://127.0.0.1:${server.port}/`,
				runs: 1,
				gpu: true,
				maxWaitMs: 1200
			});
			const elapsed = performance.now() - t0;
			expect(report.passed).toBe(false);
			expect(report.failures.some((f) => f.includes('synthetic-regression'))).toBe(true);
			expect(report.failures.some((f) => f.includes('visual richness'))).toBe(true);
			expect(elapsed).toBeLessThan(15_000);
		} finally {
			server.stop(true);
		}
	}, 30_000);
});
