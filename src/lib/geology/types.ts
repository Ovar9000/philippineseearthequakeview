/** Shape of static/geology/faults.json, written by scripts/build-geology.ts. */

export interface FaultLine {
	/** Empty for unnamed segments. */
	name: string;
	/** How the fault moves, e.g. "Sinistral", "Reverse", "Subduction Thrust". */
	slip: string;
	path: [number, number][];
}

export interface TrenchLabel {
	name: string;
	at: [number, number];
}

export interface FaultFile {
	source: string;
	faults: FaultLine[];
	trenches: FaultLine[];
	labels: TrenchLabel[];
	/** Coastlines (Natural Earth 1:50m), drawn when the camera is below the surface. */
	coast?: [number, number][][];
}
