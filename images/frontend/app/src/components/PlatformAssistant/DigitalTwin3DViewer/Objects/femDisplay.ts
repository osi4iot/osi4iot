// What is drawn of each mesh of a FEM model, and how, for the meshes that pipelines (fem/viewer.go) marks in the results:
// the strips of the internal force diagrams ("diagram"), which are only seen when their force is the result shown, and
// the bars ("rings": the section of each point), whose section is then shrunk to a line and has no colours.

export const NONE_RESULT = "None result";

export interface FemMeshResult {
    name: string;
    elemConnectivities: { array: ArrayLike<number> };
    resultFields: Record<
        string,
        { numberOfModes: number; defaultModalValues: number[]; resultLocation: string; modalValues: Record<string, { array: ArrayLike<number> }> }
    >;
    rings?: ArrayLike<number>;
    diagram?: { field: string; offsets: ArrayLike<number> };
    // the vertices, when a message brought them (femUpdate.ts)
    positions?: Float32Array;
}

export interface FemResultData {
    metadata: { resultFields: { resultName: string; units: string; minValue: number; maxValue: number }[]; deformationFields?: string[] };
    meshResults: FemMeshResult[];
}

const isFemResultData = (data: any): data is FemResultData => Array.isArray(data?.metadata?.resultFields) && Array.isArray(data?.meshResults);

// The result chosen, if the model shown has it: the choice outlives the model (another slide, another model)
export const availableResult = (data: any, result: string | undefined): string =>
    result && isFemResultData(data) && data.metadata.resultFields.some((f) => f.resultName === result) ? result : NONE_RESULT;

const isDiagramField = (data: any, field: string) => isFemResultData(data) && data.meshResults.some((m) => m.diagram?.field === field);

// coloured: with the colours of the result; plain: without; line: bars next to a diagram; diagram: a strip; hidden: a
// strip of another result
export type FemRole = "coloured" | "plain" | "line" | "diagram" | "hidden";

export const femRole = (data: any, meshIndex: number, result: string): FemRole => {
    const mesh = data?.meshResults?.[meshIndex] as FemMeshResult | undefined;
    if (mesh?.diagram) return mesh.diagram.field === result ? "diagram" : "hidden";
    if (!mesh || result === NONE_RESULT) return "plain";
    if (isDiagramField(data, result)) return mesh.rings ? "line" : "plain";
    return "coloured";
};

// the meshes drawn here, and not in the workers (which only know the colours and the deformation of a fixed mesh)
export const isDrawnInPage = (mesh: FemMeshResult | null | undefined): boolean => !!(mesh && (mesh.rings || mesh.diagram || mesh.positions));

// the names of the strips: they are not objects for the user
export const diagramNames = (data: any): Set<string> =>
    new Set(isFemResultData(data) ? data.meshResults.filter((m) => m.diagram).map((m) => m.name) : []);

// the mesh whose options (visibility, opacity, deformation, result) a strip follows
export const ownerIndex = (data: any, meshIndex: number): number => {
    if (!data?.meshResults?.[meshIndex]?.diagram) return meshIndex;
    const bars = (data.meshResults as FemMeshResult[]).findIndex((m) => m.rings);
    return bars === -1 ? meshIndex : bars;
};

// The coefficients of the modes: those of the messages, if they are of this model (its number of modes)
export const modalValuesOf = (state: { resultFieldModalValues?: Record<string, unknown> } | undefined, mesh: FemMeshResult, field: string): number[] => {
    const values = mesh.resultFields[field];
    const got = state?.resultFieldModalValues?.[field];
    return Array.isArray(got) && got.length === values.numberOfModes ? got : values.defaultModalValues;
};

// the value of a field at each vertex, with its modes combined
const combined = (mesh: FemMeshResult, field: string, coefs: number[]): Float32Array => {
    const index = mesh.elemConnectivities.array;
    const values = mesh.resultFields[field];
    const onNodes = values.resultLocation === "OnNodes";
    const out = new Float32Array(index.length);
    for (let k = 0; k < values.numberOfModes; k++) {
        const c = coefs[k];
        if (!c) continue;
        const list = values.modalValues[`${field}__${k + 1}`].array;
        for (let i = 0; i < out.length; i++) out[i] += c * list[onNodes ? index[i] - 1 : i];
    }
    return out;
};

// the thickness of a bar drawn as a line, as a part of the size of the mesh
const LINE_RADIUS = 0.0015;

// shrinks each section towards its centre, where the deformation has left it
const shrinkRings = (positions: Float32Array, mesh: FemMeshResult) => {
    const index = mesh.elemConnectivities.array;
    const rings = mesh.rings as ArrayLike<number>;
    const seen = new Uint8Array(rings.length);
    const centres = new Map<number, number[]>(); // x, y, z, points
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < index.length; i++) {
        const point = index[i] - 1;
        if (seen[point]) continue;
        seen[point] = 1;
        const c = centres.get(rings[point]) ?? [0, 0, 0, 0];
        for (let a = 0; a < 3; a++) {
            const x = positions[3 * i + a];
            c[a] += x;
            low[a] = Math.min(low[a], x);
            high[a] = Math.max(high[a], x);
        }
        c[3]++;
        centres.set(rings[point], c);
    }
    centres.forEach((c) => {
        for (let a = 0; a < 3; a++) c[a] /= c[3];
    });
    const target = LINE_RADIUS * Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
    for (let i = 0; i < index.length; i++) {
        const c = centres.get(rings[index[i] - 1])!;
        const d = [0, 1, 2].map((a) => positions[3 * i + a] - c[a]);
        const r = Math.hypot(d[0], d[1], d[2]);
        const factor = r > target ? target / r : 1;
        for (let a = 0; a < 3; a++) positions[3 * i + a] = c[a] + factor * d[a];
    }
};

export interface FemDrawing {
    positions: Float32Array;
    // the value at each vertex of the result shown (null: the mesh does not show it)
    values: Float32Array | null;
}

// The vertices of a mesh, and the values it shows. `original` are the vertices of the file.
export const drawFemMesh = (
    data: FemResultData,
    meshIndex: number,
    original: Float32Array,
    state: { resultFieldModalValues?: Record<string, unknown> } | undefined,
    result: string,
    // 0: not deformed
    deformationScale: number,
): FemDrawing => {
    const mesh = data.meshResults[meshIndex];
    const positions = new Float32Array(mesh.positions ?? original);
    const role = femRole(data, meshIndex, result);
    // a strip that is not shown is flat: it is not seen, nor found with the mouse
    if (role === "hidden") return { positions, values: null };
    const index = mesh.elemConnectivities.array;
    const deformation = data.metadata.deformationFields ?? [];
    if (deformationScale !== 0 && deformation.length === 3) {
        // the second field moves z, and the third y (pipelines fem/FORMAT.md, "Axes")
        [0, 2, 1].forEach((axis, f) => {
            const moved = combined(mesh, deformation[f], modalValuesOf(state, mesh, deformation[f]));
            for (let i = 0; i < moved.length; i++) positions[3 * i + axis] += deformationScale * moved[i];
        });
    }
    if (role === "line") shrinkRings(positions, mesh);
    if (role !== "coloured" && role !== "diagram") return { positions, values: null };
    const values = combined(mesh, result, modalValuesOf(state, mesh, result));
    if (role === "diagram") {
        const { offsets } = mesh.diagram!;
        for (let i = 0; i < index.length; i++) {
            for (let a = 0; a < 3; a++) positions[3 * i + a] += values[i] * offsets[3 * (index[i] - 1) + a];
        }
    }
    return { positions, values };
};

export const rangeOf = (values: Float32Array): [number, number] => {
    let low = Infinity;
    let high = -Infinity;
    for (let i = 0; i < values.length; i++) {
        low = Math.min(low, values[i]);
        high = Math.max(high, values[i]);
    }
    return [low, high];
};
