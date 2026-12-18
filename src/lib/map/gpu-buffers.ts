import { magClass, magRadius } from '#lib/quakes/region.js';
import type { Quake } from '#lib/quakes/types.js';

const DEG2RAD = Math.PI / 180;
const EARTH_CIRCUMFERENCE_M = 40_075_016.68557849;

/**
 * Convert (lon, lat, depthKm) to MapLibre MercatorCoordinate space [x, y, z]:
 * x, y in [0, 1]; z in Mercator units (negative underground).
 * Exact scalar equivalent of MercatorCoordinate.fromLngLat([lon, lat], -depthKm * 1000 * exag).
 */
export function lngLatDepthToMercator(
	lon: number,
	lat: number,
	depthKm: number,
	tilted: boolean,
	exaggeration: number
): [number, number, number] {
	const x = (lon + 180) / 360;
	const rad = lat * DEG2RAD;
	const sinLat = Math.sin(rad);
	const y = 0.5 - (0.25 / Math.PI) * Math.log((1 + sinLat) / (1 - sinLat));
	if (!tilted || depthKm === 0) return [x, y, 0];
	const z = (-depthKm * 1000 * exaggeration) / (EARTH_CIRCUMFERENCE_M * Math.cos(rad));
	return [x, y, z];
}

export interface QuakeGeometryBuffers {
	length: number;
	/** Packed [mercX, mercY, mercZ] per quake for direct WebGL upload. */
	positions: Float32Array;
	/** Packed [mercX, mercY, 0] per quake for drop-line surface anchor. */
	surfacePositions: Float32Array;
	/** Packed base radius per quake (CSS px). */
	radii: Float32Array;
}

export interface QuakeColorBuffers {
	fillColors: Uint8Array;
	lineColors: Uint8Array;
	dropColors: Uint8Array;
}

const SURFACE_R = 14;
const SURFACE_G = 15;
const SURFACE_B = 18;
const GRID_R = 190;
const GRID_G = 187;
const GRID_B = 178;

/**
 * Pack sorted quakes into contiguous Mercator TypedArrays for direct WebGL2 bufferData upload.
 * Zero per-quake object allocations; renders up to 50,000+ quakes in a single instanced draw call.
 */
export function packQuakeGeometry(
	quakes: readonly Quake[],
	tilted: boolean,
	exaggeration: number
): QuakeGeometryBuffers {
	const n = quakes.length;
	const positions = new Float32Array(n * 3);
	const surfacePositions = new Float32Array(n * 3);
	const radii = new Float32Array(n);
	const zScale = tilted ? -1000 * exaggeration : 0;

	for (let i = 0; i < n; i++) {
		const q = quakes[i];
		const o = i * 3;
		const mx = (q.lon + 180) / 360;
		const rad = q.lat * DEG2RAD;
		const sinLat = Math.sin(rad);
		const my = 0.5 - (0.25 / Math.PI) * Math.log((1 + sinLat) / (1 - sinLat));
		const mz = zScale === 0 ? 0 : (q.depth * zScale) / (EARTH_CIRCUMFERENCE_M * Math.cos(rad));

		positions[o] = mx;
		positions[o + 1] = my;
		positions[o + 2] = mz;

		surfacePositions[o] = mx;
		surfacePositions[o + 1] = my;
		surfacePositions[o + 2] = 0;

		radii[i] = magRadius(q.mag);
	}
	return { length: n, positions, surfacePositions, radii };
}

/**
 * Pack per-quake RGBA color buffers separately from geometry so cross-section dimming
 * or density transitions only update compact Uint8Arrays without re-uploading 3D positions.
 */
export function packQuakeColors(
	quakes: readonly Quake[],
	inside: Set<string> | null,
	dense: boolean
): QuakeColorBuffers {
	const n = quakes.length;
	const fillColors = new Uint8Array(n * 4);
	const lineColors = new Uint8Array(n * 4);
	const dropColors = new Uint8Array(n * 4);
	const baseFillAlpha = dense ? 150 : 235;
	const baseDropAlpha = dense ? 14 : 30;

	for (let i = 0; i < n; i++) {
		const q = quakes[i];
		const o = i * 4;
		const [r, g, b] = magClass(q.mag).rgb;
		const dim = inside !== null && !inside.has(q.id);

		fillColors[o] = r;
		fillColors[o + 1] = g;
		fillColors[o + 2] = b;
		fillColors[o + 3] = dim ? 40 : baseFillAlpha;

		lineColors[o] = SURFACE_R;
		lineColors[o + 1] = SURFACE_G;
		lineColors[o + 2] = SURFACE_B;
		lineColors[o + 3] = dim ? 60 : 230;

		dropColors[o] = GRID_R;
		dropColors[o + 1] = GRID_G;
		dropColors[o + 2] = GRID_B;
		dropColors[o + 3] = dim ? 8 : baseDropAlpha;
	}
	return { fillColors, lineColors, dropColors };
}

/** Pack minutes-since-origin float32 filter values for the GPU time-range shader. */
export function packFilterMinutes(quakes: readonly Quake[], originMs: number): Float32Array {
	const n = quakes.length;
	const values = new Float32Array(n);
	const inv = 1 / 60_000;
	for (let i = 0; i < n; i++) {
		values[i] = (quakes[i].time - originMs) * inv;
	}
	return values;
}

/**
 * Project a Mercator 3D point through MapLibre's column-major 4x4 MVP matrix into CSS viewport pixels.
 * Returns null if behind the camera (w <= 0).
 */
export function projectMercatorToScreen(
	m: ArrayLike<number>,
	x: number,
	y: number,
	z: number,
	width: number,
	height: number
): [number, number] | null {
	const w = m[3] * x + m[7] * y + m[11] * z + m[15];
	if (w <= 1e-6) return null;
	const cx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
	const cy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
	return [(cx * 0.5 + 0.5) * width, (0.5 - cy * 0.5) * height];
}

/**
 * Screen-space picking directly against the packed Mercator Float32Array using the cached MVP matrix.
 * Iterates top-to-bottom (largest magnitude first) with zero GPU readPixels stalls.
 */
export function pickQuakeAtPoint(
	px: number,
	py: number,
	geom: QuakeGeometryBuffers,
	filterVals: Float32Array,
	filterRange: [number, number],
	matrix: ArrayLike<number>,
	width: number,
	height: number,
	radiusScale: number,
	pickPadPx = 6
): number {
	const { length: n, positions, radii } = geom;
	if (n === 0) return -1;
	const m0 = matrix[0],
		m1 = matrix[1],
		m3 = matrix[3],
		m4 = matrix[4],
		m5 = matrix[5],
		m7 = matrix[7],
		m8 = matrix[8],
		m9 = matrix[9],
		m11 = matrix[11],
		m12 = matrix[12],
		m13 = matrix[13],
		m15 = matrix[15];
	const halfW = width * 0.5;
	const halfH = height * 0.5;
	const fMin = filterRange[0];
	const fMax = filterRange[1];

	let bestIdx = -1;
	let bestDistSq = Infinity;

	// Scan from largest (topmost) down; prefer hits within exact radius first, otherwise closest within pickPadPx.
	for (let i = n - 1; i >= 0; i--) {
		const fv = filterVals[i];
		if (fv < fMin || fv > fMax) continue;
		const o = i * 3;
		const x = positions[o];
		const y = positions[o + 1];
		const z = positions[o + 2];
		const w = m3 * x + m7 * y + m11 * z + m15;
		if (w <= 1e-6) continue;
		const invW = 1 / w;
		const sx = ((m0 * x + m4 * y + m8 * z + m12) * invW + 1) * halfW;
		const dx = sx - px;
		if (dx > 32 || dx < -32) continue;
		const sy = (1 - (m1 * x + m5 * y + m9 * z + m13) * invW) * halfH;
		const dy = sy - py;
		if (dy > 32 || dy < -32) continue;
		const hitR = radii[i] * radiusScale + pickPadPx;
		const d2 = dx * dx + dy * dy;
		if (d2 <= hitR * hitR && d2 < bestDistSq) {
			bestDistSq = d2;
			bestIdx = i;
		}
	}
	return bestIdx;
}
