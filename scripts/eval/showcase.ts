import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchGpuBrowser } from './cdp.js';
import {
	analyzeMapScreenshot,
	compareScreenshots,
	decodePng,
	type VisualDiff,
	type VisualMetrics
} from './png.js';

export interface RequestStat {
	url: string;
	host: string;
	category: string;
	status: number;
	encodedBytes: number;
	startMs: number;
	endMs: number;
	durationMs: number;
	failed: boolean;
}

export interface RunMetrics {
	runIndex: number;
	gpuRenderer: string;
	hardwareGpu: boolean;
	ttfbMs: number;
	fcpMs: number;
	lcpMs: number;
	cls: number;
	tbtMs: number;
	longTaskCount: number;
	firstQuakeDataMs: number;
	firstMapCanvasMs: number;
	mapInteractiveMs: number;
	networkIdleMs: number;
	quakeCountInitial: number;
	totalRequests: number;
	failedSameOriginRequests: number;
	totalTransferKB: number;
	jsTransferKB: number;
	cssTransferKB: number;
	fontTransferKB: number;
	apiTransferKB: number;
	tileTransferKB: number;
	tileCount: number;
	demTileCount: number;
	vectorTileCount: number;
	consoleErrors: string[];
	pageErrors: string[];
	visual: VisualMetrics;
	visualDiffVsBaseline?: VisualDiff;
	interactions?: {
		orbitFps: number;
		orbitP50FrameMs: number;
		orbitP95FrameMs: number;
		orbitJankFrames: number;
		orbitRotated: boolean;
		playbackFps: number;
		playbackP95FrameMs: number;
		playbackJankFrames: number;
		playbackAdvanced: boolean;
		crossSectionOpenMs: number;
		crossSectionHasPixels: boolean;
		filterWorked: boolean;
		allHistoryLoadMs: number;
		allHistoryCount: number;
	};
	slowestRequests: Array<{
		url: string;
		category: string;
		endMs: number;
		durationMs: number;
		kb: number;
	}>;
}

export interface SummaryStats {
	median: number;
	p95: number;
	min: number;
	max: number;
	mad: number;
}

export interface EvalReport {
	url: string;
	timestamp: string;
	runs: number;
	gpuRenderer: string;
	hardwareGpu: boolean;
	stats: Record<string, SummaryStats>;
	transferSummary: {
		totalKB: number;
		jsKB: number;
		cssKB: number;
		fontKB: number;
		apiKB: number;
		tileKB: number;
		tileCount: number;
		demTileCount: number;
		vectorTileCount: number;
	};
	visual: VisualMetrics;
	visualDiffVsBaseline?: VisualDiff;
	interactions?: RunMetrics['interactions'];
	scores: {
		load: number;
		animation: number;
		responsiveness: number;
		visualQuality: number;
		featureIntegrity: number;
		overall: number;
	};
	passed: boolean;
	failures: string[];
	slowestRequests: RunMetrics['slowestRequests'];
	rawRuns: RunMetrics[];
}

export function categorizeRequest(url: string, targetOrigin: string): string {
	try {
		const u = new URL(url);
		if (u.host.includes('elevation-tiles-prod') || u.pathname.includes('/terrarium/'))
			return 'aws-dem';
		if (u.host.includes('openfreemap.org')) {
			if (u.pathname.includes('/fonts/')) return 'map-fonts';
			return 'openfreemap';
		}
		if (u.origin === targetOrigin) {
			if (u.pathname === '/' || u.pathname === '') return 'html';
			if (u.pathname.startsWith('/api/')) return 'api';
			if (u.pathname.endsWith('.js') || u.pathname.endsWith('.mjs')) return 'js';
			if (u.pathname.endsWith('.css')) return 'css';
			if (u.pathname.endsWith('.woff2') || u.pathname.endsWith('.woff')) return 'font';
			if (u.pathname.endsWith('.json')) return 'static-data';
			return 'same-origin';
		}
		return 'third-party';
	} catch {
		return 'other';
	}
}

export function summarize(values: number[]): SummaryStats {
	const sorted = [...values].sort((a, b) => a - b);
	const n = sorted.length;
	if (n === 0) return { median: 0, p95: 0, min: 0, max: 0, mad: 0 };
	const median = n % 2 === 1 ? sorted[(n - 1) >> 1] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
	const p95 = sorted[Math.min(n - 1, Math.ceil(n * 0.95) - 1)];
	const absDevs = sorted.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
	const mad = n % 2 === 1 ? absDevs[(n - 1) >> 1] : (absDevs[n / 2 - 1] + absDevs[n / 2]) / 2;
	return {
		median: Number(median.toFixed(1)),
		p95: Number(p95.toFixed(1)),
		min: Number(sorted[0].toFixed(1)),
		max: Number(sorted[n - 1].toFixed(1)),
		mad: Number(mad.toFixed(1))
	};
}

/** Smooth clamping score: <= ideal gives 100, >= poor gives 0. */
function lowerIsBetterScore(val: number, ideal: number, poor: number): number {
	if (val <= ideal) return 100;
	if (val >= poor) return 0;
	return Math.round(100 * (1 - (val - ideal) / (poor - ideal)));
}

function higherIsBetterScore(val: number, poor: number, ideal: number): number {
	if (val >= ideal) return 100;
	if (val <= poor) return 0;
	return Math.round(100 * ((val - poor) / (ideal - poor)));
}

const OBSERVER_INIT_SCRIPT = `(() => {
	window.__EVAL__ = {
		fcp: 0,
		lcp: 0,
		cls: 0,
		longTasks: [],
		firstQuakeDataMs: 0,
		firstMapCanvasMs: 0,
		mapReadyMs: 0
	};
	try {
		new PerformanceObserver((list) => {
			for (const e of list.getEntries()) {
				if (e.name === 'first-contentful-paint' && !window.__EVAL__.fcp) {
					window.__EVAL__.fcp = e.startTime;
				}
			}
		}).observe({ type: 'paint', buffered: true });
	} catch {}
	try {
		new PerformanceObserver((list) => {
			const entries = list.getEntries();
			const last = entries[entries.length - 1];
			if (last) window.__EVAL__.lcp = last.startTime;
		}).observe({ type: 'largest-contentful-paint', buffered: true });
	} catch {}
	try {
		new PerformanceObserver((list) => {
			for (const e of list.getEntries()) {
				if (!e.hadRecentInput) window.__EVAL__.cls += e.value;
			}
		}).observe({ type: 'layout-shift', buffered: true });
	} catch {}
	try {
		new PerformanceObserver((list) => {
			for (const e of list.getEntries()) {
				window.__EVAL__.longTasks.push({ start: e.startTime, duration: e.duration });
			}
		}).observe({ type: 'longtask', buffered: true });
	} catch {}
})();`;

export async function runSingleEvaluation(opts: {
	url: string;
	runIndex: number;
	runInteractions: boolean;
	gpu?: boolean;
	maxWaitMs?: number;
	saveScreenshotPath?: string;
	baselineScreenshotPath?: string;
}): Promise<RunMetrics> {
	const { url, runIndex, runInteractions, gpu = true, maxWaitMs = 28_000 } = opts;
	const targetOrigin = new URL(url).origin;
	const browser = await launchGpuBrowser({ gpu });
	const consoleErrors: string[] = [];
	const pageErrors: string[] = [];

	const reqMap = new Map<string, Partial<RequestStat> & { tsStart?: number }>();
	const activeReqIds = new Set<string>();
	let navTs = 0;
	let lastNetworkActivityMs = 0;

	try {
		await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: OBSERVER_INIT_SCRIPT });

		browser.on('Runtime.consoleAPICalled', (p) => {
			if (p.type === 'error') {
				const args = (p.args as Array<{ value?: unknown; description?: string }>) ?? [];
				consoleErrors.push(args.map((a) => a.value ?? a.description ?? '').join(' '));
			}
		});
		browser.on('Runtime.exceptionThrown', (p) => {
			const details = p.exceptionDetails as
				{ text?: string; exception?: { description?: string } } | undefined;
			pageErrors.push(details?.exception?.description ?? details?.text ?? 'Unknown exception');
		});

		browser.on('Network.requestWillBeSent', (p) => {
			const id = String(p.requestId);
			const req = p.request as { url: string };
			const ts = Number(p.timestamp);
			if (!navTs) navTs = ts;
			activeReqIds.add(id);
			lastNetworkActivityMs = (ts - navTs) * 1000;
			reqMap.set(id, {
				url: req.url,
				host: (() => {
					try {
						return new URL(req.url).host;
					} catch {
						return '';
					}
				})(),
				category: categorizeRequest(req.url, targetOrigin),
				tsStart: ts,
				startMs: (ts - navTs) * 1000,
				encodedBytes: 0,
				status: 0,
				failed: false
			});
		});

		browser.on('Network.responseReceived', (p) => {
			const rec = reqMap.get(String(p.requestId));
			const resp = p.response as { status: number; encodedDataLength?: number };
			if (rec) {
				rec.status = resp.status;
				if (resp.encodedDataLength) rec.encodedBytes = resp.encodedDataLength;
			}
		});

		browser.on('Network.loadingFinished', (p) => {
			const id = String(p.requestId);
			const rec = reqMap.get(id);
			const ts = Number(p.timestamp);
			activeReqIds.delete(id);
			lastNetworkActivityMs = (ts - navTs) * 1000;
			if (rec) {
				rec.endMs = (ts - navTs) * 1000;
				rec.durationMs = Math.max(0, rec.endMs - (rec.startMs ?? 0));
				if (typeof p.encodedDataLength === 'number' && p.encodedDataLength > 0) {
					rec.encodedBytes = p.encodedDataLength;
				}
			}
		});

		browser.on('Network.loadingFailed', (p) => {
			const id = String(p.requestId);
			const rec = reqMap.get(id);
			const ts = Number(p.timestamp);
			activeReqIds.delete(id);
			lastNetworkActivityMs = (ts - navTs) * 1000;
			if (rec) {
				rec.endMs = (ts - navTs) * 1000;
				rec.durationMs = Math.max(0, rec.endMs - (rec.startMs ?? 0));
				rec.failed = !Boolean(p.canceled);
			}
		});

		const navStartWall = performance.now();
		await browser.send('Page.navigate', { url });

		// Poll until initial view is loaded & visually painted + network settles (hard cap = maxWaitMs).
		let firstQuakeDataMs = 0;
		let firstMapCanvasMs = 0;
		let mapInteractiveMs = 0;
		let quakeCountInitial = 0;
		let settledAt = 0;

		const deadline = navStartWall + maxWaitMs;
		while (performance.now() < deadline) {
			const elapsed = performance.now() - navStartWall;
			const probe = await browser.evaluate<{
				hasData: boolean;
				quakeCount: number;
				canvasCount: number;
				mapReady: boolean;
			}>(`(() => {
				const summary = document.querySelector('.summary')?.textContent || '';
				const m = summary.match(/([\\d,]+)\\s*·/);
				const hasData = Boolean(m) && !summary.includes('Loading');
				const quakeCount = m ? Number(m[1].replace(/,/g, '')) : 0;
				const canvases = Array.from(document.querySelectorAll('canvas'));
				const mapCanvas = document.querySelector('.maplibregl-canvas');
				const mapReady = Boolean(mapCanvas && mapCanvas.width > 0);
				return { hasData, quakeCount, canvasCount: canvases.length, mapReady };
			})()`);

			if (probe.hasData && !firstQuakeDataMs) {
				firstQuakeDataMs = elapsed;
				quakeCountInitial = probe.quakeCount;
			}
			if (probe.mapReady && !firstMapCanvasMs) {
				firstMapCanvasMs = elapsed;
			}
			if (probe.hasData && probe.mapReady && !mapInteractiveMs) {
				// Confirm the rendered map actually painted non-abyss pixels (real first meaningful visual frame!)
				const shot = decodePng(await browser.screenshot());
				const vis = analyzeMapScreenshot(shot);
				if (vis.reliefRatio >= 0.08 && vis.quakeColorRatio >= 0.0002) {
					mapInteractiveMs = elapsed;
				}
			}

			// Consider network idle once both data + visual render are up AND either no active requests
			// for 700ms, or 1500ms of quiet (guards against worker/preload streams without loadingFinished).
			const quietFor = performance.now() - navStartWall - lastNetworkActivityMs;
			if (
				mapInteractiveMs > 0 &&
				((activeReqIds.size === 0 && quietFor >= 700) || quietFor >= 1500)
			) {
				settledAt = lastNetworkActivityMs;
				break;
			}
			await Bun.sleep(150);
		}

		// Final settled screenshot & visual analysis
		const finalShotBytes = await browser.screenshot();
		if (opts.saveScreenshotPath) {
			writeFileSync(opts.saveScreenshotPath, finalShotBytes);
		}
		const decodedShot = decodePng(finalShotBytes);
		const visual = analyzeMapScreenshot(decodedShot);
		let visualDiffVsBaseline: VisualDiff | undefined;
		if (opts.baselineScreenshotPath && existsSync(opts.baselineScreenshotPath)) {
			const basePng = decodePng(readFileSync(opts.baselineScreenshotPath));
			visualDiffVsBaseline = compareScreenshots(basePng, decodedShot);
		}

		// Collect browser-side performance & GPU renderer info
		const perf = await browser.evaluate<{
			ttfb: number;
			fcp: number;
			lcp: number;
			cls: number;
			tbt: number;
			longTaskCount: number;
			gpuRenderer: string;
		}>(`(() => {
			const nav = performance.getEntriesByType('navigation')[0];
			const ev = window.__EVAL__ || { fcp: 0, lcp: 0, cls: 0, longTasks: [] };
			const tbt = (ev.longTasks || []).reduce((s, t) => s + Math.max(0, t.duration - 50), 0);
			let gpuRenderer = 'unknown';
			try {
				const c = document.createElement('canvas');
				const gl = c.getContext('webgl2') || c.getContext('webgl');
				const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
				if (gl && ext) gpuRenderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
				else if (gl) gpuRenderer = String(gl.getParameter(gl.RENDERER));
			} catch {}
			return {
				ttfb: nav ? nav.responseStart : 0,
				fcp: ev.fcp || 0,
				lcp: ev.lcp || ev.fcp || 0,
				cls: ev.cls || 0,
				tbt,
				longTaskCount: (ev.longTasks || []).length,
				gpuRenderer
			};
		})()`);

		// Freeze initial-load network snapshot BEFORE running interactions so interaction fetches don't pollute initial metrics.
		const initialRequests = [...reqMap.values()]
			.filter((r): r is RequestStat => Boolean(r.url))
			.map((r) => ({ ...r }));
		const initialNetworkIdleMs = Math.round(settledAt || lastNetworkActivityMs || maxWaitMs);

		// Optional full interaction & GPU animation suite (run on the first run or when requested to keep total runtime fast)
		let interactions: RunMetrics['interactions'] | undefined;
		if (runInteractions) {
			interactions = await runInteractionBenchmarks(browser);
		}

		// Aggregate initial-load network stats
		const requests = initialRequests;
		const sumKB = (pred: (r: RequestStat) => boolean) =>
			Number(
				(requests.filter(pred).reduce((s, r) => s + (r.encodedBytes || 0), 0) / 1024).toFixed(1)
			);

		const failedSameOriginRequests = requests.filter(
			(r) => r.url.startsWith(targetOrigin) && (r.failed || (r.status >= 400 && r.status !== 0))
		).length;

		const tileReqs = requests.filter(
			(r) => r.category === 'aws-dem' || r.category === 'openfreemap'
		);
		const slowestRequests = requests
			.filter((r) => (r.endMs ?? 0) > 0)
			.sort((a, b) => (b.endMs ?? 0) - (a.endMs ?? 0))
			.slice(0, 8)
			.map((r) => ({
				url: r.url.length > 90 ? r.url.slice(0, 87) + '...' : r.url,
				category: r.category,
				endMs: Math.round(r.endMs ?? 0),
				durationMs: Math.round(r.durationMs ?? 0),
				kb: Number(((r.encodedBytes || 0) / 1024).toFixed(1))
			}));

		const hardwareGpu =
			!/swiftshader|software|llvmpipe/i.test(perf.gpuRenderer) && perf.gpuRenderer !== 'unknown';

		return {
			runIndex,
			gpuRenderer: perf.gpuRenderer,
			hardwareGpu,
			ttfbMs: Math.round(perf.ttfb),
			fcpMs: Math.round(perf.fcp),
			lcpMs: Math.round(perf.lcp),
			cls: Number(perf.cls.toFixed(4)),
			tbtMs: Math.round(perf.tbt),
			longTaskCount: perf.longTaskCount,
			firstQuakeDataMs: Math.round(firstQuakeDataMs || maxWaitMs),
			firstMapCanvasMs: Math.round(firstMapCanvasMs || maxWaitMs),
			mapInteractiveMs: Math.round(mapInteractiveMs || maxWaitMs),
			networkIdleMs: initialNetworkIdleMs,
			quakeCountInitial,
			totalRequests: requests.length,
			failedSameOriginRequests,
			totalTransferKB: sumKB(() => true),
			jsTransferKB: sumKB((r) => r.category === 'js'),
			cssTransferKB: sumKB((r) => r.category === 'css'),
			fontTransferKB: sumKB((r) => r.category === 'font' || r.category === 'map-fonts'),
			apiTransferKB: sumKB((r) => r.category === 'api'),
			tileTransferKB: sumKB((r) => r.category === 'aws-dem' || r.category === 'openfreemap'),
			tileCount: tileReqs.length,
			demTileCount: requests.filter((r) => r.category === 'aws-dem').length,
			vectorTileCount: requests.filter((r) => r.category === 'openfreemap').length,
			consoleErrors,
			pageErrors,
			visual,
			visualDiffVsBaseline,
			interactions,
			slowestRequests
		};
	} finally {
		await browser.close();
	}
}

async function runInteractionBenchmarks(
	browser: Awaited<ReturnType<typeof launchGpuBrowser>>
): Promise<NonNullable<RunMetrics['interactions']>> {
	// 1. Orbit 3D animation benchmark (1.5s)
	const orbit = await browser.evaluate<{
		fps: number;
		p50: number;
		p95: number;
		jank: number;
		rotated: boolean;
	}>(`(async () => {
		const btn = Array.from(document.querySelectorAll('button')).find(b => /Orbit|Tour/.test(b.textContent || ''));
		if (!btn) return { fps: 0, p50: 999, p95: 999, jank: 99, rotated: false };
		const compass = () => document.querySelector('.maplibregl-ctrl-compass .maplibregl-ctrl-icon')?.getAttribute('style') || '';
		const before = compass();
		btn.click();
		const deltas = [];
		let last = performance.now();
		const end = last + 1500;
		await new Promise(resolve => {
			function step(now) {
				deltas.push(now - last);
				last = now;
				if (now < end) requestAnimationFrame(step);
				else resolve();
			}
			requestAnimationFrame(step);
		});
		const after = compass();
		btn.click(); // stop orbit
		deltas.shift(); // drop first partial frame
		const sorted = [...deltas].sort((a, b) => a - b);
		const avg = deltas.reduce((s, d) => s + d, 0) / Math.max(1, deltas.length);
		return {
			fps: Number((1000 / Math.max(1, avg)).toFixed(1)),
			p50: Number((sorted[Math.floor(sorted.length * 0.5)] || 0).toFixed(1)),
			p95: Number((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0).toFixed(1)),
			jank: deltas.filter(d => d > 50).length,
			rotated: before !== after
		};
	})()`);

	// 2. Timeline playback animation benchmark (1.5s)
	const playback = await browser.evaluate<{
		fps: number;
		p95: number;
		jank: number;
		advanced: boolean;
	}>(`(async () => {
		const playBtn = document.querySelector('button.play');
		if (!playBtn) return { fps: 0, p95: 999, jank: 99, advanced: false };
		playBtn.click();
		await new Promise(r => setTimeout(r, 80));
		const startLeft = document.querySelector('.playhead')?.style.left || '';
		const deltas = [];
		let last = performance.now();
		const end = last + 1500;
		await new Promise(resolve => {
			function step(now) {
				deltas.push(now - last);
				last = now;
				if (now < end) requestAnimationFrame(step);
				else resolve();
			}
			requestAnimationFrame(step);
		});
		const endLeft = document.querySelector('.playhead')?.style.left || '';
		const showAll = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Show all');
		if (showAll) showAll.click();
		else playBtn.click();
		deltas.shift();
		const sorted = [...deltas].sort((a, b) => a - b);
		const avg = deltas.reduce((s, d) => s + d, 0) / Math.max(1, deltas.length);
		return {
			fps: Number((1000 / Math.max(1, avg)).toFixed(1)),
			p95: Number((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0).toFixed(1)),
			jank: deltas.filter(d => d > 50).length,
			advanced: Boolean(endLeft && endLeft !== startLeft)
		};
	})()`);

	// 3. Filter interaction check (toggle magnitude filter & confirm count drops)
	const filterWorked = await browser.evaluate<boolean>(`(async () => {
		const getCount = () => {
			const m = (document.querySelector('.summary')?.textContent || '').match(/([\\d,]+)\\s*·/);
			return m ? Number(m[1].replace(/,/g, '')) : -1;
		};
		// The panel opens on News; the sliders live under Filters.
		document.querySelector('input[name="panel-tab"][value="filters"]')?.click();
		await new Promise(r => setTimeout(r, 80));
		const before = getCount();
		const magInput = document.querySelector('input[type="range"]');
		if (!magInput) return false;
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
		setter.call(magInput, '5');
		magInput.dispatchEvent(new Event('input', { bubbles: true }));
		await new Promise(r => setTimeout(r, 80));
		const after = getCount();
		setter.call(magInput, '1');
		magInput.dispatchEvent(new Event('input', { bubbles: true }));
		await new Promise(r => setTimeout(r, 80));
		return before > 0 && after >= 0 && after < before;
	})()`);

	// 4. Cross-section open & canvas draw check
	const xsec = await browser.evaluate<{ openMs: number; hasPixels: boolean }>(`(async () => {
		const tab = document.querySelector('input[name="panel-tab"][value="sections"]');
		if (!tab) return { openMs: 9999, hasPixels: false };
		tab.click();
		await new Promise(r => setTimeout(r, 50));
		const t0 = performance.now();
		const preset = Array.from(document.querySelectorAll('.section-buttons button.chip'))[0];
		if (!preset) return { openMs: 9999, hasPixels: false };
		preset.click();
		await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
		const openMs = performance.now() - t0;
		const canvas = document.querySelector('.xsec canvas');
		let hasPixels = false;
		if (canvas) {
			const ctx = canvas.getContext('2d');
			const img = ctx?.getImageData(0, 0, canvas.width, canvas.height).data;
			if (img) {
				for (let i = 3; i < img.length; i += 16) {
					if (img[i] > 0) { hasPixels = true; break; }
				}
			}
		}
		const closeBtn = document.querySelector('.xsec button[aria-label="Close cross-section"]');
		closeBtn?.click();
		const filterTab = document.querySelector('input[name="panel-tab"][value="filters"]');
		filterTab?.click();
		return { openMs: Number(openMs.toFixed(1)), hasPixels };
	})()`);

	// 5. Switch to "All" history (45,000+ quakes) and measure load + render time
	const allHistory = await browser.evaluate<{ ms: number; count: number }>(`(async () => {
		const radio = document.querySelector('input[name="window"][value="all"]');
		if (!radio) return { ms: 99999, count: 0 };
		const t0 = performance.now();
		radio.click();
		const deadline = t0 + 18000;
		while (performance.now() < deadline) {
			const text = document.querySelector('.summary')?.textContent || '';
			const updating = document.querySelector('.summary .updating');
			const m = text.match(/([\\d,]+)\\s*·\\s*since 1901/);
			if (m && !updating) {
				await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
				return { ms: Math.round(performance.now() - t0), count: Number(m[1].replace(/,/g, '')) };
			}
			await new Promise(r => setTimeout(r, 80));
		}
		return { ms: Math.round(performance.now() - t0), count: 0 };
	})()`);

	return {
		orbitFps: orbit.fps,
		orbitP50FrameMs: orbit.p50,
		orbitP95FrameMs: orbit.p95,
		orbitJankFrames: orbit.jank,
		orbitRotated: orbit.rotated,
		playbackFps: playback.fps,
		playbackP95FrameMs: playback.p95,
		playbackJankFrames: playback.jank,
		playbackAdvanced: playback.advanced,
		crossSectionOpenMs: xsec.openMs,
		crossSectionHasPixels: xsec.hasPixels,
		filterWorked,
		allHistoryLoadMs: allHistory.ms,
		allHistoryCount: allHistory.count
	};
}

export async function runShowcaseEval(opts: {
	url: string;
	runs?: number;
	outDir?: string;
	baselinePath?: string;
	saveBaseline?: boolean;
	gpu?: boolean;
	maxWaitMs?: number;
}): Promise<EvalReport> {
	const runs = opts.runs ?? 3;
	const outDir = opts.outDir;
	if (outDir) mkdirSync(outDir, { recursive: true });

	const rawRuns: RunMetrics[] = [];
	for (let i = 0; i < runs; i++) {
		const saveScreenshotPath = outDir
			? join(outDir, opts.saveBaseline && i === 0 ? 'baseline.png' : `run-${i + 1}.png`)
			: undefined;
		const res = await runSingleEvaluation({
			url: opts.url,
			runIndex: i + 1,
			runInteractions: i === 0, // full interaction + animation check on run 1; multi-run cold loads on all runs
			gpu: opts.gpu ?? true,
			maxWaitMs: opts.maxWaitMs ?? 25_000,
			saveScreenshotPath,
			baselineScreenshotPath: opts.saveBaseline ? undefined : opts.baselinePath
		});
		rawRuns.push(res);
	}

	const stats: Record<string, SummaryStats> = {
		ttfbMs: summarize(rawRuns.map((r) => r.ttfbMs)),
		fcpMs: summarize(rawRuns.map((r) => r.fcpMs)),
		lcpMs: summarize(rawRuns.map((r) => r.lcpMs)),
		tbtMs: summarize(rawRuns.map((r) => r.tbtMs)),
		firstQuakeDataMs: summarize(rawRuns.map((r) => r.firstQuakeDataMs)),
		firstMapCanvasMs: summarize(rawRuns.map((r) => r.firstMapCanvasMs)),
		mapInteractiveMs: summarize(rawRuns.map((r) => r.mapInteractiveMs)),
		networkIdleMs: summarize(rawRuns.map((r) => r.networkIdleMs))
	};

	const rep = rawRuns[0];
	const ix = rep.interactions;

	// Compute objective Showcase Scores (0-100)
	const loadScore = Math.round(
		lowerIsBetterScore(stats.mapInteractiveMs.median, 1200, 10_000) * 0.45 +
			lowerIsBetterScore(stats.firstQuakeDataMs.median, 400, 4000) * 0.2 +
			lowerIsBetterScore(stats.networkIdleMs.median, 2500, 14_000) * 0.2 +
			lowerIsBetterScore(stats.fcpMs.median, 500, 3000) * 0.15
	);

	const animationScore = ix
		? Math.round(
				higherIsBetterScore(ix.orbitFps, 20, 58) * 0.35 +
					higherIsBetterScore(ix.playbackFps, 20, 58) * 0.35 +
					lowerIsBetterScore(Math.max(ix.orbitP95FrameMs, ix.playbackP95FrameMs), 18, 60) * 0.2 +
					lowerIsBetterScore(ix.orbitJankFrames + ix.playbackJankFrames, 0, 8) * 0.1
			)
		: 0;

	const responsivenessScore = ix
		? Math.round(
				lowerIsBetterScore(stats.tbtMs.median, 100, 1200) * 0.4 +
					lowerIsBetterScore(ix.crossSectionOpenMs, 50, 500) * 0.2 +
					lowerIsBetterScore(ix.allHistoryLoadMs, 1500, 12_000) * 0.3 +
					lowerIsBetterScore(rep.cls, 0.01, 0.25) * 0.1
			)
		: 0;

	const ssimBonus = rep.visualDiffVsBaseline
		? Math.round(Math.min(1, rep.visualDiffVsBaseline.ssim / 0.92) * 100)
		: rep.visual.richnessScore;
	const visualQualityScore = rep.visualDiffVsBaseline
		? Math.round(rep.visual.richnessScore * 0.5 + ssimBonus * 0.5)
		: rep.visual.richnessScore;

	const failures: string[] = [];
	if (rawRuns.some((r) => r.consoleErrors.length > 0)) {
		failures.push(
			`Console errors: ${rawRuns
				.flatMap((r) => r.consoleErrors)
				.slice(0, 3)
				.join(' | ')}`
		);
	}
	if (rawRuns.some((r) => r.pageErrors.length > 0)) {
		failures.push(
			`Page errors: ${rawRuns
				.flatMap((r) => r.pageErrors)
				.slice(0, 3)
				.join(' | ')}`
		);
	}
	if (rawRuns.some((r) => r.failedSameOriginRequests > 0)) {
		failures.push('Failed same-origin network requests detected');
	}
	if (rep.quakeCountInitial <= 0) failures.push('Initial earthquake data did not render');
	if (rep.visual.richnessScore < 60)
		failures.push(`Low visual richness score (${rep.visual.richnessScore}/100)`);
	if (rep.visualDiffVsBaseline && rep.visualDiffVsBaseline.ssim < 0.85) {
		failures.push(`Visual regression vs baseline: SSIM=${rep.visualDiffVsBaseline.ssim}`);
	}
	if (ix) {
		if (!ix.orbitRotated) failures.push('Orbit animation did not rotate map bearing');
		if (!ix.playbackAdvanced) failures.push('Timeline playback did not advance playhead');
		if (!ix.filterWorked) failures.push('Magnitude filter did not update visible quake count');
		if (!ix.crossSectionHasPixels) failures.push('Cross-section canvas rendered empty');
		if (ix.allHistoryCount < 1000)
			failures.push(`All-history load returned too few quakes (${ix.allHistoryCount})`);
	}

	const featureIntegrityScore =
		failures.length === 0 ? 100 : Math.max(0, 100 - failures.length * 25);
	const overall = Math.round(
		loadScore * 0.35 +
			animationScore * 0.25 +
			responsivenessScore * 0.15 +
			visualQualityScore * 0.15 +
			featureIntegrityScore * 0.1
	);

	return {
		url: opts.url,
		timestamp: new Date().toISOString(),
		runs,
		gpuRenderer: rep.gpuRenderer,
		hardwareGpu: rep.hardwareGpu,
		stats,
		transferSummary: {
			totalKB: summarize(rawRuns.map((r) => r.totalTransferKB)).median,
			jsKB: summarize(rawRuns.map((r) => r.jsTransferKB)).median,
			cssKB: summarize(rawRuns.map((r) => r.cssTransferKB)).median,
			fontKB: summarize(rawRuns.map((r) => r.fontTransferKB)).median,
			apiKB: summarize(rawRuns.map((r) => r.apiTransferKB)).median,
			tileKB: summarize(rawRuns.map((r) => r.tileTransferKB)).median,
			tileCount: Math.round(summarize(rawRuns.map((r) => r.tileCount)).median),
			demTileCount: Math.round(summarize(rawRuns.map((r) => r.demTileCount)).median),
			vectorTileCount: Math.round(summarize(rawRuns.map((r) => r.vectorTileCount)).median)
		},
		visual: rep.visual,
		visualDiffVsBaseline: rep.visualDiffVsBaseline,
		interactions: ix,
		scores: {
			load: loadScore,
			animation: animationScore,
			responsiveness: responsivenessScore,
			visualQuality: visualQualityScore,
			featureIntegrity: featureIntegrityScore,
			overall
		},
		passed: failures.length === 0,
		failures,
		slowestRequests: rep.slowestRequests,
		rawRuns
	};
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const getArg = (flag: string, def?: string) => {
		const idx = args.indexOf(flag);
		return idx >= 0 && args[idx + 1] ? args[idx + 1] : def;
	};
	const url = getArg('--url', 'https://earthquake.masba.tech')!;
	const runs = Number(getArg('--runs', '3'));
	const outDir = getArg('--out');
	const baselinePath = getArg('--baseline');
	const saveBaseline = args.includes('--save-baseline');
	const cpuOnly = args.includes('--cpu');

	const report = await runShowcaseEval({
		url,
		runs,
		outDir,
		baselinePath,
		saveBaseline,
		gpu: !cpuOnly
	});

	if (outDir) {
		writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
	}

	console.log('\n=== PHILIPPINE EARTHQUAKE ATLAS — SHOWCASE EVALUATION ===');
	console.log(
		`Target: ${report.url} | Runs: ${report.runs} | GPU: ${report.gpuRenderer} (hw=${report.hardwareGpu})`
	);
	console.log('\n--- Load Timings (ms, median ± MAD / p95) ---');
	for (const [k, s] of Object.entries(report.stats)) {
		console.log(
			`  ${k.padEnd(18)} ${String(s.median).padStart(7)} ms  (±${s.mad}, p95=${s.p95}, min=${s.min}, max=${s.max})`
		);
	}
	console.log('\n--- Transfer Summary (median) ---');
	const t = report.transferSummary;
	console.log(
		`  Total=${t.totalKB}KB | JS=${t.jsKB}KB | CSS=${t.cssKB}KB | Fonts=${t.fontKB}KB | API=${t.apiKB}KB | Tiles=${t.tileKB}KB (${t.tileCount} tiles: ${t.demTileCount} DEM, ${t.vectorTileCount} vector)`
	);
	console.log('\n--- Visual Quality ---');
	console.log(
		`  Richness=${report.visual.richnessScore}/100 | relief=${(report.visual.reliefRatio * 100).toFixed(1)}% | quakes=${(report.visual.quakeColorRatio * 100).toFixed(3)}% | lumaStd=${report.visual.lumaStd}`
	);
	if (report.visualDiffVsBaseline) {
		console.log(
			`  Diff vs Baseline: SSIM=${report.visualDiffVsBaseline.ssim} | MAE=${report.visualDiffVsBaseline.mae}`
		);
	}
	if (report.interactions) {
		const ix = report.interactions;
		console.log('\n--- Animations & Interactions ---');
		console.log(
			`  Orbit:     ${ix.orbitFps} fps (p50=${ix.orbitP50FrameMs}ms, p95=${ix.orbitP95FrameMs}ms, jank=${ix.orbitJankFrames}, rotated=${ix.orbitRotated})`
		);
		console.log(
			`  Playback:  ${ix.playbackFps} fps (p95=${ix.playbackP95FrameMs}ms, jank=${ix.playbackJankFrames}, advanced=${ix.playbackAdvanced})`
		);
		console.log(
			`  Section:   open=${ix.crossSectionOpenMs}ms (canvasPixels=${ix.crossSectionHasPixels}) | Filter=${ix.filterWorked}`
		);
		console.log(
			`  All Hist:  ${ix.allHistoryLoadMs}ms (${ix.allHistoryCount.toLocaleString()} quakes)`
		);
	}
	console.log('\n--- Slowest / Latest Requests (Run 1) ---');
	for (const r of report.slowestRequests) {
		console.log(
			`  end=${String(r.endMs).padStart(5)}ms dur=${String(r.durationMs).padStart(5)}ms ${String(r.kb).padStart(6)}KB [${r.category}] ${r.url}`
		);
	}
	console.log('\n--- Composite Scores (0-100) ---');
	console.log(
		`  Load=${report.scores.load} | Anim=${report.scores.animation} | Resp=${report.scores.responsiveness} | Visual=${report.scores.visualQuality} | Features=${report.scores.featureIntegrity}  ==> OVERALL: ${report.scores.overall}/100`
	);
	if (report.failures.length > 0) {
		console.log('\nFAILURES:');
		for (const f of report.failures) console.log(`  - ${f}`);
		process.exitCode = 1;
	}
}
