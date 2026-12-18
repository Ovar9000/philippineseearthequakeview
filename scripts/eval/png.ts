import { inflateSync } from 'node:zlib';

export interface DecodedPng {
	width: number;
	height: number;
	/** RGBA bytes, length = width * height * 4 */
	data: Uint8Array;
}

function paeth(a: number, b: number, c: number): number {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	if (pb <= pc) return b;
	return c;
}

/** Minimal zero-dependency PNG decoder supporting 8-bit RGB/RGBA non-interlaced PNGs (Chromium screenshots). */
export function decodePng(buf: Uint8Array): DecodedPng {
	const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	let offset = 8; // skip 8-byte PNG signature
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	const idatParts: Uint8Array[] = [];

	while (offset < buf.length) {
		const len = view.getUint32(offset);
		const type = String.fromCharCode(
			buf[offset + 4],
			buf[offset + 5],
			buf[offset + 6],
			buf[offset + 7]
		);
		const dataStart = offset + 8;
		if (type === 'IHDR') {
			width = view.getUint32(dataStart);
			height = view.getUint32(dataStart + 4);
			bitDepth = buf[dataStart + 8];
			colorType = buf[dataStart + 9];
		} else if (type === 'IDAT') {
			idatParts.push(buf.subarray(dataStart, dataStart + len));
		} else if (type === 'IEND') {
			break;
		}
		offset += 12 + len;
	}

	if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
		throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
	}

	const totalIdat = idatParts.reduce((s, p) => s + p.length, 0);
	const compressed = new Uint8Array(totalIdat);
	let pos = 0;
	for (const p of idatParts) {
		compressed.set(p, pos);
		pos += p.length;
	}

	const raw = inflateSync(compressed);
	const bpp = colorType === 6 ? 4 : 3;
	const stride = width * bpp;
	const prev = new Uint8Array(stride);
	const curr = new Uint8Array(stride);
	const rgba = new Uint8Array(width * height * 4);

	let inPos = 0;
	for (let y = 0; y < height; y++) {
		const filter = raw[inPos++];
		for (let x = 0; x < stride; x++) {
			const val = raw[inPos++];
			const a = x >= bpp ? curr[x - bpp] : 0;
			const b = prev[x];
			const c = x >= bpp ? prev[x - bpp] : 0;
			let recon = val;
			if (filter === 1) recon = (val + a) & 0xff;
			else if (filter === 2) recon = (val + b) & 0xff;
			else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
			else if (filter === 4) recon = (val + paeth(a, b, c)) & 0xff;
			curr[x] = recon;
		}
		const rowOut = y * width * 4;
		if (bpp === 4) {
			rgba.set(curr, rowOut);
		} else {
			for (let i = 0, j = 0; i < stride; i += 3, j += 4) {
				rgba[rowOut + j] = curr[i];
				rgba[rowOut + j + 1] = curr[i + 1];
				rgba[rowOut + j + 2] = curr[i + 2];
				rgba[rowOut + j + 3] = 255;
			}
		}
		prev.set(curr);
	}

	return { width, height, data: rgba };
}

export interface VisualMetrics {
	/** Fraction of map-area pixels that differ from flat #0e0f12 abyss background. */
	nonAbyssRatio: number;
	/** Fraction of map-area pixels matching earthquake magnitude hues (warm yellow/salmon/pink/violet). */
	quakeColorRatio: number;
	/** Fraction of map-area pixels showing bathymetry/land relief (distinct from pure flat abyss). */
	reliefRatio: number;
	/** Mean luminance (0-255) in map viewport. */
	meanLuma: number;
	/** Standard deviation of luminance (contrast/detail signal). */
	lumaStd: number;
	/** Qualitative visual richness score (0-100). */
	richnessScore: number;
}

/**
 * Inspect the central map viewport (skipping left control rail and bottom dock) to objectively
 * verify bathymetry relief, coastlines/faults, and magnitude-colored earthquake points rendered.
 */
export function analyzeMapScreenshot(png: DecodedPng): VisualMetrics {
	const { width, height, data } = png;
	// Map center box: x in [28%..92%], y in [8%..78%] avoids left rail and bottom timeline dock.
	const x0 = Math.floor(width * 0.28);
	const x1 = Math.floor(width * 0.92);
	const y0 = Math.floor(height * 0.08);
	const y1 = Math.floor(height * 0.78);

	let count = 0;
	let nonAbyss = 0;
	let quakeColor = 0;
	let relief = 0;
	let lumaSum = 0;
	let lumaSqSum = 0;

	// Stride 2px for speed (~200k samples in <5ms)
	for (let y = y0; y < y1; y += 2) {
		for (let x = x0; x < x1; x += 2) {
			const i = (y * width + x) * 4;
			const r = data[i];
			const g = data[i + 1];
			const b = data[i + 2];
			count++;

			const luma = 0.299 * r + 0.587 * g + 0.114 * b;
			lumaSum += luma;
			lumaSqSum += luma * luma;

			const diffAbyss = Math.abs(r - 14) + Math.abs(g - 15) + Math.abs(b - 18);
			if (diffAbyss > 6) nonAbyss++;
			if (diffAbyss > 12 && luma < 110) relief++;

			// Magnitude ramp: #feeba6 (yellow), #ffa8a0 (salmon), #fc69ab (pink), #ce50c7 (magenta), #8557c8 (violet)
			// All have noticeable chroma (max - min >= 28) and high R or B relative to neutral graphite basemap.
			const maxC = Math.max(r, g, b);
			const minC = Math.min(r, g, b);
			if (maxC - minC >= 28 && (r > 120 || b > 140)) {
				quakeColor++;
			}
		}
	}

	const meanLuma = lumaSum / Math.max(1, count);
	const lumaStd = Math.sqrt(Math.max(0, lumaSqSum / Math.max(1, count) - meanLuma * meanLuma));
	const nonAbyssRatio = nonAbyss / Math.max(1, count);
	const quakeColorRatio = quakeColor / Math.max(1, count);
	const reliefRatio = relief / Math.max(1, count);

	// Score components: relief present (>=25% coverage), quake colors present (>=0.15%), contrast present (std >= 8)
	const reliefScore = Math.min(1, reliefRatio / 0.25) * 45;
	const quakeScore = Math.min(1, quakeColorRatio / 0.002) * 35;
	const detailScore = Math.min(1, lumaStd / 10) * 20;
	const richnessScore = Math.round(reliefScore + quakeScore + detailScore);

	return {
		nonAbyssRatio: Number(nonAbyssRatio.toFixed(4)),
		quakeColorRatio: Number(quakeColorRatio.toFixed(5)),
		reliefRatio: Number(reliefRatio.toFixed(4)),
		meanLuma: Number(meanLuma.toFixed(2)),
		lumaStd: Number(lumaStd.toFixed(2)),
		richnessScore
	};
}

export interface VisualDiff {
	/** Mean absolute channel difference (0 = identical, 255 = opposite). */
	mae: number;
	/** Block-wise luminance SSIM (1.0 = identical, 0.0 = uncorrelated). */
	ssim: number;
}

/** Compare two same-size screenshots using block-wise SSIM + MAE over the map area. */
export function compareScreenshots(a: DecodedPng, b: DecodedPng): VisualDiff {
	if (a.width !== b.width || a.height !== b.height) {
		return { mae: 255, ssim: 0 };
	}
	const { width, height } = a;
	const x0 = Math.floor(width * 0.28);
	const x1 = Math.floor(width * 0.92);
	const y0 = Math.floor(height * 0.08);
	const y1 = Math.floor(height * 0.78);

	let absDiff = 0;
	let pxCount = 0;
	const block = 16;
	let ssimSum = 0;
	let blockCount = 0;
	const C1 = 6.5025; // (0.01 * 255)^2
	const C2 = 58.5225; // (0.03 * 255)^2

	for (let by = y0; by + block <= y1; by += block) {
		for (let bx = x0; bx + block <= x1; bx += block) {
			let sumA = 0;
			let sumB = 0;
			let sqA = 0;
			let sqB = 0;
			let cross = 0;
			const n = (block / 2) * (block / 2);

			for (let y = by; y < by + block; y += 2) {
				for (let x = bx; x < bx + block; x += 2) {
					const i = (y * width + x) * 4;
					const ar = a.data[i],
						ag = a.data[i + 1],
						ab = a.data[i + 2];
					const br = b.data[i],
						bg = b.data[i + 1],
						bb = b.data[i + 2];
					absDiff += (Math.abs(ar - br) + Math.abs(ag - bg) + Math.abs(ab - bb)) / 3;
					pxCount++;

					const la = 0.299 * ar + 0.587 * ag + 0.114 * ab;
					const lb = 0.299 * br + 0.587 * bg + 0.114 * bb;
					sumA += la;
					sumB += lb;
					sqA += la * la;
					sqB += lb * lb;
					cross += la * lb;
				}
			}
			const muA = sumA / n;
			const muB = sumB / n;
			const varA = Math.max(0, sqA / n - muA * muA);
			const varB = Math.max(0, sqB / n - muB * muB);
			const cov = cross / n - muA * muB;
			const ssim =
				((2 * muA * muB + C1) * (2 * cov + C2)) /
				((muA * muA + muB * muB + C1) * (varA + varB + C2));
			ssimSum += ssim;
			blockCount++;
		}
	}

	return {
		mae: Number((absDiff / Math.max(1, pxCount)).toFixed(2)),
		ssim: Number((ssimSum / Math.max(1, blockCount)).toFixed(4))
	};
}
