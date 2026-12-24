/**
 * Reading a fault mechanism: which way the rock moved.
 *
 * Seismologists draw it as a "beachball", the lower half of an imaginary ball around the
 * source seen from above. Dark quarters were pushed outward by the first wave, light ones
 * pulled inward. The pattern shows at a glance what kind of fault broke.
 */
export interface Plane {
	/** Degrees: compass direction of the fault line, tilt of the fault, direction of slip. */
	strike: number;
	dip: number;
	rake: number;
}

export type FaultKind = 'reverse' | 'normal' | 'strike-slip' | 'oblique';

export function faultKind(rake: number): FaultKind {
	const r = ((((rake + 180) % 360) + 360) % 360) - 180;
	if (r >= 60 && r <= 120) return 'reverse';
	if (r <= -60 && r >= -120) return 'normal';
	if (Math.abs(r) <= 30 || Math.abs(r) >= 150) return 'strike-slip';
	return 'oblique';
}

export const FAULT_TEXT: Record<FaultKind, { name: string; what: string }> = {
	reverse: { name: 'Reverse fault', what: 'One side was pushed up over the other.' },
	normal: { name: 'Normal fault', what: 'The rock was pulled apart and one side dropped.' },
	'strike-slip': {
		name: 'Strike-slip fault',
		what: 'The two sides slid past each other sideways.'
	},
	oblique: { name: 'Oblique fault', what: 'The two sides slid past each other and up or down.' }
};

const RAD = Math.PI / 180;

/** Slip direction and fault normal as unit vectors (north, east, down). Aki & Richards. */
function vectors({ strike, dip, rake }: Plane) {
	const [s, d, r] = [strike * RAD, dip * RAD, rake * RAD];
	const slip = [
		Math.cos(r) * Math.cos(s) + Math.cos(d) * Math.sin(r) * Math.sin(s),
		Math.cos(r) * Math.sin(s) - Math.cos(d) * Math.sin(r) * Math.cos(s),
		-Math.sin(d) * Math.sin(r)
	];
	const normal = [-Math.sin(d) * Math.sin(s), Math.sin(d) * Math.cos(s), -Math.cos(d)];
	return { slip, normal };
}

/**
 * Direction of the first push at a point of the ball: above 0 outward (dark), below 0
 * inward (light). `x` is east and `y` north, both -1 to 1 across the ball, which uses the
 * usual equal-area projection. Null outside the ball.
 */
export function firstPush(plane: Plane, x: number, y: number): number | null {
	const r = Math.hypot(x, y);
	if (r > 1) return null;
	const takeoff = 2 * Math.asin(r / Math.SQRT2);
	const azimuth = Math.atan2(x, y);
	const ray = [
		Math.sin(takeoff) * Math.cos(azimuth),
		Math.sin(takeoff) * Math.sin(azimuth),
		Math.cos(takeoff)
	];
	const { slip, normal } = vectors(plane);
	const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
	return 2 * dot(ray, slip) * dot(ray, normal);
}
