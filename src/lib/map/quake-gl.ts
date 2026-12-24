import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from 'maplibre-gl';
import type { Slab } from '#lib/geology/slabs.js';
import { compileProgram, invert4 } from './gl-util.js';
import type { QuakeColorBuffers, QuakeGeometryBuffers } from './gpu-buffers.js';
import { SlabPass } from './slab-pass.js';
import { WavePass, type WaveSource } from './wave-pass.js';

export interface LinePassData {
	count: number;
	/** Packed [x0, y0, z0, x1, y1, z1] per segment, or separate src/dst buffers. */
	src: Float32Array;
	dst: Float32Array;
	colors: Uint8Array;
	filterVals?: Float32Array | null;
	widthPx: number;
	opacity: number;
	filterEnabled: boolean;
}

export interface CirclePassData {
	count: number;
	positions: Float32Array;
	radii: Float32Array;
	fillColors: Uint8Array;
	strokeColors: Uint8Array;
	filterVals?: Float32Array | null;
	radiusScale: number;
	radiusAdd: number;
	lineWidthPx: number;
	filled: boolean;
	stroked: boolean;
	filterEnabled: boolean;
	/** Soft light instead of a disc: fades from the centre to nothing at the radius. */
	glow?: boolean;
}

export interface QuakeSceneState {
	/** Static / main quake buffers (uploaded only when array reference changes). */
	geom: QuakeGeometryBuffers;
	colors: QuakeColorBuffers;
	filterVals: Float32Array;
	dense: boolean;
	sizeScale: number;
	dropAlpha: number;
	tiltAlpha: number;
	/** Opacity of the sinking plates; 0 hides them. */
	slabAlpha: number;
	exaggeration: number;
	filterRange: [number, number];
	filterSoftRange: [number, number] | null;
	/** Depth planes + posts + section curtain + spotlight tether + draw line. */
	scaffoldLines: LinePassData | null;
	overlayLines: LinePassData | null;
	/** Soft light around the strongest quakes, new arrivals and the selection. */
	glows: CirclePassData[];
	/** M6+ rings, playback arrival ripples, spotlight rings, highlight rings, draw-start dot. */
	bigRings: CirclePassData | null;
	arrivals: CirclePassData | null;
	topRings: CirclePassData[];
	/** Optional callback invoked after render with the current MVP matrix for DOM labels & picking. */
	onFrameMatrix?: (matrix: Float32Array, width: number, height: number) => void;
}

const CIRCLE_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_quad;
layout(location = 1) in vec3 a_pos;
layout(location = 2) in float a_radius;
layout(location = 3) in vec4 a_fill;
layout(location = 4) in vec4 a_stroke;
layout(location = 5) in float a_filter;

uniform mat4 u_matrix;
uniform vec2 u_viewport;
uniform float u_radiusScale;
uniform float u_radiusAdd;
uniform float u_lineWidth;
uniform float u_filterEnabled;
uniform vec2 u_filterRange;
uniform vec2 u_filterSoftRange;

out vec2 v_localPx;
out float v_radiusPx;
out float v_lineWidth;
out vec4 v_fill;
out vec4 v_stroke;

void main() {
	float fScale = 1.0;
	if (u_filterEnabled > 0.5) {
		if (a_filter < u_filterRange.x || a_filter > u_filterRange.y) {
			gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
			return;
		}
		if (u_filterSoftRange.x > u_filterRange.x) {
			fScale = clamp((a_filter - u_filterRange.x) / (u_filterSoftRange.x - u_filterRange.x), 0.0, 1.0);
		}
	}

	vec4 clip = u_matrix * vec4(a_pos, 1.0);
	if (clip.w <= 0.0001) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	// Keep deep (-650 km) hypocentres inside clip z [-0.98, 0.98] without far-plane clipping.
	float ndcZ = clip.z / clip.w;
	clip.z = (ndcZ / (1.0 + abs(ndcZ))) * 0.98 * clip.w;

	float r = a_radius * u_radiusScale * fScale + u_radiusAdd;
	float halfStroke = u_lineWidth * 0.5;
	float extent = r + halfStroke + 1.2;

	vec2 offsetNdc = (a_quad * extent * 2.0) / u_viewport;
	clip.xy += offsetNdc * clip.w;

	gl_Position = clip;
	v_localPx = a_quad * extent;
	v_radiusPx = r;
	v_lineWidth = u_lineWidth;
	v_fill = vec4(a_fill.rgb, a_fill.a * fScale);
	v_stroke = vec4(a_stroke.rgb, a_stroke.a * fScale);
}
`;

const CIRCLE_FS = `#version 300 es
precision highp float;

uniform float u_filled;
uniform float u_stroked;
uniform float u_glow;

in vec2 v_localPx;
in float v_radiusPx;
in float v_lineWidth;
in vec4 v_fill;
in vec4 v_stroke;

out vec4 fragColor;

void main() {
	float dist = length(v_localPx);
	if (u_glow > 0.5) {
		float t = max(0.0, 1.0 - dist / v_radiusPx);
		// Colour without alpha adds light: glows brighten what is behind them.
		fragColor = vec4(v_fill.rgb * v_fill.a * t * t * t, 0.0);
		return;
	}
	float halfStroke = u_stroked > 0.5 ? v_lineWidth * 0.5 : 0.0;
	float outerEdge = v_radiusPx + halfStroke;
	float outerMask = 1.0 - smoothstep(outerEdge - 0.75, outerEdge + 0.75, dist);
	if (outerMask <= 0.001) discard;

	// Bigger dots are lit from the upper left, so they read as beads hanging in the ground.
	// Kept slight: the colour has to match the magnitude legend.
	float lit = 1.0 - length(v_localPx / max(v_radiusPx, 0.001) - vec2(-0.38, 0.42)) * 0.62;
	vec3 fill = v_fill.rgb * mix(1.0, 0.8 + 0.42 * lit, smoothstep(2.5, 5.0, v_radiusPx));

	vec4 col = vec4(0.0);
	if (u_filled > 0.5 && u_stroked > 0.5) {
		float innerEdge = max(0.0, v_radiusPx - halfStroke);
		float strokeMix = smoothstep(innerEdge - 0.65, innerEdge + 0.65, dist);
		// Blend stroke over fill (straight alpha -> premultiplied output for MapLibre blendFunc)
		vec4 fillP = vec4(fill * v_fill.a, v_fill.a);
		vec4 strokeP = vec4(v_stroke.rgb * v_stroke.a, v_stroke.a);
		col = mix(fillP, strokeP, strokeMix);
	} else if (u_filled > 0.5) {
		col = vec4(fill * v_fill.a, v_fill.a);
	} else if (u_stroked > 0.5) {
		float innerEdge = max(0.0, v_radiusPx - halfStroke);
		float ringMask = smoothstep(innerEdge - 0.75, innerEdge + 0.75, dist);
		float a = v_stroke.a * ringMask;
		col = vec4(v_stroke.rgb * a, a);
	}

	fragColor = col * outerMask;
}
`;

const LINE_VS = `#version 300 es
precision highp float;

// a_seg: x in {0, 1} selects src vs dst endpoint; y in {-1, +1} expands perpendicular width.
layout(location = 0) in vec2 a_seg;
layout(location = 1) in vec3 a_src;
layout(location = 2) in vec3 a_dst;
layout(location = 3) in vec4 a_color;
layout(location = 4) in float a_filter;

uniform mat4 u_matrix;
uniform vec2 u_viewport;
uniform float u_lineWidth;
uniform float u_opacity;
uniform float u_filterEnabled;
uniform vec2 u_filterRange;
uniform vec2 u_filterSoftRange;

out vec4 v_color;
out float v_edgeDist;
out float v_halfWidth;

vec4 compressZ(vec4 clip) {
	float ndcZ = clip.z / clip.w;
	clip.z = (ndcZ / (1.0 + abs(ndcZ))) * 0.98 * clip.w;
	return clip;
}

void main() {
	float fScale = 1.0;
	if (u_filterEnabled > 0.5) {
		if (a_filter < u_filterRange.x || a_filter > u_filterRange.y) {
			gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
			return;
		}
		if (u_filterSoftRange.x > u_filterRange.x) {
			fScale = clamp((a_filter - u_filterRange.x) / (u_filterSoftRange.x - u_filterRange.x), 0.0, 1.0);
		}
	}

	vec4 c0 = u_matrix * vec4(a_src, 1.0);
	vec4 c1 = u_matrix * vec4(a_dst, 1.0);
	if (c0.w <= 0.0001 || c1.w <= 0.0001) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	c0 = compressZ(c0);
	c1 = compressZ(c1);

	vec2 p0 = (c0.xy / c0.w) * 0.5 * u_viewport;
	vec2 p1 = (c1.xy / c1.w) * 0.5 * u_viewport;
	vec2 dir = p1 - p0;
	float len = length(dir);
	if (len < 0.001) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	vec2 normal = vec2(-dir.y, dir.x) / len;
	float halfW = u_lineWidth * 0.5;
	float padW = halfW + 0.75;

	vec4 clip = mix(c0, c1, a_seg.x);
	vec2 offsetNdc = (normal * a_seg.y * padW * 2.0) / u_viewport;
	clip.xy += offsetNdc * clip.w;

	gl_Position = clip;
	v_edgeDist = a_seg.y * padW;
	v_halfWidth = halfW;
	float a = a_color.a * u_opacity * fScale;
	v_color = vec4(a_color.rgb * a, a);
}
`;

const LINE_FS = `#version 300 es
precision highp float;

in vec4 v_color;
in float v_edgeDist;
in float v_halfWidth;

out vec4 fragColor;

void main() {
	float aa = 1.0 - smoothstep(max(0.0, v_halfWidth - 0.5), v_halfWidth + 0.75, abs(v_edgeDist));
	if (aa <= 0.001) discard;
	fragColor = v_color * aa;
}
`;

/**
 * Single-context WebGL2 custom layer for MapLibre GL JS.
 * Eliminates the ~950 ms second-WebGL2-context creation and ~1,010 ms deck.gl shader link stall,
 * drawing 50,000+ 3D earthquakes, drop-lines, depth planes, and animations directly on the GPU.
 */
export class QuakeWebGLLayer implements CustomLayerInterface {
	readonly id = 'quakes-3d';
	readonly type = 'custom' as const;
	readonly renderingMode = '3d' as const;

	private map: MlMap | null = null;
	private gl: WebGL2RenderingContext | null = null;
	private scene: QuakeSceneState | null = null;

	private circleProg: WebGLProgram | null = null;
	private lineProg: WebGLProgram | null = null;
	private slabs: SlabPass | null = null;
	private waves: WavePass | null = null;
	/** Set before the layer was attached to the map; loaded as soon as it is. */
	private pendingSlabs: [Slab[], number, boolean] | null = null;

	private circleLocs!: Record<string, WebGLUniformLocation | null>;
	private lineLocs!: Record<string, WebGLUniformLocation | null>;

	// Shared quad buffers
	private quadBuf: WebGLBuffer | null = null;
	private segBuf: WebGLBuffer | null = null;

	// Persistent GPU buffers for main quakes (re-uploaded only when TypedArray reference changes)
	private mainPosBuf: WebGLBuffer | null = null;
	private mainSurfBuf: WebGLBuffer | null = null;
	private mainRadBuf: WebGLBuffer | null = null;
	private mainFillBuf: WebGLBuffer | null = null;
	private mainLineBuf: WebGLBuffer | null = null;
	private mainDropBuf: WebGLBuffer | null = null;
	private mainFilterBuf: WebGLBuffer | null = null;

	private uploadedPos: Float32Array | null = null;
	private uploadedSurf: Float32Array | null = null;
	private uploadedRad: Float32Array | null = null;
	private uploadedFill: Uint8Array | null = null;
	private uploadedLine: Uint8Array | null = null;
	private uploadedDrop: Uint8Array | null = null;
	private uploadedFilter: Float32Array | null = null;

	// Dynamic scratch buffers for small overlay passes (scaffold lines, big rings, arrivals, highlights)
	private dynPosBuf: WebGLBuffer | null = null;
	private dynRadBuf: WebGLBuffer | null = null;
	private dynFillBuf: WebGLBuffer | null = null;
	private dynStrokeBuf: WebGLBuffer | null = null;
	private dynFilterBuf: WebGLBuffer | null = null;
	private dynSrcBuf: WebGLBuffer | null = null;
	private dynDstBuf: WebGLBuffer | null = null;
	private dynLineColBuf: WebGLBuffer | null = null;

	private mainCircleVao: WebGLVertexArrayObject | null = null;
	private mainDropVao: WebGLVertexArrayObject | null = null;
	private dynCircleVao: WebGLVertexArrayObject | null = null;
	private dynLineVao: WebGLVertexArrayObject | null = null;

	private readonly lastMatrix = new Float32Array(16);

	getMatrix(): Float32Array {
		return this.lastMatrix;
	}

	setScene(next: QuakeSceneState) {
		this.scene = next;
		this.map?.triggerRepaint();
	}

	/** Give the layer its sinking plates. `animate` lets them grow downward once. */
	setSlabs(slabs: Slab[], exaggeration: number, animate: boolean) {
		if (!this.slabs) {
			this.pendingSlabs = [slabs, exaggeration, animate];
			return;
		}
		this.slabs.load(slabs, exaggeration, animate);
		this.map?.triggerRepaint();
	}

	/** Send P and S waves out from a quake. */
	startWaves(source: WaveSource) {
		this.waves?.start(source);
		this.map?.triggerRepaint();
	}

	stopWaves() {
		this.waves?.stop();
		this.map?.triggerRepaint();
	}

	/** Seen whole, the plates explain the map; up close they would only cover it. */
	private slabFade(): number {
		const zoom = this.map?.getZoom() ?? 0;
		return 1 - 0.7 * Math.min(1, Math.max(0, (zoom - 5.6) / 1.6));
	}

	onAdd(map: MlMap, gl: WebGL2RenderingContext) {
		this.map = map;
		this.gl = gl;

		this.slabs = new SlabPass(gl);
		this.waves = new WavePass(gl);
		if (this.pendingSlabs) this.slabs.load(...this.pendingSlabs);
		this.pendingSlabs = null;

		this.circleProg = compileProgram(gl, CIRCLE_VS, CIRCLE_FS);
		this.lineProg = compileProgram(gl, LINE_VS, LINE_FS);

		this.circleLocs = {
			u_matrix: gl.getUniformLocation(this.circleProg, 'u_matrix'),
			u_viewport: gl.getUniformLocation(this.circleProg, 'u_viewport'),
			u_radiusScale: gl.getUniformLocation(this.circleProg, 'u_radiusScale'),
			u_radiusAdd: gl.getUniformLocation(this.circleProg, 'u_radiusAdd'),
			u_lineWidth: gl.getUniformLocation(this.circleProg, 'u_lineWidth'),
			u_filled: gl.getUniformLocation(this.circleProg, 'u_filled'),
			u_stroked: gl.getUniformLocation(this.circleProg, 'u_stroked'),
			u_glow: gl.getUniformLocation(this.circleProg, 'u_glow'),
			u_filterEnabled: gl.getUniformLocation(this.circleProg, 'u_filterEnabled'),
			u_filterRange: gl.getUniformLocation(this.circleProg, 'u_filterRange'),
			u_filterSoftRange: gl.getUniformLocation(this.circleProg, 'u_filterSoftRange')
		};

		this.lineLocs = {
			u_matrix: gl.getUniformLocation(this.lineProg, 'u_matrix'),
			u_viewport: gl.getUniformLocation(this.lineProg, 'u_viewport'),
			u_lineWidth: gl.getUniformLocation(this.lineProg, 'u_lineWidth'),
			u_opacity: gl.getUniformLocation(this.lineProg, 'u_opacity'),
			u_filterEnabled: gl.getUniformLocation(this.lineProg, 'u_filterEnabled'),
			u_filterRange: gl.getUniformLocation(this.lineProg, 'u_filterRange'),
			u_filterSoftRange: gl.getUniformLocation(this.lineProg, 'u_filterSoftRange')
		};

		// Instanced circle quad: 2 triangles covering [-1, 1]^2
		this.quadBuf = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
		gl.bufferData(
			gl.ARRAY_BUFFER,
			new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
			gl.STATIC_DRAW
		);

		// Instanced line segment quad: x in {0, 1}, y in {-1, +1}
		this.segBuf = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, this.segBuf);
		gl.bufferData(
			gl.ARRAY_BUFFER,
			new Float32Array([0, -1, 1, -1, 0, 1, 0, 1, 1, -1, 1, 1]),
			gl.STATIC_DRAW
		);

		// Allocate GPU buffers
		this.mainPosBuf = gl.createBuffer();
		this.mainSurfBuf = gl.createBuffer();
		this.mainRadBuf = gl.createBuffer();
		this.mainFillBuf = gl.createBuffer();
		this.mainLineBuf = gl.createBuffer();
		this.mainDropBuf = gl.createBuffer();
		this.mainFilterBuf = gl.createBuffer();

		this.dynPosBuf = gl.createBuffer();
		this.dynRadBuf = gl.createBuffer();
		this.dynFillBuf = gl.createBuffer();
		this.dynStrokeBuf = gl.createBuffer();
		this.dynFilterBuf = gl.createBuffer();
		this.dynSrcBuf = gl.createBuffer();
		this.dynDstBuf = gl.createBuffer();
		this.dynLineColBuf = gl.createBuffer();

		// Setup VAOs so draw calls only bind one VAO and never corrupt MapLibre's vertex state.
		this.mainCircleVao = this.setupCircleVao(
			gl,
			this.mainPosBuf!,
			this.mainRadBuf!,
			this.mainFillBuf!,
			this.mainLineBuf!,
			this.mainFilterBuf!
		);
		this.dynCircleVao = this.setupCircleVao(
			gl,
			this.dynPosBuf!,
			this.dynRadBuf!,
			this.dynFillBuf!,
			this.dynStrokeBuf!,
			this.dynFilterBuf!
		);
		this.mainDropVao = this.setupLineVao(
			gl,
			this.mainSurfBuf!,
			this.mainPosBuf!,
			this.mainDropBuf!,
			this.mainFilterBuf!
		);
		this.dynLineVao = this.setupLineVao(
			gl,
			this.dynSrcBuf!,
			this.dynDstBuf!,
			this.dynLineColBuf!,
			this.dynFilterBuf!
		);

		gl.bindVertexArray(null);
		gl.bindBuffer(gl.ARRAY_BUFFER, null);
	}

	private setupCircleVao(
		gl: WebGL2RenderingContext,
		posBuf: WebGLBuffer,
		radBuf: WebGLBuffer,
		fillBuf: WebGLBuffer,
		strokeBuf: WebGLBuffer,
		filterBuf: WebGLBuffer
	): WebGLVertexArrayObject {
		const vao = gl.createVertexArray()!;
		gl.bindVertexArray(vao);

		gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
		gl.vertexAttribDivisor(0, 0);

		gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
		gl.enableVertexAttribArray(1);
		gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
		gl.vertexAttribDivisor(1, 1);

		gl.bindBuffer(gl.ARRAY_BUFFER, radBuf);
		gl.enableVertexAttribArray(2);
		gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 0, 0);
		gl.vertexAttribDivisor(2, 1);

		gl.bindBuffer(gl.ARRAY_BUFFER, fillBuf);
		gl.enableVertexAttribArray(3);
		gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, 0, 0);
		gl.vertexAttribDivisor(3, 1);

		gl.bindBuffer(gl.ARRAY_BUFFER, strokeBuf);
		gl.enableVertexAttribArray(4);
		gl.vertexAttribPointer(4, 4, gl.UNSIGNED_BYTE, true, 0, 0);
		gl.vertexAttribDivisor(4, 1);

		gl.bindBuffer(gl.ARRAY_BUFFER, filterBuf);
		gl.enableVertexAttribArray(5);
		gl.vertexAttribPointer(5, 1, gl.FLOAT, false, 0, 0);
		gl.vertexAttribDivisor(5, 1);

		return vao;
	}

	private setupLineVao(
		gl: WebGL2RenderingContext,
		srcBuf: WebGLBuffer,
		dstBuf: WebGLBuffer,
		colBuf: WebGLBuffer,
		filterBuf: WebGLBuffer
	): WebGLVertexArrayObject {
		const vao = gl.createVertexArray()!;
		gl.bindVertexArray(vao);

		gl.bindBuffer(gl.ARRAY_BUFFER, this.segBuf);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
		gl.vertexAttribDivisor(0, 0);

		gl.bindBuffer(gl.ARRAY_BUFFER, srcBuf);
		gl.enableVertexAttribArray(1);
		gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
		gl.vertexAttribDivisor(1, 1);

		gl.bindBuffer(gl.ARRAY_BUFFER, dstBuf);
		gl.enableVertexAttribArray(2);
		gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
		gl.vertexAttribDivisor(2, 1);

		gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
		gl.enableVertexAttribArray(3);
		gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, 0, 0);
		gl.vertexAttribDivisor(3, 1);

		gl.bindBuffer(gl.ARRAY_BUFFER, filterBuf);
		gl.enableVertexAttribArray(4);
		gl.vertexAttribPointer(4, 1, gl.FLOAT, false, 0, 0);
		gl.vertexAttribDivisor(4, 1);

		return vao;
	}

	private syncMainBuffers(gl: WebGL2RenderingContext, scene: QuakeSceneState) {
		const { geom, colors, filterVals } = scene;
		if (geom.positions !== this.uploadedPos) {
			gl.bindBuffer(gl.ARRAY_BUFFER, this.mainPosBuf);
			gl.bufferData(gl.ARRAY_BUFFER, geom.positions, gl.STATIC_DRAW);
			this.uploadedPos = geom.positions;
		}
		if (geom.surfacePositions !== this.uploadedSurf) {
			gl.bindBuffer(gl.ARRAY_BUFFER, this.mainSurfBuf);
			gl.bufferData(gl.ARRAY_BUFFER, geom.surfacePositions, gl.STATIC_DRAW);
			this.uploadedSurf = geom.surfacePositions;
		}
		if (geom.radii !== this.uploadedRad) {
			gl.bindBuffer(gl.ARRAY_BUFFER, this.mainRadBuf);
			gl.bufferData(gl.ARRAY_BUFFER, geom.radii, gl.STATIC_DRAW);
			this.uploadedRad = geom.radii;
		}
		if (colors.fillColors !== this.uploadedFill) {
			gl.bindBuffer(gl.ARRAY_BUFFER, this.mainFillBuf);
			gl.bufferData(gl.ARRAY_BUFFER, colors.fillColors, gl.DYNAMIC_DRAW);
			this.uploadedFill = colors.fillColors;
		}
		if (colors.lineColors !== this.uploadedLine) {
			gl.bindBuffer(gl.ARRAY_BUFFER, this.mainLineBuf);
			gl.bufferData(gl.ARRAY_BUFFER, colors.lineColors, gl.DYNAMIC_DRAW);
			this.uploadedLine = colors.lineColors;
		}
		if (colors.dropColors !== this.uploadedDrop) {
			gl.bindBuffer(gl.ARRAY_BUFFER, this.mainDropBuf);
			gl.bufferData(gl.ARRAY_BUFFER, colors.dropColors, gl.DYNAMIC_DRAW);
			this.uploadedDrop = colors.dropColors;
		}
		if (filterVals !== this.uploadedFilter) {
			gl.bindBuffer(gl.ARRAY_BUFFER, this.mainFilterBuf);
			gl.bufferData(gl.ARRAY_BUFFER, filterVals, gl.STATIC_DRAW);
			this.uploadedFilter = filterVals;
		}
	}

	private drawDynLines(
		gl: WebGL2RenderingContext,
		pass: LinePassData,
		matrix: Float32Array,
		cssW: number,
		cssH: number,
		filterRange: [number, number],
		softRange: [number, number]
	) {
		if (pass.count <= 0) return;
		gl.bindBuffer(gl.ARRAY_BUFFER, this.dynSrcBuf);
		gl.bufferData(gl.ARRAY_BUFFER, pass.src, gl.STREAM_DRAW);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.dynDstBuf);
		gl.bufferData(gl.ARRAY_BUFFER, pass.dst, gl.STREAM_DRAW);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.dynLineColBuf);
		gl.bufferData(gl.ARRAY_BUFFER, pass.colors, gl.STREAM_DRAW);
		if (pass.filterVals) {
			gl.bindBuffer(gl.ARRAY_BUFFER, this.dynFilterBuf);
			gl.bufferData(gl.ARRAY_BUFFER, pass.filterVals, gl.STREAM_DRAW);
		} else {
			gl.bindBuffer(gl.ARRAY_BUFFER, this.dynFilterBuf);
			gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pass.count), gl.STREAM_DRAW);
		}

		gl.useProgram(this.lineProg);
		gl.bindVertexArray(this.dynLineVao);
		gl.uniformMatrix4fv(this.lineLocs.u_matrix, false, matrix);
		gl.uniform2f(this.lineLocs.u_viewport, cssW, cssH);
		gl.uniform1f(this.lineLocs.u_lineWidth, pass.widthPx);
		gl.uniform1f(this.lineLocs.u_opacity, pass.opacity);
		gl.uniform1f(this.lineLocs.u_filterEnabled, pass.filterEnabled ? 1 : 0);
		gl.uniform2f(this.lineLocs.u_filterRange, filterRange[0], filterRange[1]);
		gl.uniform2f(this.lineLocs.u_filterSoftRange, softRange[0], softRange[1]);
		gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, pass.count);
	}

	private drawDynCircles(
		gl: WebGL2RenderingContext,
		pass: CirclePassData,
		matrix: Float32Array,
		cssW: number,
		cssH: number,
		filterRange: [number, number],
		softRange: [number, number]
	) {
		if (pass.count <= 0) return;
		gl.bindBuffer(gl.ARRAY_BUFFER, this.dynPosBuf);
		gl.bufferData(gl.ARRAY_BUFFER, pass.positions, gl.STREAM_DRAW);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.dynRadBuf);
		gl.bufferData(gl.ARRAY_BUFFER, pass.radii, gl.STREAM_DRAW);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.dynFillBuf);
		gl.bufferData(gl.ARRAY_BUFFER, pass.fillColors, gl.STREAM_DRAW);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.dynStrokeBuf);
		gl.bufferData(gl.ARRAY_BUFFER, pass.strokeColors, gl.STREAM_DRAW);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.dynFilterBuf);
		gl.bufferData(gl.ARRAY_BUFFER, pass.filterVals ?? new Float32Array(pass.count), gl.STREAM_DRAW);

		gl.useProgram(this.circleProg);
		gl.bindVertexArray(this.dynCircleVao);
		gl.uniformMatrix4fv(this.circleLocs.u_matrix, false, matrix);
		gl.uniform2f(this.circleLocs.u_viewport, cssW, cssH);
		gl.uniform1f(this.circleLocs.u_radiusScale, pass.radiusScale);
		gl.uniform1f(this.circleLocs.u_radiusAdd, pass.radiusAdd);
		gl.uniform1f(this.circleLocs.u_lineWidth, pass.lineWidthPx);
		gl.uniform1f(this.circleLocs.u_filled, pass.filled ? 1 : 0);
		gl.uniform1f(this.circleLocs.u_stroked, pass.stroked ? 1 : 0);
		gl.uniform1f(this.circleLocs.u_glow, pass.glow ? 1 : 0);
		gl.uniform1f(this.circleLocs.u_filterEnabled, pass.filterEnabled ? 1 : 0);
		gl.uniform2f(this.circleLocs.u_filterRange, filterRange[0], filterRange[1]);
		gl.uniform2f(this.circleLocs.u_filterSoftRange, softRange[0], softRange[1]);
		gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, pass.count);
	}

	render(gl: WebGL2RenderingContext, options: CustomRenderMethodInput) {
		const scene = this.scene;
		if (!scene || !this.circleProg || !this.lineProg) return;

		const rawMat = options.defaultProjectionData?.mainMatrix ?? options.modelViewProjectionMatrix;
		this.lastMatrix.set(rawMat as ArrayLike<number>);

		const dpr = window.devicePixelRatio || 1;
		const cssW = gl.drawingBufferWidth / dpr;
		const cssH = gl.drawingBufferHeight / dpr;

		// Notify QuakeMap so 3D projected DOM labels stay locked to the exact same frame matrix.
		scene.onFrameMatrix?.(this.lastMatrix, cssW, cssH);

		// X-ray overlay behavior: draw on top of basemap with premultiplied alpha blending.
		gl.disable(gl.DEPTH_TEST);
		gl.disable(gl.CULL_FACE);
		gl.enable(gl.BLEND);
		gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

		const filterRange = scene.filterRange;
		const softRange = scene.filterSoftRange ?? filterRange;

		// 1. 3D depth planes, corner posts, and section curtain
		if (scene.scaffoldLines) {
			this.drawDynLines(
				gl,
				scene.scaffoldLines,
				this.lastMatrix,
				cssW,
				cssH,
				filterRange,
				softRange
			);
		}

		// 1b. The sinking plates, behind the quakes they cause
		const view = viewDirection(rawMat as ArrayLike<number>);
		const tilted = scene.tiltAlpha > 0;
		let animating =
			this.slabs?.draw(
				this.lastMatrix,
				view,
				scene.slabAlpha * scene.tiltAlpha * this.slabFade()
			) ?? false;

		for (const glow of scene.glows)
			this.drawDynCircles(gl, glow, this.lastMatrix, cssW, cssH, filterRange, softRange);

		// 2. Main quake buffers (sync only changed TypedArrays)
		if (scene.geom.length > 0) {
			this.syncMainBuffers(gl, scene);

			// 2a. Vertical drop-lines (0 → depth)
			if (scene.dropAlpha > 0.01) {
				gl.useProgram(this.lineProg);
				gl.bindVertexArray(this.mainDropVao);
				gl.uniformMatrix4fv(this.lineLocs.u_matrix, false, this.lastMatrix);
				gl.uniform2f(this.lineLocs.u_viewport, cssW, cssH);
				gl.uniform1f(this.lineLocs.u_lineWidth, 1);
				gl.uniform1f(this.lineLocs.u_opacity, scene.dropAlpha);
				gl.uniform1f(this.lineLocs.u_filterEnabled, 1);
				gl.uniform2f(this.lineLocs.u_filterRange, filterRange[0], filterRange[1]);
				gl.uniform2f(this.lineLocs.u_filterSoftRange, softRange[0], softRange[1]);
				gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, scene.geom.length);
			}

			// 2b. Main earthquake scatterplot dots (sorted small → big)
			gl.useProgram(this.circleProg);
			gl.bindVertexArray(this.mainCircleVao);
			gl.uniformMatrix4fv(this.circleLocs.u_matrix, false, this.lastMatrix);
			gl.uniform2f(this.circleLocs.u_viewport, cssW, cssH);
			gl.uniform1f(this.circleLocs.u_radiusScale, scene.sizeScale);
			gl.uniform1f(this.circleLocs.u_radiusAdd, 0);
			gl.uniform1f(this.circleLocs.u_lineWidth, scene.dense ? 0 : 1);
			gl.uniform1f(this.circleLocs.u_filled, 1);
			gl.uniform1f(this.circleLocs.u_stroked, scene.dense ? 0 : 1);
			gl.uniform1f(this.circleLocs.u_glow, 0);
			gl.uniform1f(this.circleLocs.u_filterEnabled, 1);
			gl.uniform2f(this.circleLocs.u_filterRange, filterRange[0], filterRange[1]);
			gl.uniform2f(this.circleLocs.u_filterSoftRange, softRange[0], softRange[1]);
			gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, scene.geom.length);
		}

		// 3. M6+ light rings
		if (scene.bigRings) {
			this.drawDynCircles(gl, scene.bigRings, this.lastMatrix, cssW, cssH, filterRange, softRange);
		}

		// 4. Playback arrival ripple rings
		if (scene.arrivals) {
			this.drawDynCircles(gl, scene.arrivals, this.lastMatrix, cssW, cssH, filterRange, softRange);
		}

		// 4b. Waves travelling out from the selected quake
		if (this.waves?.elapsed != null) {
			const rings = this.waves.draw(this.lastMatrix, view, tilted, scene.exaggeration);
			for (const ring of rings)
				this.drawDynLines(gl, ring, this.lastMatrix, cssW, cssH, filterRange, softRange);
			animating = true;
		}

		// 5. Spotlight tether + rubber-band draw line
		if (scene.overlayLines) {
			this.drawDynLines(
				gl,
				scene.overlayLines,
				this.lastMatrix,
				cssW,
				cssH,
				filterRange,
				softRange
			);
		}

		// 6. Spotlight halo/ring, selected/hovered highlight rings, draw-start dot
		for (const ring of scene.topRings) {
			this.drawDynCircles(gl, ring, this.lastMatrix, cssW, cssH, filterRange, softRange);
		}

		// Restore VAO + array buffer so MapLibre's internal state stays clean.
		gl.bindVertexArray(null);
		gl.bindBuffer(gl.ARRAY_BUFFER, null);

		// Only keep drawing while something moves; a still map costs nothing.
		if (animating) this.map?.triggerRepaint();
	}

	onRemove(_map: MlMap, gl: WebGL2RenderingContext) {
		const bufs = [
			this.quadBuf,
			this.segBuf,
			this.mainPosBuf,
			this.mainSurfBuf,
			this.mainRadBuf,
			this.mainFillBuf,
			this.mainLineBuf,
			this.mainDropBuf,
			this.mainFilterBuf,
			this.dynPosBuf,
			this.dynRadBuf,
			this.dynFillBuf,
			this.dynStrokeBuf,
			this.dynFilterBuf,
			this.dynSrcBuf,
			this.dynDstBuf,
			this.dynLineColBuf
		];
		for (const b of bufs) if (b) gl.deleteBuffer(b);
		const vaos = [this.mainCircleVao, this.mainDropVao, this.dynCircleVao, this.dynLineVao];
		for (const v of vaos) if (v) gl.deleteVertexArray(v);
		if (this.circleProg) gl.deleteProgram(this.circleProg);
		if (this.lineProg) gl.deleteProgram(this.lineProg);
		this.slabs?.dispose();
		this.waves?.dispose();
		this.slabs = this.waves = null;
		this.map = null;
		this.gl = null;
	}
}

/** Which way the camera looks, in the map's own coordinates (one direction for the whole view). */
function viewDirection(matrix: ArrayLike<number>): [number, number, number] {
	const inv = invert4(matrix);
	if (!inv) return [0, 0, -1];
	const at = (z: number) => {
		const w = inv[11] * z + inv[15];
		return [0, 1, 2].map((r) => (inv[8 + r] * z + inv[12 + r]) / w);
	};
	const [near, far] = [at(-1), at(1)];
	const d = far.map((v, i) => v - near[i]);
	const len = Math.hypot(...d) || 1;
	return [d[0] / len, d[1] / len, d[2] / len];
}
