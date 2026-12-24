/**
 * Draws one earthquake's waves leaving its source: two bubbles growing underground, and
 * the rings they make where they break the surface. The bubbles are one unit sphere,
 * scaled by uniforms, so a wave costs two draw calls and no uploads.
 */
import { P_KM_S, S_KM_S, surfaceRadiusKm, WAVE_SPEEDUP, waveReachKm } from '#lib/quakes/waves.js';
import { offsetKm } from './geo.js';
import { COMPRESS_Z, compileProgram, uniforms } from './gl-util.js';
import { lngLatDepthToMercator } from './gpu-buffers.js';
import type { LinePassData } from './quake-gl.js';

const VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_unit;
uniform mat4 u_matrix;
uniform vec3 u_center;
uniform vec3 u_scale;
out vec3 v_unit;
out float v_z;
${COMPRESS_Z}
void main() {
	vec3 pos = u_center + a_unit * u_scale;
	vec4 clip = u_matrix * vec4(pos, 1.0);
	if (clip.w <= 0.0001) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
	gl_Position = compressZ(clip);
	v_unit = a_unit;
	v_z = pos.z;
}
`;

const FS = `#version 300 es
precision highp float;
uniform vec3 u_color;
uniform vec3 u_view;
uniform float u_alpha;
in vec3 v_unit;
in float v_z;
out vec4 fragColor;
void main() {
	// Waves stay in the ground.
	if (v_z > 0.0) discard;
	float rim = pow(1.0 - abs(dot(normalize(v_unit), u_view)), 3.0);
	float a = u_alpha * (0.02 + 0.55 * rim);
	fragColor = vec4(u_color * a, a);
}
`;

const EARTH_CIRCUMFERENCE_KM = 40_075.01668557849;
const DEG = Math.PI / 180;
const RING_SEGMENTS = 128;

export interface WaveSource {
	lon: number;
	lat: number;
	depth: number;
	mag: number;
	/** Colour of the S wave, 0–255: the quake's own. */
	rgb: [number, number, number];
}

const P_RGB: [number, number, number] = [228, 225, 216];

export class WavePass {
	private program: WebGLProgram;
	private loc;
	private vao: WebGLVertexArrayObject;
	private buffers: WebGLBuffer[];
	private count: number;
	private source: WaveSource | null = null;
	private startedAt = 0;

	constructor(private gl: WebGL2RenderingContext) {
		this.program = compileProgram(gl, VS, FS);
		this.loc = uniforms(gl, this.program, [
			'u_matrix',
			'u_center',
			'u_scale',
			'u_color',
			'u_view',
			'u_alpha'
		] as const);
		const { vertices, indices } = unitSphere(28, 56);
		this.count = indices.length;
		this.vao = gl.createVertexArray()!;
		this.buffers = [gl.createBuffer()!, gl.createBuffer()!];
		gl.bindVertexArray(this.vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[0]);
		gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers[1]);
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
		gl.bindVertexArray(null);
		gl.bindBuffer(gl.ARRAY_BUFFER, null);
	}

	start(source: WaveSource) {
		this.source = source;
		this.startedAt = performance.now();
	}

	stop() {
		this.source = null;
	}

	/** Seconds of travel shown so far, or null when nothing is playing. */
	get elapsed(): number | null {
		if (!this.source) return null;
		return ((performance.now() - this.startedAt) / 1000) * WAVE_SPEEDUP;
	}

	/** Draws the bubbles; returns the surface rings for the caller's line pass. */
	draw(
		matrix: Float32Array,
		view: [number, number, number],
		tilted: boolean,
		exaggeration: number
	): LinePassData[] {
		const src = this.source;
		const seconds = this.elapsed;
		if (!src || seconds === null) return [];
		const reach = waveReachKm(src.mag);
		if (seconds * S_KM_S > reach) {
			this.stop();
			return [];
		}

		const { gl } = this;
		const unit = 1 / (EARTH_CIRCUMFERENCE_KM * Math.cos(src.lat * DEG));
		const center = lngLatDepthToMercator(src.lon, src.lat, src.depth, tilted, exaggeration);
		const rings: LinePassData[] = [];

		gl.useProgram(this.program);
		gl.bindVertexArray(this.vao);
		gl.uniformMatrix4fv(this.loc.u_matrix, false, matrix);
		gl.uniform3fv(this.loc.u_center, center);
		// In the sphere's own (unscaled) space the vertical stretch moves the outline too.
		const vz = view[2] * exaggeration;
		const len = Math.hypot(view[0], view[1], vz) || 1;
		gl.uniform3f(this.loc.u_view, view[0] / len, view[1] / len, vz / len);

		for (const [speed, rgb, strength] of [
			[P_KM_S, P_RGB, 0.55],
			[S_KM_S, src.rgb, 1]
		] as const) {
			const km = seconds * speed;
			const fade = 1 - Math.min(1, km / reach);
			if (fade <= 0) continue;
			if (tilted) {
				// Underground the bubble fades sooner: past ~400 km it would fill the view.
				const shell = strength * Math.max(0, 1 - km / Math.min(reach, 420 + src.depth));
				if (shell > 0.01) {
					gl.uniform3f(this.loc.u_scale, km * unit, km * unit, km * unit * exaggeration);
					gl.uniform3f(this.loc.u_color, rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
					gl.uniform1f(this.loc.u_alpha, shell);
					gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0);
				}
			}
			const radius = surfaceRadiusKm(km, src.depth);
			if (radius !== null) {
				const width = strength === 1 ? 2.5 : 1.25;
				rings.push(ringLines(src, radius, rgb, Math.round(255 * strength * fade), width));
			}
		}
		gl.bindVertexArray(null);
		return rings;
	}

	dispose() {
		this.gl.deleteProgram(this.program);
		this.gl.deleteVertexArray(this.vao);
		for (const b of this.buffers) this.gl.deleteBuffer(b);
	}
}

/** A circle of `km` around a point, as line segments on the surface. */
function ringLines(
	at: { lon: number; lat: number },
	km: number,
	rgb: readonly [number, number, number],
	alpha: number,
	widthPx: number
): LinePassData {
	const src = new Float32Array(RING_SEGMENTS * 3);
	const dst = new Float32Array(RING_SEGMENTS * 3);
	const colors = new Uint8Array(RING_SEGMENTS * 4);
	const point = (i: number) => {
		const [lon, lat] = offsetKm(at, km, (i / RING_SEGMENTS) * 360);
		return lngLatDepthToMercator(lon, lat, 0, false, 1);
	};
	let prev = point(0);
	for (let i = 0; i < RING_SEGMENTS; i++) {
		const next = point(i + 1);
		src.set(prev, i * 3);
		dst.set(next, i * 3);
		colors.set([...rgb, alpha], i * 4);
		prev = next;
	}
	return { count: RING_SEGMENTS, src, dst, colors, widthPx, opacity: 1, filterEnabled: false };
}

function unitSphere(rows: number, cols: number) {
	const vertices: number[] = [];
	const indices: number[] = [];
	for (let r = 0; r <= rows; r++) {
		const phi = (r / rows) * Math.PI;
		for (let c = 0; c <= cols; c++) {
			const theta = (c / cols) * 2 * Math.PI;
			vertices.push(
				Math.sin(phi) * Math.cos(theta),
				Math.sin(phi) * Math.sin(theta),
				Math.cos(phi)
			);
		}
	}
	for (let r = 0; r < rows; r++)
		for (let c = 0; c < cols; c++) {
			const a = r * (cols + 1) + c;
			const b = a + cols + 1;
			indices.push(a, b, a + 1, b, b + 1, a + 1);
		}
	return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
}
