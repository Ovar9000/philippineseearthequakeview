import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface CdpBrowser {
	send: <T = Record<string, unknown>>(
		method: string,
		params?: Record<string, unknown>
	) => Promise<T>;
	on: (event: string, handler: (params: Record<string, unknown>) => void) => () => void;
	evaluate: <T = unknown>(expression: string, awaitPromise?: boolean) => Promise<T>;
	screenshot: () => Promise<Uint8Array>;
	close: () => Promise<void>;
}

const BROWSER_CANDIDATES = [
	process.env.CHROME_PATH,
	'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
	'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
	'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
	'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
].filter((p): p is string => Boolean(p));

export function findBrowserBinary(): string {
	for (const p of BROWSER_CANDIDATES) {
		if (existsSync(p)) return p;
	}
	throw new Error('No Chromium/Edge binary found. Set CHROME_PATH.');
}

async function getFreePort(): Promise<number> {
	const server = Bun.serve({ port: 0, fetch: () => new Response('') });
	const port = server.port;
	server.stop(true);
	return port!;
}

/**
 * Launch a clean, isolated, GPU-accelerated headless Chromium/Edge instance and connect via native CDP WebSocket.
 */
export async function launchGpuBrowser(
	opts: {
		width?: number;
		height?: number;
		gpu?: boolean;
		timeoutMs?: number;
	} = {}
): Promise<CdpBrowser> {
	const width = opts.width ?? 1440;
	const height = opts.height ?? 900;
	const gpu = opts.gpu ?? true;
	const timeoutMs = opts.timeoutMs ?? 15_000;

	const binary = findBrowserBinary();
	const port = await getFreePort();
	const userDataDir = mkdtempSync(join(tmpdir(), 'quake-eval-'));

	const args = [
		'--headless=new',
		`--remote-debugging-port=${port}`,
		`--user-data-dir=${userDataDir}`,
		`--window-size=${width},${height}`,
		'--no-first-run',
		'--no-default-browser-check',
		'--disable-background-networking',
		'--disable-extensions',
		'--disable-sync',
		'--metrics-recording-only',
		'--mute-audio',
		...(gpu
			? [
					'--enable-gpu',
					'--ignore-gpu-blocklist',
					'--use-gl=angle',
					'--use-angle=d3d11',
					'--enable-webgl',
					'--enable-unsafe-swiftshader'
				]
			: ['--disable-gpu']),
		'about:blank'
	];

	const proc = Bun.spawn([binary, ...args], {
		stdout: 'ignore',
		stderr: 'ignore'
	});

	// Wait for DevTools HTTP endpoint to expose the page WebSocket URL.
	const deadline = Date.now() + timeoutMs;
	let wsUrl = '';
	while (Date.now() < deadline) {
		try {
			const res = await fetch(`http://127.0.0.1:${port}/json/list`);
			if (res.ok) {
				const targets = (await res.json()) as Array<{
					type: string;
					webSocketDebuggerUrl?: string;
				}>;
				const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
				if (page?.webSocketDebuggerUrl) {
					wsUrl = page.webSocketDebuggerUrl;
					break;
				}
			}
		} catch {
			// not ready yet
		}
		await Bun.sleep(60);
	}
	if (!wsUrl) {
		proc.kill();
		rmSync(userDataDir, { recursive: true, force: true });
		throw new Error(`Browser failed to expose CDP within ${timeoutMs}ms`);
	}

	const ws = new WebSocket(wsUrl);
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('CDP WebSocket connect timeout')), 8000);
		ws.addEventListener('open', () => {
			clearTimeout(timer);
			resolve();
		});
		ws.addEventListener('error', (e) => {
			clearTimeout(timer);
			reject(new Error(`CDP WebSocket error: ${String(e)}`));
		});
	});

	let nextId = 1;
	const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
	const listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();

	ws.addEventListener('message', (ev) => {
		const msg = JSON.parse(String(ev.data)) as {
			id?: number;
			result?: unknown;
			error?: { message: string };
			method?: string;
			params?: Record<string, unknown>;
		};
		if (msg.id !== undefined) {
			const p = pending.get(msg.id);
			if (p) {
				pending.delete(msg.id);
				if (msg.error) p.reject(new Error(`CDP error: ${msg.error.message}`));
				else p.resolve(msg.result ?? {});
			}
		} else if (msg.method) {
			const set = listeners.get(msg.method);
			if (set) for (const fn of set) fn(msg.params ?? {});
		}
	});

	ws.addEventListener('close', () => {
		for (const [id, p] of pending) {
			pending.delete(id);
			p.reject(new Error('CDP WebSocket closed'));
		}
	});

	const send = <T = Record<string, unknown>>(
		method: string,
		params: Record<string, unknown> = {},
		cmdTimeoutMs = 20_000
	): Promise<T> => {
		const id = nextId++;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				pending.delete(id);
				reject(new Error(`CDP timeout on ${method}`));
			}, cmdTimeoutMs);
			pending.set(id, {
				resolve: (v) => {
					clearTimeout(timer);
					resolve(v as T);
				},
				reject: (e) => {
					clearTimeout(timer);
					reject(e);
				}
			});
			ws.send(JSON.stringify({ id, method, params }));
		});
	};

	const on = (event: string, handler: (params: Record<string, unknown>) => void) => {
		let set = listeners.get(event);
		if (!set) {
			set = new Set();
			listeners.set(event, set);
		}
		set.add(handler);
		return () => set!.delete(handler);
	};

	const evaluate = async <T = unknown>(expression: string, awaitPromise = true): Promise<T> => {
		const res = await send<{
			result?: { value?: T; description?: string };
			exceptionDetails?: { text?: string; exception?: { description?: string } };
		}>('Runtime.evaluate', {
			expression,
			awaitPromise,
			returnByValue: true
		});
		if (res.exceptionDetails) {
			throw new Error(
				res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'Eval exception'
			);
		}
		return res.result?.value as T;
	};

	const screenshot = async (): Promise<Uint8Array> => {
		const res = await send<{ data: string }>('Page.captureScreenshot', {
			format: 'png',
			fromSurface: true
		});
		return Buffer.from(res.data, 'base64');
	};

	const close = async () => {
		try {
			await send('Browser.close', {}, 600).catch(() => {});
		} finally {
			try {
				ws.close();
			} catch {}
			try {
				proc.kill();
			} catch {}
			await Bun.sleep(100);
			try {
				rmSync(userDataDir, { recursive: true, force: true });
			} catch {}
		}
	};

	await send('Page.enable');
	await send('Runtime.enable');
	await send('Network.enable');
	await send('Emulation.setDeviceMetricsOverride', {
		width,
		height,
		deviceScaleFactor: 1,
		mobile: false
	});
	// Ensure completely cold cache on each launch
	await send('Network.setCacheDisabled', { cacheDisabled: false });
	await send('Network.clearBrowserCache');

	return { send, on, evaluate, screenshot, close };
}
