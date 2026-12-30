// What is drawn of each mesh of a FEM model, and how, for the meshes that pipelines (fem/viewer.go) marks in the results:
// the strips of the internal force diagrams ("diagram"), which are only seen when their force is the result shown, and
// the bars ("rings": the section of each point), whose section is then shrunk to a line and has no colours.

import * as THREE from "three";
import { componentsOf, derivedValues, type FemDerived, type FemMix } from "./femContent";
import type { FemSet } from "./femSet";

export const NONE_RESULT = "None result";

export interface FemDiagram {
    field: string;
    offsets: ArrayLike<number>;
    // length per unit of force
    scale?: number;
    // given by the script
    fixed?: boolean;
}

export interface FemMeshResult {
    name: string;
    elemConnectivities: { array: ArrayLike<number> };
    resultFields: Record<
        string,
        { numberOfModes: number; defaultModalValues: number[]; resultLocation: string; modalValues: Record<string, { array: ArrayLike<number> }> }
    >;
    rings?: ArrayLike<number>;
    diagram?: FemDiagram;
    // the loads or the supports (pipelines fem/viewer_symbols.go): drawn with their own colour, without results
    symbols?: string;
    // of the symbols: what each is ("Fz = −15 kN"), and of each point 1 + its label (0 none)
    labels?: string[];
    labelOf?: ArrayLike<number>;
    // shells: the local x of each element (a triangle each, in order), in the axes of the glTF
    localX?: ArrayLike<number>;
    // frames: the local axes of each bar at one of its sections: section, x (3), y (3), as long as they are drawn
    barAxes?: ArrayLike<number>;
    // bars: the points of their ends cut at a joint, moved back to their station (to the node) when the bars are
    // lines: point (from 0), x, y, z
    axisShift?: ArrayLike<number>;
    // which edges of the triangles are lines of the mesh, and not only cuts of a quadrilateral (pipelines fem/viewer.go):
    // of each triangle 1 (first to second vertex) + 2 (second to third) + 4 (third to first), in digits that repeat along
    // the mesh; none: all
    edges?: string;
    // of the symbols: how far each point was moved to the surface of the solids of the bars (x, y, z of each point);
    // moved back, to the axis, when the bars are lines
    lifts?: ArrayLike<number>;
    // the vertices, when a message brought them (femUpdate.ts)
    positions?: Float32Array;
    // the results came in a message without its geometry (femUpdate.ts), or come from a set of Parquet files (femSet.ts):
    // the geometry is that of the file, drawn in the page too
    live?: true;
    // of the symbols: the states they are drawn with (none: always)
    of?: string[];
}

// the state of a mesh: the coefficients of the modes of each result or, for a set of Parquet files, those of its states
// and steps
export interface FemMeshState {
    resultFieldModalValues?: Record<string, unknown>;
    femMix?: FemMix;
}

// How a result is drawn with arrows, and the results that give their components: a force or a moment at each node (x, y,
// z in the axes of the model), or a principal force or moment of the shells at each element (xx, yy, xy in its local axes)
export interface FemVector {
    kind: "force" | "moment" | "principalMax" | "principalMin";
    of: Record<string, string>;
}

export interface FemResultField {
    resultName: string;
    units: string;
    minValue: number;
    maxValue: number;
    derived?: FemDerived;
    vector?: FemVector;
    // its sign matters: its colours go from blue (negative) through white (zero) to red
    diverging?: boolean;
    // only a component of others: not offered
    hidden?: boolean;
}

export interface FemResultData {
    metadata: { resultFields: FemResultField[]; deformationFields?: string[]; deformationSigns?: number[]; axes?: number[][]; model?: unknown; animation?: unknown; states?: { id: number; name: string }[] };
    meshResults: FemMeshResult[];
    // the Parquet files that the values come from (none: they are in meshResults)
    set?: FemSet;
}

// whether some data are FEM results (not, e.g., the JSON of an error of the server)
export const isFemResultData = (data: any): data is FemResultData => Array.isArray(data?.metadata?.resultFields) && Array.isArray(data?.meshResults);

// The results of a JSON, or of a message, with the values of those that are calculated from others (derived), which it
// does not have. Each of its modes is shown by itself (a static result, the frames of an animation), so each gives its
// own values, when they are first needed. With states that are added up (metadata.states) that is not so: only the sets of
// Parquet files give them, and they are left out
export const withDerived = (data: any): any => {
    if (!isFemResultData(data) || data.set || !data.metadata.resultFields.some((f) => f.derived)) return data;
    const { resultFields, states } = data.metadata;
    if (Array.isArray(states) && states.length > 0) return { ...data, metadata: { ...data.metadata, resultFields: resultFields.filter((f) => !f.derived) } };
    const given = new Set<string>();
    const meshResults = data.meshResults.map((mesh): FemMeshResult => {
        const own = { ...mesh.resultFields };
        for (const { resultName, derived } of resultFields) {
            if (!derived) continue;
            const parts = componentsOf({ name: resultName, derived }).map((name) => mesh.resultFields[name]);
            const [first] = parts;
            if (!first || parts.some((p) => !p || p.resultLocation !== first.resultLocation || p.numberOfModes !== first.numberOfModes)) continue;
            given.add(resultName);
            const modalValues: Record<string, { array: ArrayLike<number> }> = {};
            for (let k = 1; k <= first.numberOfModes; k++) {
                let made: Float32Array | null = null;
                const values = (name: string) => mesh.resultFields[name]?.modalValues[`${name}__${k}`]?.array ?? null;
                modalValues[`${resultName}__${k}`] = {
                    get array() {
                        const n = Math.max(0, ...componentsOf({ name: resultName, derived }).map((name) => values(name)?.length ?? 0));
                        return (made ??= derivedValues(derived, n, values) ?? new Float32Array(n));
                    },
                };
            }
            own[resultName] = { ...first, modalValues };
        }
        return { ...mesh, resultFields: own };
    });
    return { ...data, metadata: { ...data.metadata, resultFields: resultFields.filter((f) => !f.derived || given.has(f.resultName)) }, meshResults };
};

// the names of the results that may be chosen: not the components that only serve to calculate others
export const resultNamesOf = (data: any): string[] =>
    ((data?.metadata?.resultFields ?? []) as FemResultField[]).filter((f) => !f.hidden).map((f) => f.resultName);

// The results offered to the user: not those that only move the mesh (Deform_Y = −Disp_Y, of the models of go.fem
// saved before deformationSigns, which the Deformation switch already shows)
export const listedResults = (names: string[]): string[] => names.filter((name) => !name.startsWith("Deform_"));

// The sign by which each deformation field moves the mesh (fem_go_lib fem/FORMAT.md, "Axes": go.fem gives Disp_Y,
// which moves the +Z of the glTF the other way); +1 when the results do not tell (those of GiD, and older ones)
export const deformationSignsOf = (data: any): number[] => {
    const signs = data?.metadata?.deformationSigns;
    return Array.isArray(signs) && signs.length === 3 && signs.every((s) => s === 1 || s === -1) ? signs : [1, 1, 1];
};

// Where the x, y and z of the FEM model point to in the scene (fem_go_lib fem/FORMAT.md, "Axes"): its results, supports
// and loads are named by them, and the viewer draws its axes there. The results saved before metadata.axes, and those of
// GiD: where each displacement moves the mesh. null: not known (the axes are those of the glTF)
export const modelAxesOf = (data: any): number[][] | null => {
    const axes = data?.metadata?.axes;
    const unit = (a: unknown) => Array.isArray(a) && a.length === 3 && a.filter((x) => x === 0).length === 2 && a.some((x) => Math.abs(x) === 1);
    if (Array.isArray(axes) && axes.length === 3 && axes.every(unit)) return axes;
    const fields = data?.metadata?.deformationFields;
    if (!Array.isArray(fields) || fields.length !== 3) return null;
    const signs = deformationSignsOf(data);
    const out: number[][] = [];
    // the first field moves the x of the scene, the second its z and the third its y
    [0, 2, 1].forEach((axis, f) => {
        const [, kind, letter] = /^(Disp|Deform)_([XYZ])$/.exec(String(fields[f])) ?? [];
        if (!letter) return;
        const direction = [0, 0, 0];
        direction[axis] = kind === "Deform" ? -signs[f] : signs[f]; // Deform_Y = −Disp_Y
        out["XYZ".indexOf(letter)] = direction;
    });
    return [0, 1, 2].every((i) => out[i]) ? out : null;
};

// The present name of a result. The stresses of the solids had the two axes (Stress_XX), those of the shells had no ', those of GiD had the names of its files, and the von Mises
// stress of the shells was that of one face: what is saved in a slide, or what an agent or a script asks for, may have them
const SOLID_STRESS: Record<string, string> = {
    Stress_XX: "Stress_Sx",
    Stress_YY: "Stress_Sy",
    Stress_ZZ: "Stress_Sz",
    Stress_XY: "Stress_Txy",
    Stress_YZ: "Stress_Tyz",
    Stress_XZ: "Stress_Tzx",
};
const presentName = (name: string): string => {
    if (SOLID_STRESS[name]) return SOLID_STRESS[name];
    if (name === "Displacements") return "Disp_Magnitude";
    if (name === "Shell_Von_Mises" || name === "Von_mises") return "Shell_Top_Von_Mises";
    const force = /^(?:Shell_)?([NMQ])(x|y|xy)('?)$/.exec(name);
    // (Mx, My without the ' are those of the bars)
    return force && (name.startsWith("Shell_") || force[3]) ? `Shell_${force[1]}${force[2]}'` : name;
};
// The result of a list that a name is of, whatever the names of its time; undefined: none
export const resultIn = (names: string[], result: string | undefined): string | undefined => {
    if (!result) return undefined;
    if (names.includes(result)) return result;
    const present = presentName(result);
    return names.find((name) => presentName(name) === present);
};

// The result chosen, if the model shown has it: the choice outlives the model (another slide, another model)
export const availableResult = (data: any, result: string | undefined): string =>
    (isFemResultData(data) && resultIn(data.metadata.resultFields.map((f) => f.resultName), result)) || NONE_RESULT;

// how a result is drawn with arrows (undefined: it is not)
export const vectorOf = (data: any, result: string): FemVector | undefined => {
    const vector = data?.metadata?.resultFields?.find((f: FemResultField) => f.resultName === result)?.vector;
    return vector?.of && typeof vector.kind === "string" ? vector : undefined;
};
const isNodalVector = (data: any, result: string) => ["force", "moment"].includes(vectorOf(data, result)?.kind ?? "");
// the results that are the reactions, given as vectors (GiD): their forces or their moments
export const reactionFields = (data: any, kind: "reactions" | "reaction_moments"): string[] =>
    resultNamesOf(data).filter((name) => vectorOf(data, name)?.kind === (kind === "reactions" ? "force" : "moment"));

const isDiagramField = (data: any, field: string) => isFemResultData(data) && data.meshResults.some((m) => m.diagram?.field === field);

// coloured: with the colours of the result; plain: without; line: bars as thin lines; diagram: a strip; hidden: a
// strip of another result
export type FemRole = "coloured" | "plain" | "line" | "diagram" | "hidden";

// the results that the bars have as zeros (fem_go_lib fem/FORMAT.md §11, Fields): those of the shells (Shell_Mx',
// Shell_Top_Von_Mises…), of the 2D solids and of their surfaces
const notOfBars = (field: string) => field.startsWith("Shell_") || /^(Stress_|Von_Mises$|Load_Pressure$|Heat_Flux_[XYZ]$)/.test(field);

// (solidBars: without a result the bars are the solids of their sections too, without colours)
export const femRole = (data: any, meshIndex: number, result: string, solidBars = false): FemRole => {
    const mesh = data?.meshResults?.[meshIndex] as FemMeshResult | undefined;
    if (mesh?.diagram) return mesh.diagram.field === result ? "diagram" : "hidden";
    if (!mesh || mesh.symbols) return "plain";
    // The bars are solids of their sections only with the colours of a result of their own (Disp_Z, Temperature…);
    // otherwise thin lines, so that they hide neither the scene under the FEM model nor the shells they hold, nor
    // their diagrams
    // (in the results of GiD each mesh only has its own: the stresses of the solids are not of the shells next to them)
    const without = !!data.set && !mesh.resultFields?.[result];
    if (mesh.rings && solidBars && result === NONE_RESULT) return "plain";
    if (mesh.rings) return without || result === NONE_RESULT || isDiagramField(data, result) || notOfBars(result) || isNodalVector(data, result) ? "line" : "coloured";
    // (the reactions are only arrows: FemVectors.tsx)
    if (without || result === NONE_RESULT || isDiagramField(data, result) || isNodalVector(data, result)) return "plain";
    return "coloured";
};

// the meshes drawn here, and not in the workers (which only know the colours and the deformation of a fixed mesh)
export const isDrawnInPage = (mesh: FemMeshResult | null | undefined): boolean =>
    !!(mesh && (mesh.rings || mesh.diagram || mesh.positions || mesh.live || mesh.symbols));

// the meshes of the loads and the supports
export const isSymbols = (data: any, meshIndex: number): boolean => !!data?.meshResults?.[meshIndex]?.symbols;
export const hasSymbols = (data: any): boolean =>
    isFemResultData(data) && data.meshResults.some((m) => m.symbols === "loads" || m.symbols === "supports");
// the reactions of a static result (pipelines fem), their forces (green arrows) or their moments (purple arcs): a mesh
// with some symbol
// (those of GiD are results, drawn as arrows too)
export const hasReactions = (data: any, kind: "reactions" | "reaction_moments" = "reactions"): boolean =>
    isFemResultData(data) && (data.meshResults.some((m) => m.symbols === kind && (m.labels?.length ?? 0) > 0) || reactionFields(data, kind).length > 0);
// a mesh of shells, whose local axes can be drawn
export const hasLocalAxes = (data: any, meshIndex: number): boolean =>
    (data?.meshResults?.[meshIndex]?.localX?.length ?? 0) > 0 ||
    ((data?.meshResults?.[meshIndex]?.barAxes?.length ?? 0) > 0 && !!data?.meshResults?.[meshIndex]?.rings);

// whether some bars are drawn as lines with one of the results chosen (the whole model's, or a collection's): then the
// loads and the supports are seen by themselves
export const barsAreLines = (data: any, results: (string | undefined)[]): boolean =>
    isFemResultData(data) &&
    results.some((result) => {
        const chosen = availableResult(data, result);
        return data.meshResults.some((_, i) => femRole(data, i, chosen) === "line");
    });

// the names of the strips, the loads and the supports: they are not objects for the user
export const diagramNames = (data: any): Set<string> =>
    new Set(isFemResultData(data) ? data.meshResults.filter((m) => m.diagram || m.symbols).map((m) => m.name) : []);

// the mesh whose options (visibility, opacity, deformation, result) a strip follows
export const ownerIndex = (data: any, meshIndex: number): number => {
    // the loads and the supports follow the first mesh of the structure
    if (data?.meshResults?.[meshIndex]?.symbols) {
        const first = (data.meshResults as FemMeshResult[]).findIndex((m) => !m.diagram && !m.symbols);
        return first === -1 ? meshIndex : first;
    }
    if (!data?.meshResults?.[meshIndex]?.diagram) return meshIndex;
    const meshes = data.meshResults as FemMeshResult[];
    // ("_Mz-steel_beams": in the results of GiD, each mesh of bars has its own strips; fem_go_lib results/gidDraw.go)
    const [, of] = /^_[A-Za-z]+-(.*)$/.exec(meshes[meshIndex].name ?? "") ?? [];
    const own = of === undefined ? -1 : meshes.findIndex((m) => m.rings && (m.name ?? "").replace(/[^A-Za-z0-9-]+/g, "_") === of);
    const bars = own !== -1 ? own : meshes.findIndex((m) => m.rings);
    return bars === -1 ? meshIndex : bars;
};

// The coefficients of the modes: those of the messages, if they are of this model (its number of modes)
export const modalValuesOf = (state: FemMeshState | undefined, mesh: FemMeshResult, field: string): number[] => {
    const values = mesh?.resultFields?.[field];
    // a field this mesh does not have (results of another model): nothing
    if (!values) return [];
    const got = state?.resultFieldModalValues?.[field];
    return Array.isArray(got) && got.length === values.numberOfModes ? got : values.defaultModalValues;
};

const out0 = (n: number) => new Float32Array(n);
// the value of a field at each vertex, with its modes combined
const combined = (mesh: FemMeshResult, field: string, coefs: number[]): Float32Array => {
    const index = mesh.elemConnectivities.array;
    const values = mesh.resultFields[field];
    if (!values) return out0(index.length);
    const onNodes = values.resultLocation === "OnNodes";
    const out = new Float32Array(index.length);
    for (let k = 0; k < values.numberOfModes; k++) {
        const c = coefs[k];
        if (!c) continue;
        const list = values.modalValues[`${field}__${k + 1}`]?.array;
        if (!list) continue;
        for (let i = 0; i < out.length; i++) out[i] += c * list[onNodes ? index[i] - 1 : i];
    }
    return out;
};

// the value of a field at each vertex of a mesh; null: a set that does not have it, or not yet
export const valuesOf = (data: FemResultData, meshIndex: number, field: string, state: FemMeshState | undefined): Float32Array | null => {
    const mesh = data.meshResults[meshIndex];
    if (data.set) return data.set.vertexValues(meshIndex, mesh.elemConnectivities.array, field, state?.femMix ?? data.set.mix);
    return combined(mesh, field, modalValuesOf(state, mesh, field));
};

// The symbols of some loads are only drawn when one of their states acts
export const symbolsAct = (data: any, meshIndex: number, mix: FemMix | undefined, state?: FemMeshState): boolean => {
    const mesh: FemMeshResult | undefined = data?.meshResults?.[meshIndex];
    const of = mesh?.of;
    const set: FemSet | undefined = data?.set;
    if (!mesh || !of?.length) return true;
    if (!set) {
        // (the coefficients of the displacements, which every mesh has)
        const states = (data as FemResultData).metadata.states;
        const field = (data as FemResultData).metadata.deformationFields?.[0];
        if (!Array.isArray(states) || !field) return true;
        const coefs = modalValuesOf(state, mesh, field);
        return states.some((s) => of.includes(s.name) && !!coefs[s.id - 1]);
    }
    const acting = (mix ?? set.mix).states;
    return set.manifest.states.some((s) => of.includes(s.name) && acting.has(s.id));
};

// The value of the result at each vertex of a coloured mesh (its modes combined), which the pointer shows; null when
// the mesh is not coloured by it
export const femVertexValues = (
    data: FemResultData,
    meshIndex: number,
    state: FemMeshState | undefined,
    result: string,
): Float32Array | null => {
    const mesh = data?.meshResults?.[meshIndex];
    if (!mesh?.elemConnectivities || !mesh.resultFields?.[result] || femRole(data, meshIndex, result) !== "coloured") return null;
    return valuesOf(data, meshIndex, result, state);
};

// the units of a result
export const femResultUnits = (data: any, result: string): string =>
    data?.metadata?.resultFields?.find((f: { resultName: string }) => f.resultName === result)?.units ?? "";

// the radius of a bar drawn as a line, in % of the size of the mesh: what each model has if its settings do not change it
export const DEFAULT_BAR_SIZE = 0.4;
export const MIN_BAR_SIZE = 0.01;
export const MAX_BAR_SIZE = 2;
// the size of the diagrams, as a power of ten: 0 is that of the model
export const MAX_DIAGRAM_SCALE = 2;

// What an editor saved in the 3D Model panel of the slide, for everyone
export interface FemSizes {
    femBarSize?: number;
    femDiagramScale?: number;
}
const within = (value: unknown, low: number, high: number): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : undefined;
// The size of the model of a scope: the one chosen in this session, the one saved in its slide, or the default
export const barSizeOf = (sizes: Record<string, number> | undefined, scope: string | undefined, saved?: FemSizes): number =>
    within(scope && sizes?.[scope], MIN_BAR_SIZE, MAX_BAR_SIZE) ?? within(saved?.femBarSize, MIN_BAR_SIZE, MAX_BAR_SIZE) ?? DEFAULT_BAR_SIZE;
export const diagramScaleOf = (scales: Record<string, number> | undefined, scope: string | undefined, saved?: FemSizes): number =>
    within(scope && scales?.[scope], -MAX_DIAGRAM_SCALE, MAX_DIAGRAM_SCALE) ?? within(saved?.femDiagramScale, -MAX_DIAGRAM_SCALE, MAX_DIAGRAM_SCALE) ?? 0;

// The AI agent does not know the scopes: its sizes are for the model "shown"
export const resolveShown = (sizes: Record<string, number> | undefined, scope: string | undefined): Record<string, number> | null => {
    if (!sizes || sizes.shown === undefined) return null;
    const { shown, ...rest } = sizes;
    return scope ? { ...rest, [scope]: shown } : rest;
};
// a model with bars, which are lines unless a result of their own is shown
export const hasBars = (data: any): boolean => isFemResultData(data) && data.meshResults.some((m) => m.rings);
// a model with bars that become lines
export const hasDiagrams = (data: any): boolean =>
    isFemResultData(data) && data.meshResults.some((m) => m.diagram) && data.meshResults.some((m) => m.rings);
// whether some diagram is drawn with one of the results chosen (the whole model's, or a collection's): its scale
// changes nothing otherwise
export const diagramShown = (data: any, results: (string | undefined)[]): boolean =>
    isFemResultData(data) &&
    results.some((result) => {
        const chosen = availableResult(data, result);
        return data.meshResults.some((_, i) => femRole(data, i, chosen) === "diagram");
    });

// The bars of a model that does not move (heat, electricity) drawn as solids: their section is only an area, often
// too thin to be seen, so they are never thinner than as lines
export const widensBars = (data: any, meshIndex: number, result: string, solidBars = false): boolean =>
    !!data?.meshResults?.[meshIndex]?.rings && !(data.metadata?.deformationFields?.length > 0) && femRole(data, meshIndex, result, solidBars) !== "line";

// Shrinks each section towards its centre, where the deformation has left it, or (widen) makes wider the thinner ones
const shrinkRings = (positions: Float32Array, mesh: FemMeshResult, size: number, widen = false) => {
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
    const diagonal = Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
    const target = (size / 100) * diagonal;
    const ends = widen ? new Map<number, number[]>() : endsAtBlocks(positions, index, rings, centres, diagonal);
    for (let i = 0; i < index.length; i++) {
        const ring = rings[index[i] - 1];
        const c = centres.get(ring)!;
        const to = ends.get(ring) ?? c;
        const d = [0, 1, 2].map((a) => positions[3 * i + a] - c[a]);
        const r = Math.hypot(d[0], d[1], d[2]);
        const factor = (widen ? r > 0 && r < target : r > target) ? target / r : 1;
        for (let a = 0; a < 3; a++) positions[3 * i + a] = to[a] + factor * d[a];
    }
};

// The ends of the bars that are cut before a joint of three or more bars (pipelines fem/joints.go: they end in its
// block, a box centred at the node): as lines they reach the node, the centre of the block. A block is a section that
// shares no triangle with another; the end of a bar, one that shares them with only one. Each end goes to the centre
// of the nearest block in front of it that it ends in (within the size of the block).
const endsAtBlocks = (positions: Float32Array, index: ArrayLike<number>, rings: ArrayLike<number>, centres: Map<number, number[]>, diagonal: number) => {
    const next = new Map<number, Set<number>>();
    const link = (a: number, b: number) => {
        if (a === b) return;
        (next.get(a) ?? next.set(a, new Set()).get(a)!).add(b);
        (next.get(b) ?? next.set(b, new Set()).get(b)!).add(a);
    };
    for (let t = 0; t + 2 < index.length; t += 3) {
        const [a, b, c] = [rings[index[t] - 1], rings[index[t + 1] - 1], rings[index[t + 2] - 1]];
        link(a, b);
        link(b, c);
        link(a, c);
    }
    // the centre of each block, and how far its corners are: an end goes no farther (the end of a bar of several
    // elements in a row does not go to the block at the end of the row)
    const radius = new Map<number, number>();
    for (let i = 0; i < index.length; i++) {
        const ring = rings[index[i] - 1];
        if (next.has(ring)) continue;
        const c = centres.get(ring)!;
        const r = Math.hypot(positions[3 * i] - c[0], positions[3 * i + 1] - c[1], positions[3 * i + 2] - c[2]);
        radius.set(ring, Math.max(radius.get(ring) ?? 0, r));
    }
    const blocks: { c: number[]; r: number }[] = [];
    radius.forEach((r, ring) => blocks.push({ c: centres.get(ring)!, r }));
    const out = new Map<number, number[]>();
    if (blocks.length === 0) return out;
    const tolerance = 1e-4 * diagonal;
    next.forEach((others, ring) => {
        if (others.size !== 1) return;
        const c = centres.get(ring)!;
        const from = centres.get([...others][0])!;
        const u = [0, 1, 2].map((a) => c[a] - from[a]);
        const length = Math.hypot(u[0], u[1], u[2]);
        if (length === 0) return;
        let best: number[] | undefined;
        let nearest = Infinity;
        for (const { c: b, r } of blocks) {
            const d = [0, 1, 2].map((a) => b[a] - c[a]);
            const along = (d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) / length;
            const off = Math.hypot(d[0] - (along * u[0]) / length, d[1] - (along * u[1]) / length, d[2] - (along * u[2]) / length);
            if (along > 0 && along <= r + tolerance && off <= r + tolerance && along < nearest) {
                nearest = along;
                best = b;
            }
        }
        if (best) out.set(ring, best);
    });
    return out;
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
    state: FemMeshState | undefined,
    result: string,
    // 0: not deformed
    deformationScale: number,
    barSize = DEFAULT_BAR_SIZE,
    diagramFactor = 1,
    // the bars are drawn as lines (the loads and the supports, which show no result, do not know it by theirs)
    barsLines = barsAreLines(data, [result]),
    // the bars without a result, as the solids of their sections
    solidBars = false,
): FemDrawing => {
    const mesh = data.meshResults[meshIndex];
    // (results of another model: the mesh as it is in the file)
    if (!mesh?.elemConnectivities) return { positions: new Float32Array(original), values: null };
    const positions = new Float32Array(mesh.positions ?? original);
    const role = femRole(data, meshIndex, result, solidBars);
    // a strip that is not shown is flat: it is not seen, nor found with the mouse
    if (role === "hidden") return { positions, values: null };
    const index = mesh.elemConnectivities.array;
    // the loads and the supports on the axis of the bars when these are lines (on the surface of their solids if not)
    const lifts = mesh.lifts;
    if (mesh.symbols && lifts && lifts.length > 0 && barsLines) {
        for (let i = 0; i < index.length; i++) {
            for (let a = 0; a < 3; a++) positions[3 * i + a] -= lifts[3 * (index[i] - 1) + a] ?? 0;
        }
    }
    // the bars as lines reach the nodes: the ends cut at a joint go back to their station
    const shift = mesh.axisShift;
    if (role === "line" && shift && shift.length > 0) {
        const back = new Map<number, number>();
        for (let k = 0; 4 * k + 3 < shift.length; k++) back.set(shift[4 * k], 4 * k);
        for (let i = 0; i < index.length; i++) {
            const at = back.get(index[i] - 1);
            if (at === undefined) continue;
            for (let a = 0; a < 3; a++) positions[3 * i + a] += shift[at + 1 + a];
        }
    }
    const deformation = data.metadata.deformationFields ?? [];
    if (deformationScale !== 0 && deformation.length === 3) {
        // the second field moves z, and the third y (fem_go_lib fem/FORMAT.md, "Axes"), each by its sign
        const signs = deformationSignsOf(data);
        [0, 2, 1].forEach((axis, f) => {
            const moved = valuesOf(data, meshIndex, deformation[f], state);
            if (!moved) return;
            const scale = signs[f] * deformationScale;
            // (NaN: a point without a value is not moved)
            for (let i = 0; i < moved.length; i++) positions[3 * i + axis] += scale * moved[i] || 0;
        });
    }
    if (role === "line") shrinkRings(positions, mesh, barSize);
    else if (widensBars(data, meshIndex, result, solidBars)) shrinkRings(positions, mesh, barSize, true);
    if (role !== "coloured" && role !== "diagram") return { positions, values: null };
    const values = valuesOf(data, meshIndex, result, state);
    if (role === "diagram" && values) {
        const { offsets, scale = 1 } = mesh.diagram!;
        const size = scale * diagramFactor;
        for (let i = 0; i < index.length; i++) {
            for (let a = 0; a < 3; a++) positions[3 * i + a] += size * values[i] * offsets[3 * (index[i] - 1) + a] || 0;
        }
    }
    return { positions, values };
};

// The vertices at the two ends of each line of a mesh, each line once
const linesOf = new WeakMap<FemMeshResult, Uint32Array>();
const meshLines = (mesh: FemMeshResult): Uint32Array => {
    const kept = linesOf.get(mesh);
    if (kept) return kept;
    const index = mesh.elemConnectivities.array;
    const { edges } = mesh;
    let points = 0;
    for (let i = 0; i < index.length; i++) points = Math.max(points, index[i]);
    const seen = new Set<number>();
    const out: number[] = [];
    for (let t = 0; 3 * t + 2 < index.length; t++) {
        const drawn = edges ? Number(edges[t % edges.length]) : 7;
        for (let k = 0; k < 3; k++) {
            if (!((drawn >> k) & 1)) continue;
            const i = 3 * t + k;
            const j = 3 * t + ((k + 1) % 3);
            const key = Math.min(index[i], index[j]) * (points + 1) + Math.max(index[i], index[j]);
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(i, j);
        }
    }
    const lines = Uint32Array.from(out);
    linesOf.set(mesh, lines);
    return lines;
};

// The lines of "Show mesh": the edges of the elements, where the vertices of the mesh are now. A mesh without results
// shows those of its triangles
export const femWireframe = (geometry: THREE.BufferGeometry, mesh: FemMeshResult | null | undefined): THREE.BufferGeometry => {
    const position = geometry.getAttribute("position");
    if (!mesh?.elemConnectivities || mesh.elemConnectivities.array.length !== position.count || geometry.index) return new THREE.WireframeGeometry(geometry);
    const lines = meshLines(mesh);
    const from = position.array;
    const to = new Float32Array(3 * lines.length);
    for (let i = 0; i < lines.length; i++) for (let a = 0; a < 3; a++) to[3 * i + a] = from[3 * lines[i] + a];
    const out = new THREE.BufferGeometry();
    out.setAttribute("position", new THREE.BufferAttribute(to, 3));
    return out;
};

// The spin of a body that turns (the load spin of go.fem): a point of its axis, its direction and rad/s, in the axes of
// the glTF
export interface FemSpin {
    at: number[];
    axis: number[];
    speed: number;
}
export const femSpinOf = (data: any): FemSpin | null => {
    const spin = data?.metadata?.spin;
    const vector = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x));
    return spin && vector(spin.at) && vector(spin.axis) && Number.isFinite(spin.speed) && spin.speed !== 0 ? spin : null;
};
// A turn in the viewer takes a few seconds, whatever its real one takes: at thousands of rpm nothing would be seen
export const SPIN_SECONDS_PER_TURN = 8;
// The turn at a time (s) about the axis, in the frame that the mesh is placed in by its own matrix
export const femSpinMatrix = (spin: FemSpin, seconds: number, placement: THREE.Matrix4): THREE.Matrix4 => {
    const axis = new THREE.Vector3(...(spin.axis as [number, number, number])).normalize();
    const at = new THREE.Vector3(...(spin.at as [number, number, number]));
    const angle = (Math.sign(spin.speed) * ((seconds % SPIN_SECONDS_PER_TURN) * 2 * Math.PI)) / SPIN_SECONDS_PER_TURN;
    const turn = new THREE.Matrix4()
        .makeTranslation(at.x, at.y, at.z)
        .multiply(new THREE.Matrix4().makeRotationAxis(axis, angle))
        .multiply(new THREE.Matrix4().makeTranslation(-at.x, -at.y, -at.z));
    return placement.clone().multiply(turn).multiply(placement.clone().invert());
};

export const rangeOf = (values: Float32Array): [number, number] => {
    let low = Infinity;
    let high = -Infinity;
    for (let i = 0; i < values.length; i++) {
        if (Number.isNaN(values[i])) continue; // a point without a value
        low = Math.min(low, values[i]);
        high = Math.max(high, values[i]);
    }
    return [low, high];
};
