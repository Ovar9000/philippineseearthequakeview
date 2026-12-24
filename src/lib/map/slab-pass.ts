/**
 * Draws the sinking plates as sheets of tinted glass: faint face-on, brighter where you look
 * along the sheet, with a contour every 50 km. The contours come from the fragment shader,
 * so they stay one pixel wide at every zoom.
 */
import type { Slab } from '#lib/geology/slabs.js';
import { lngLatDepthToMercator } from './gpu-buffers.js';
import { COMPRESS_Z, compileProgram, uniforms } from './gl-util.js';

const VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in float a_depth;
uniform mat4 u_matrix;
uniform vec3 u_view;
out float v_depth;
out float v_facing;
${COMPRESS_Z}
void main() {
	vec4 clip = u_matrix * vec4(a_pos, 1.0);
	if (clip.w <= 0.0001) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
	gl_Position = compressZ(clip);
	v_depth = a_depth;
	v_facing = abs(dot(a_normal, u_view));
}
`;

const FS = `#version 300 es
precision highp float;
uniform float u_alpha;
uniform float u_reveal;
in float v_depth;
in float v_facing;
out vec4 fragColor;
void main() {
	// While the page opens, the sheets grow downward from the trenches.
	float shown = 1.0 - smoothstep(u_reveal - 40.0, u_reveal, v_depth);
	if (shown <= 0.001) discard;

	vec3 shallow = vec3(0.66, 0.74, 0.82);
	vec3 deep = vec3(0.29, 0.38, 0.55);
	vec3 col = mix(shallow, deep, smoothstep(0.0, 420.0, v_depth));
	float rim = pow(1.0 - clamp(v_facing, 0.0, 1.0), 2.0);
	float a = mix(0.085, 0.27, rim);

	float bands = v_depth / 50.0;
	float line = 1.0 - smoothstep(0.5, 1.5, abs(fract(bands - 0.5) - 0.5) / fwidth(bands));
	a += line * 0.17;

	float front = smoothstep(u_reveal - 60.0, u_reveal - 25.0, v_depth) * step(v_depth, 700.0);
	a += front * 0.35 * step(u_reveal, 699.0);

	a *= u_alpha * shown;
	fragColor = vec4(col * a, a);
}
`;

const REVEAL_MS = 2200;
const DEEPEST = 700;

export class SlabPass {
	private program: WebGLProgram;
	private loc;
	private vao: WebGLVertexArrayObject;
	private buffers: WebGLBuffer[];
	private count = 0;
	private revealFrom = 0;

	constructor(private gl: WebGL2RenderingContext) {
		this.program = compileProgram(gl, VS, FS);
		this.loc = uniforms(gl, this.program, ['u_matrix', 'u_view', 'u_alpha', 'u_reveal'] as const);
		this.vao = gl.createVertexArray()!;
		this.buffers = [gl.createBuffer()!, gl.createBuffer()!];
	}

	/** Upload the meshes. `animate` grows them downward once, as the page's opening move. */
	load(slabs: Slab[], exaggeration: number, animate: boolean) {
		const { gl } = this;
		const vertices: number[] = [];
		const indices: number[] = [];
		for (const slab of slabs) {
			const first = vertices.length / 7;
			const n = slab.points.length / 3;
			const pos = new Float64Array(n * 3);
			for (let i = 0; i < n; i++)
				pos.set(
					lngLatDepthToMercator(
						slab.points[i * 3],
						slab.points[i * 3 + 1],
						slab.points[i * 3 + 2],
						true,
						exaggeration
					),
					i * 3
				);
			const normals = vertexNormals(pos, slab.triangles);
			for (let i = 0; i < n; i++)
				vertices.push(
					pos[i * 3],
					pos[i * 3 + 1],
					pos[i * 3 + 2],
					normals[i * 3],
					normals[i * 3 + 1],
					normals[i * 3 + 2],
					slab.points[i * 3 + 2]
				);
			for (const t of slab.triangles) indices.push(first + t);
		}
		this.count = indices.length;
		gl.bindVertexArray(this.vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[0]);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
		for (const [at, size, offset] of [
			[0, 3, 0],
			[1, 3, 12],
			[2, 1, 24]
		]) {
			gl.enableVertexAttribArray(at);
			gl.vertexAttribPointer(at, size, gl.FLOAT, false, 28, offset);
		}
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers[1]);
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(indices), gl.STATIC_DRAW);
		gl.bindVertexArray(null);
		gl.bindBuffer(gl.ARRAY_BUFFER, null);
		this.revealFrom = animate ? performance.now() : -REVEAL_MS;
	}

	/** Returns true while the opening move still needs more frames. */
	draw(matrix: Float32Array, view: [number, number, number], alpha: number): boolean {
		const { gl } = this;
		if (this.count === 0 || alpha <= 0.01) return false;
		const t = Math.min(1, (performance.now() - this.revealFrom) / REVEAL_MS);
		const eased = 1 - (1 - t) ** 3;
		gl.useProgram(this.program);
		gl.uniformMatrix4fv(this.loc.u_matrix, false, matrix);
		gl.uniform3fv(this.loc.u_view, view);
		gl.uniform1f(this.loc.u_alpha, alpha);
		gl.uniform1f(this.loc.u_reveal, t < 1 ? eased * DEEPEST : DEEPEST + 60);
		gl.bindVertexArray(this.vao);
		gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_INT, 0);
		gl.bindVertexArray(null);
		return t < 1;
	}

	dispose() {
		this.gl.deleteProgram(this.program);
		this.gl.deleteVertexArray(this.vao);
		for (const b of this.buffers) this.gl.deleteBuffer(b);
	}
}

/** Smooth normals: each vertex averages the triangles around it, larger ones counting more. */
function vertexNormals(pos: Float64Array, triangles: number[]): Float64Array {
	const out = new Float64Array(pos.length);
	for (let i = 0; i < triangles.length; i += 3) {
		const [a, b, c] = [triangles[i] * 3, triangles[i + 1] * 3, triangles[i + 2] * 3];
		const u = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]];
		const v = [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]];
		const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
		// Triangles may be wound either way; make every normal point up before averaging.
		const flip = n[2] < 0 ? -1 : 1;
		for (const at of [a, b, c]) for (let k = 0; k < 3; k++) out[at + k] += n[k] * flip;
	}
	normalise(out);
	// Where a slab is nearly vertical its triangles are long slivers with erratic normals,
	// which show up as streaks. Averaging with the neighbours a few times evens them out.
	for (let pass = 0; pass < SMOOTHING; pass++) {
		const next = out.slice();
		for (let i = 0; i < triangles.length; i += 3) {
			const [a, b, c] = [triangles[i] * 3, triangles[i + 1] * 3, triangles[i + 2] * 3];
			for (let k = 0; k < 3; k++) {
				next[a + k] += out[b + k] + out[c + k];
				next[b + k] += out[a + k] + out[c + k];
				next[c + k] += out[a + k] + out[b + k];
			}
		}
		normalise(next);
		out.set(next);
	}
	return out;
}

const SMOOTHING = 8;

function normalise(v: Float64Array) {
	for (let i = 0; i < v.length; i += 3) {
		const len = Math.hypot(v[i], v[i + 1], v[i + 2]) || 1;
		for (let k = 0; k < 3; k++) v[i + k] /= len;
	}
}
