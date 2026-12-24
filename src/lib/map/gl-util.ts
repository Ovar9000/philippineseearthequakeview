/** Small WebGL2 helpers shared by the layer's drawing passes. */

export function compileProgram(
	gl: WebGL2RenderingContext,
	vsSrc: string,
	fsSrc: string
): WebGLProgram {
	const compile = (type: number, src: string) => {
		const s = gl.createShader(type)!;
		gl.shaderSource(s, src);
		gl.compileShader(s);
		return s;
	};
	const vs = compile(gl.VERTEX_SHADER, vsSrc);
	const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
	const prog = gl.createProgram()!;
	gl.attachShader(prog, vs);
	gl.attachShader(prog, fs);
	gl.linkProgram(prog);
	// Asking for the status makes the browser wait for the compiler, so only do it in development.
	if (import.meta.env?.DEV && !gl.getProgramParameter(prog, gl.LINK_STATUS))
		console.error(
			'Shader failed:',
			gl.getProgramInfoLog(prog),
			gl.getShaderInfoLog(vs),
			gl.getShaderInfoLog(fs)
		);
	gl.deleteShader(vs);
	gl.deleteShader(fs);
	return prog;
}

export function uniforms<K extends string>(
	gl: WebGL2RenderingContext,
	program: WebGLProgram,
	names: readonly K[]
): Record<K, WebGLUniformLocation | null> {
	return Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(program, n)])) as Record<
		K,
		WebGLUniformLocation | null
	>;
}

/**
 * Keeps deep (-650 km) points inside the clip volume; the map's far plane sits just under
 * the surface, and would otherwise cut everything below it away.
 */
export const COMPRESS_Z = `
vec4 compressZ(vec4 clip) {
	float ndcZ = clip.z / clip.w;
	clip.z = (ndcZ / (1.0 + abs(ndcZ))) * 0.98 * clip.w;
	return clip;
}`;

/** Inverse of a 4×4 column-major matrix, or null if it has none. */
export function invert4(m: ArrayLike<number>): Float64Array | null {
	const a = Array.from({ length: 4 }, (_, r) =>
		Array.from({ length: 8 }, (_, c) => (c < 4 ? m[c * 4 + r] : c - 4 === r ? 1 : 0))
	);
	for (let i = 0; i < 4; i++) {
		let pivot = i;
		for (let r = i + 1; r < 4; r++) if (Math.abs(a[r][i]) > Math.abs(a[pivot][i])) pivot = r;
		if (Math.abs(a[pivot][i]) < 1e-30) return null;
		[a[i], a[pivot]] = [a[pivot], a[i]];
		const d = a[i][i];
		for (let c = 0; c < 8; c++) a[i][c] /= d;
		for (let r = 0; r < 4; r++) {
			if (r === i) continue;
			const f = a[r][i];
			for (let c = 0; c < 8; c++) a[r][c] -= f * a[i][c];
		}
	}
	const out = new Float64Array(16);
	for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[c * 4 + r] = a[r][c + 4];
	return out;
}
