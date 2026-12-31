// A whole FEM model in a message (femModelUpdate of dtm2sim; pipelines fem.ViewerUpdate): its geometry, its results and
// its colour scales, which take the place of those of the model shown while the slide is open. The file is not changed.
import { withDerived, type FemMeshResult, type FemResultData } from "./femDisplay";

const bytesOf = (text: string): ArrayBuffer => {
    const binary = atob(text);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out.buffer;
};
const floats = (text: string) => new Float32Array(bytesOf(text));
// the values of a mesh without its geometry: "<n>*" before the base64, each value is that of n in a row
const runs = (text: string): Float32Array => {
    const at = text.indexOf("*");
    if (at < 0) return floats(text);
    const [n, list] = [Number(text.slice(0, at)), floats(text.slice(at + 1))];
    if (!Number.isInteger(n) || n < 1 || n > 1000) throw new Error("wrong runs");
    const out = new Float32Array(n * list.length);
    list.forEach((v, i) => out.fill(v, n * i, n * (i + 1)));
    return out;
};
// uint32, or uint16 when the mesh says so (pipelines fem, ViewerUpdateMesh.Uint16): always read as Uint32Array
const integers = (text: string, small = false) => (small ? Uint32Array.from(new Uint16Array(bytesOf(text))) : new Uint32Array(bytesOf(text)));

// femModelUpdate: "saved" shows again the model saved in the slide, in the place of the one that a message brought
export const SAVED_MODEL = "saved";

// The messages that go back to the saved model bring its values too, which can only be applied once it is shown again: they
// wait for it, only the last one (the others are of a slider that went on). show says whether another model has to go
export const createSavedModelWait = <T>(show: () => boolean, apply: (message: T) => void, wait: number) => {
    let last: { message: T } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drop = () => {
        clearTimeout(timer);
        timer = undefined;
        last = null;
    };
    return {
        // true: it waits; false: the saved model is already the one shown
        hold: (message: T): boolean => {
            if (!show() && timer === undefined) return false;
            last = { message };
            timer ??= setTimeout(() => {
                const next = last;
                drop();
                if (next) apply(next.message);
            }, wait);
            return true;
        },
        // another model comes in its place, or the page is left
        drop,
    };
};

// the update of a message (its text); null when it has none
export const femModelUpdateOf = (message: string): any | null => {
    // most messages have none: they are not parsed twice
    if (!message.includes('"femModelUpdate"')) return null;
    try {
        return JSON.parse(message)?.femModelUpdate ?? null;
    } catch {
        return null;
    }
};

// The scale of a strip: that of the saved model, so that it grows with the loads. A force that the saved model did not
// have takes it from the first update that has it
const firstScales = new WeakMap<FemResultData, Map<number, number>>();
const scaleFor = (base: FemResultData, mesh: number, scale: number): number => {
    const saved = base.meshResults[mesh].diagram?.scale;
    if (saved) return saved;
    const first = firstScales.get(base) ?? new Map<number, number>();
    firstScales.set(base, first);
    if (scale && !first.has(mesh)) first.set(mesh, scale);
    return first.get(mesh) ?? scale;
};

// Whether a model saved by the pipeline can take the place of the one shown without loading it: the same meshes, with the
// same triangles (other loads, materials or sections, not another structure), and diagrams that can be seen with the
// scales of the one shown (with loads ten times larger they would be ten times higher: that model is loaded, with its own)
const MAX_SCALE_CHANGE = 4;
export const fitsModel = (base: FemResultData | null | undefined, update: any): boolean => {
    const data = applyFemModelUpdate(base, update);
    const taken = meshesOf(base, update);
    if (!data || !base || !taken) return false;
    return data.meshResults.every((mesh, m) => {
        const before = base.meshResults[m];
        // (the arrows of the loads change with them)
        if (mesh.symbols) return true;
        if (!mesh.diagram) return mesh.elemConnectivities.array.length === before.elemConnectivities.array.length;
        const [a, b] = [before.diagram?.scale ?? 0, update.meshes[taken[m]].diagram.scale];
        return mesh.diagram.fixed || !a || !b || (a / b <= MAX_SCALE_CHANGE && b / a <= MAX_SCALE_CHANGE);
    });
};

// The model of fem_solver that some results are of (pipelines fem.ShownModel): an object, or null
export const shownFemModel = (data: any): Record<string, unknown> | null => {
    const model = data?.metadata?.model;
    return model && typeof model === "object" && !Array.isArray(model) ? model : null;
};

// The mesh of the update that each mesh of the model shown takes, by name and in order; null when one is not in it (another
// model). The update may have more: a model saved before a newer go.fem added meshes (the reactions) still follows
// the pipeline, without them
const meshesOf = (base: FemResultData | null | undefined, update: any): number[] | null => {
    if (!base?.meshResults || update?.version !== 1 || !Array.isArray(update.meshes)) return null;
    const out: number[] = [];
    let next = 0;
    for (const mesh of base.meshResults) {
        while (next < update.meshes.length && update.meshes[next]?.name !== mesh.name) next++;
        if (next === update.meshes.length) return null;
        out.push(next++);
    }
    return out;
};

// Whether an update is of the model shown (its meshes, by name), without reading its values
export const sameMeshes = (base: FemResultData | null | undefined, update: any): boolean => meshesOf(base, update) !== null;

// The results of the model with those of the update; null when it is of another model (other meshes) or is not valid
export const applyFemModelUpdate = (base: FemResultData | null | undefined, update: any): FemResultData | null => {
    try {
        const taken = meshesOf(base, update);
        if (!base?.meshResults || !taken) return null;
        const modes: number = update.coefs.length;
        const meshResults: FemMeshResult[] = taken.map((k, m) => {
            const mesh = update.meshes[k];
            const small = mesh.uint16 === true;
            // without its geometry (geometry: false): that of the model shown, if it has as many points and vertices
            const same: [number, number] | null = Array.isArray(mesh.same) ? mesh.same : null;
            const points = same ? null : floats(mesh.points);
            const index = same ? Uint32Array.from(base.meshResults[m].elemConnectivities.array) : integers(mesh.index, small);
            const count = points ? points.length / 3 : same![0];
            if (same && index.length !== same[1]) throw new Error("another mesh");
            const labels: string[] | null = Array.isArray(mesh.labels) ? mesh.labels.filter((l: unknown): l is string => typeof l === "string") : null;
            const labelOf = labels && typeof mesh.labelOf === "string" ? integers(mesh.labelOf, small) : null;
            // values of each label (a symbol moves as a whole): to each point, that of its label
            const perLabel = mesh.perLabel === true;
            if (perLabel && (!labels || !labelOf || labelOf.length !== count || labelOf.some((l) => !(l >= 1 && l <= labels.length)))) throw new Error("wrong labels");
            const atPoints = (list: Float32Array): Float32Array => {
                if (!perLabel) return list;
                if (list.length !== labels!.length) throw new Error("wrong values");
                return Float32Array.from(labelOf!, (l) => list[l - 1]);
            };
            const positions = points ? new Float32Array(3 * index.length) : undefined;
            for (let i = 0; i < index.length; i++) {
                if (!(index[i] >= 1 && index[i] <= count)) throw new Error("wrong index");
                if (points && positions) for (let a = 0; a < 3; a++) positions[3 * i + a] = points[3 * (index[i] - 1) + a];
            }
            const resultFields: FemMeshResult["resultFields"] = {};
            update.fields.forEach(({ resultName, derived }: { resultName: string; derived?: unknown }, f: number) => {
                // (calculated from the others: withDerived)
                if (derived) return;
                const lists: (Float32Array | null)[] = mesh.values[f].map((text: string) => (text ? atPoints(runs(text)) : null));
                if (lists.length !== modes) throw new Error("wrong modes");
                const size = lists.find((list) => list)?.length ?? count;
                // per point or per vertex: a mesh has more vertices than points
                if ((size !== count && size !== index.length) || lists.some((list) => list && list.length !== size)) throw new Error("wrong values");
                resultFields[resultName] = {
                    numberOfModes: modes,
                    defaultModalValues: update.coefs,
                    resultLocation: size === count ? "OnNodes" : "OnGaussPoints",
                    modalValues: Object.fromEntries(lists.map((list, k) => [`${resultName}__${k + 1}`, { array: list ?? new Float32Array(size) }])),
                };
            });
            const out: FemMeshResult = { name: mesh.name, elemConnectivities: { array: index }, resultFields, ...(positions ? { positions } : { live: true as const }) };
            if (typeof mesh.symbols === "string" && mesh.symbols) out.symbols = mesh.symbols;
            if (Array.isArray(mesh.of)) out.of = mesh.of;
            if (typeof mesh.localX === "string" && mesh.localX) out.localX = floats(mesh.localX);
            if (typeof mesh.barAxes === "string" && mesh.barAxes) out.barAxes = floats(mesh.barAxes);
            // (without its geometry: the lines of the model shown)
            const edges = same ? base.meshResults[m].edges : mesh.edges;
            if (typeof edges === "string" && /^[0-7]+$/.test(edges)) out.edges = edges;
            if (typeof mesh.axisShift === "string" && mesh.axisShift) out.axisShift = floats(mesh.axisShift);
            if (typeof mesh.lifts === "string" && mesh.lifts) {
                out.lifts = floats(mesh.lifts);
                if (out.lifts.length !== 3 * count) throw new Error("wrong lifts");
            }
            if (labels && labelOf && labelOf.length === count) {
                out.labels = labels;
                out.labelOf = labelOf;
            }
            if (mesh.rings) {
                out.rings = integers(mesh.rings, small);
                if (out.rings.length !== count) throw new Error("wrong rings");
            }
            if (mesh.diagram) {
                const { field, scale, fixed } = mesh.diagram;
                if (!Number.isFinite(scale)) throw new Error("wrong scale");
                out.diagram = { field, fixed, scale: fixed ? scale : scaleFor(base, m, scale), offsets: mesh.diagram.offsets ? floats(mesh.diagram.offsets) : new Float32Array(3 * count) };
                if (out.diagram.offsets.length !== 3 * count) throw new Error("wrong offsets");
            }
            return out;
        });
        // (its model, if it brought one: not that of the file, which is not the one shown any more)
        return withDerived({ metadata: { ...base.metadata, resultFields: update.fields, deformationFields: update.deformationFields, deformationSigns: update.deformationSigns, axes: update.axes, model: update.model, animation: update.animation, spin: update.spin, states: update.states }, meshResults });
    } catch {
        return null;
    }
};
