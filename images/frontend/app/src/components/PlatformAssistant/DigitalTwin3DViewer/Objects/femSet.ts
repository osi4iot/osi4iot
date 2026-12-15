// The FEM results of a set of Parquet files (format 3, docs/formato_resultados_fem.md), as the viewer draws them: the
// meshes at once, and the values as they are needed. Of the states, every column of a result is read together, once:
// another combination only changes coefficients. Of the sequences, the steps shown and the group after them; the groups
// not used for longest are let go when they take too much memory.
//
// It gives the same object as the JSON of results (FemResultData), without values: those come from its `set`.
import type { FemMeshResult, FemResultData } from "./femDisplay";
import { combinationOf, componentsOf, evaluate, FemAxisData, FemCombination, FemContent, FemMix, FemResult, FemTimed, mixOf, mixOfMessage, parametricOf, refusedResult, timedOf } from "./femContent";
import type { FemGiven } from "./femParameters";

type Column = ArrayLike<number | null>;
// Some columns of a file of the set, whole or some of its rows (the last one not included)
export type SetReader = (file: string, columns: string[], rows?: [number, number]) => Promise<Record<string, Column>>;

interface SetFile {
    name: string;
    bytes: number;
}
interface Range {
    first: number;
    last: number;
}
export interface FemManifest extends FemContent {
    format: number;
    path: string;
    fileName: string;
    resultFields: { resultName: string; units?: string; minValue?: number; maxValue?: number; location?: "nodes" | "elements"; linear?: boolean; states?: number[]; derived?: FemResult["derived"] }[];
    deformationFields?: string[];
    meshes: {
        name: string;
        symbols?: string;
        of?: string[];
        numNodes: number;
        numElems: number;
        nodalFields: string[];
        elemFields: string[];
        labels?: string[];
        barAxes?: number[];
        diagram?: { field: string; scale: number; fixed?: boolean };
    }[];
    ranges?: Record<string, Record<string, [number, number]>>;
    files: {
        mesh: SetFile;
        points?: SetFile;
        states: (Range & { nodal?: SetFile; elem?: SetFile })[];
        stepIndex?: SetFile;
        steps: (Range & { nodal?: SetFile; elem?: SetFile; groups: Range[] })[];
        histories: (Range & SetFile)[];
    };
    warnings?: string[];
    [key: string]: unknown;
}

type Kind = "nodal" | "elem";
const KINDS: Kind[] = ["nodal", "elem"];
const STEPS_BYTES = 400 * 1024 * 1024;

// a column as 32-bit floats: a null (a row without a value) is NaN
const floatsOf = (column: Column): Float32Array => {
    if (column instanceof Float32Array) return column;
    const out = new Float32Array(column.length);
    for (let i = 0; i < out.length; i++) out[i] = column[i] ?? NaN;
    return out;
};

export class FemSet {
    readonly manifest: FemManifest;
    // of each history, its axis and the coefficients of its states, by instant; of each step, its value and its name
    private histories = new Map<string, { values: number[]; coefs: [number, number][][] }>();
    private stepValues: number[] = [];
    readonly stepLabels: string[] = [];
    // of each step, the values of the variables that it depends on, in the order of the parameters
    private stepPoints: number[][] = [];
    private results = new Map<string, FemResult>();
    // of each mesh, where its rows begin in a state or a step, and how many they are
    private rows: Record<Kind, { at: number[]; n: number[]; total: number }>;
    // "<result>__<id>": the values of a state (null: they are 0); "<result>@<first step>": those of a group of steps
    private states = new Map<string, Float32Array | null>();
    private groups = new Map<string, Float32Array>();
    private loading = new Map<string, Promise<void>>();
    private failed = new Set<string>();
    private listeners = new Set<() => void>();
    // changes when there are new values
    version = 0;
    // what it shows until the pipeline says otherwise
    readonly mix: FemMix;

    private constructor(
        manifest: FemManifest,
        private read: SetReader,
        stepIndex: Record<string, Column>,
        histories: Record<string, Column>[],
        private onError: (error: unknown) => void,
        private maxBytes = STEPS_BYTES,
    ) {
        this.manifest = manifest;
        for (const f of manifest.resultFields) this.results.set(f.resultName, { name: f.resultName, derived: f.derived, nonlinear: f.linear === false });
        const rowsOf = (kind: Kind) => {
            const n = manifest.meshes.map((m) => (kind === "nodal" ? (m.nodalFields.length ? m.numNodes : 0) : m.elemFields.length ? 3 * m.numElems : 0));
            let total = 0;
            const at = n.map((rows) => (total += rows) - rows);
            return { at, n, total };
        };
        this.rows = { nodal: rowsOf("nodal"), elem: rowsOf("elem") };
        for (let i = 0; i < (stepIndex.step?.length ?? 0); i++) {
            const step = Number(stepIndex.step[i]);
            this.stepValues[step] = Number(stepIndex.value[i] ?? NaN);
            this.stepLabels[step] = String(stepIndex.label[i] ?? "");
            this.stepPoints[step] = (manifest.parameters ?? []).map((p) => Number(stepIndex[`param__${p.name}`]?.[i] ?? NaN));
        }
        for (const h of manifest.histories) this.histories.set(h.name, { values: [], coefs: [] });
        for (const part of histories) {
            for (let i = 0; i < part.history.length; i++) {
                const h = manifest.histories[Number(part.history[i])];
                const kept = this.histories.get(h.name)!;
                kept.values.push(Number(part.value[i]));
                kept.coefs.push(h.states.map((id) => [id, Number(part[`c__${id}`][i] ?? 0)]));
            }
        }
        this.mix = this.mixAt(this.defaultCombination());
    }

    // Reads the meshes and the axes: the values come later (need)
    static async open(manifest: FemManifest, read: SetReader, onError: (error: unknown) => void = () => undefined, maxBytes?: number): Promise<FemResultData> {
        const { mesh, points, stepIndex, histories } = manifest.files;
        const [triangles, drawn, steps, ...coefs] = await Promise.all([
            read(mesh.name, []),
            points ? read(points.name, []) : ({} as Record<string, Column>),
            stepIndex ? read(stepIndex.name, ["step", "value", "label", ...(manifest.parameters ?? []).map((p) => `param__${p.name}`)]) : ({} as Record<string, Column>),
            ...histories.map((h) => read(h.name, [])),
        ]);
        const set = new FemSet(manifest, read, steps, coefs, onError, maxBytes);
        return set.data(triangles, drawn);
    }

    private data(triangles: Record<string, Column>, points: Record<string, Column>): FemResultData {
        const { manifest } = this;
        let [triangle, point] = [0, 0];
        const meshResults = manifest.meshes.map((info, m): FemMeshResult => {
            const index = new Uint32Array(3 * info.numElems);
            const localX = triangles.local_x ? new Float32Array(3 * info.numElems) : null;
            let axes = false;
            const edges: number[] | null = triangles.edges ? [] : null;
            for (let e = 0; e < info.numElems; e++, triangle++) {
                if (triangles.mesh[triangle] !== m) throw new Error(`the mesh ${info.name} is not complete`);
                for (let a = 0; a < 3; a++) index[3 * e + a] = Number(triangles[`node_${a + 1}`][triangle]);
                edges?.push(Number(triangles.edges[triangle]));
                if (!localX || triangles.local_x[triangle] === null) continue;
                axes = true;
                ["x", "y", "z"].forEach((a, i) => (localX[3 * e + i] = Number(triangles[`local_${a}`][triangle])));
            }
            const first = point;
            while (points.mesh && point < points.mesh.length && points.mesh[point] === m) point++;
            const has = (name: string) => {
                for (let i = first; i < point; i++) if (points[name]?.[i] !== null && points[name]?.[i] !== undefined) return true;
                return false;
            };
            const integers = (name: string) => Uint32Array.from({ length: point - first }, (_, i) => Number(points[name][first + i] ?? 0));
            const vectors = (name: string) => Float32Array.from({ length: 3 * (point - first) }, (_, i) => Number(points[`${name}_${"xyz"[i % 3]}`][first + Math.floor(i / 3)] ?? 0));
            const out: FemMeshResult = { name: info.name, elemConnectivities: { array: index }, resultFields: {}, live: true };
            if (info.of) out.of = info.of;
            if (localX && axes) out.localX = localX;
            if (edges?.some((e) => e !== 7)) out.edges = edges.join("");
            if (info.symbols) out.symbols = info.symbols;
            if (info.labels) out.labels = info.labels;
            if (info.barAxes) out.barAxes = info.barAxes;
            if (has("ring")) out.rings = integers("ring");
            if (has("label")) out.labelOf = integers("label");
            if (has("lift_x")) out.lifts = vectors("lift");
            if (has("axis_shift_x")) {
                const shift: number[] = [];
                for (let i = first; i < point; i++) {
                    if (points.axis_shift_x[i] === null) continue;
                    shift.push(i - first, ...["x", "y", "z"].map((a) => Number(points[`axis_shift_${a}`][i])));
                }
                out.axisShift = shift;
            }
            if (info.diagram) out.diagram = { ...info.diagram, offsets: has("offset_x") ? vectors("offset") : new Float32Array(3 * info.numNodes) };
            for (const [name, r] of this.results) {
                const kind = this.kindOf(m, r);
                if (kind) out.resultFields[name] = { numberOfModes: 0, defaultModalValues: [], resultLocation: kind === "nodal" ? "OnNodes" : "OnGaussPoints", modalValues: {} };
            }
            // (the symbols have only displacements, which the results may not list)
            for (const name of manifest.deformationFields ?? []) {
                const kind = this.kindOf(m, { name });
                if (kind) out.resultFields[name] ??= { numberOfModes: 0, defaultModalValues: [], resultLocation: kind === "nodal" ? "OnNodes" : "OnGaussPoints", modalValues: {} };
            }
            return out;
        });
        // the colour scale: that of the file or, without it, what the first combination shows
        const shown = manifest.ranges?.[this.defaultCombination()];
        const resultFields = manifest.resultFields.map((f) => {
            const [low, high] = shown?.[f.resultName] ?? [0, 0];
            return { ...f, units: f.units ?? "", minValue: f.minValue ?? low, maxValue: f.maxValue ?? high };
        });
        return { metadata: { ...manifest, resultFields } as unknown as FemResultData["metadata"], meshResults, set: this };
    }

    // -----------------------------------------------------------------------------------------------------
    // What is shown

    defaultCombination(): string {
        const { defaultCombination, combinations, states, sequences } = this.manifest;
        return defaultCombination || combinations[0]?.name || states[0]?.name || sequences[0]?.name || "";
    }

    readonly axes: FemAxisData = {
        axisValues: (t) => this.axisOf(t),
        historyFrame: (h, frame) => this.histories.get(h.name)!.coefs[frame],
        points: (s) => this.stepPoints.slice(s.first, s.last + 1),
    };

    // what is shown: the combination and the values of the variables, which a message of the pipeline or the animation
    // change apart
    private combination: FemCombination | null = null;
    given: FemGiven = {};

    shownCombination(): FemCombination {
        return this.combination ?? combinationOf(this.manifest, this.defaultCombination());
    }

    // The coefficients of a message: those of its combination, by the names of what it has (none: the one shown), with the
    // values of its variables (none: those shown). null: they are of another model. It throws, and what was shown goes
    // on, when they cannot be given: actions that were not calculated together
    mixOfMessage(values: unknown, parameters?: unknown): FemMix | null {
        const { manifest } = this;
        const given = parameters === undefined ? this.given : parameters;
        if (!given || typeof given !== "object" || Array.isArray(given)) return null;
        let combination: FemCombination | null = null;
        if (values === undefined) {
            if (Object.keys(given).some((name) => !manifest.parameters?.some((p) => p.name === name))) return null;
            combination = this.shownCombination();
        } else {
            const plain = mixOfMessage(manifest, values);
            if (plain) {
                const factors = [...plain.states].map(([id, f]): [string, number] => [manifest.states.find((s) => s.id === id)!.name, f]);
                this.combination = { name: "", factors: Array.isArray(values) ? Object.fromEntries(factors) : (values as Record<string, number>) };
                return plain;
            }
            const moving = [...manifest.histories.filter((h) => h.parameter), ...manifest.sequences.filter((s) => s.axis === "parameters")].map((x) => x.name);
            if (!values || typeof values !== "object" || Array.isArray(values)) return null;
            const known = [...moving, ...manifest.states.map((s) => s.name), ...(manifest.spectra ?? []).map((s) => s.name)];
            const names = Object.keys(values);
            if (!names.some((n) => moving.includes(n)) || !names.every((n) => known.includes(n))) return null;
            combination = { name: "", factors: values as Record<string, number> };
        }
        const mix = mixOf(manifest, combination, undefined, this.axes, given as FemGiven);
        this.combination = combination;
        this.given = given as FemGiven;
        return mix;
    }

    // what is shown with some values of the variables
    mixShown(given: FemGiven): FemMix {
        return this.defaultCombination() ? mixOf(this.manifest, this.shownCombination(), undefined, this.axes, given) : { states: new Map(), steps: new Map() };
    }

    // what moves with the variables in what is shown
    parametric(): FemTimed[] {
        return this.defaultCombination() ? parametricOf(this.manifest, this.shownCombination().factors) : [];
    }

    axisOf(t: FemTimed): number[] {
        return t.history ? this.histories.get(t.history.name)!.values : this.stepValues.slice(t.sequence!.first, t.sequence!.last + 1);
    }

    mixAt(combination: string, at?: { frame: number } | { value: number }): FemMix {
        return combination ? mixOf(this.manifest, combinationOf(this.manifest, combination), at, this.axes, this.given) : { states: new Map(), steps: new Map() };
    }

    timed(combination: string): FemTimed[] {
        return combination ? timedOf(this.manifest, combinationOf(this.manifest, combination).factors) : [];
    }

    // whether the file gives the colour scale of a result: if not, it grows with what is shown (femPlay.ts, widerScales)
    hasScale(result: string): boolean {
        const f = this.manifest.resultFields.find((r) => r.resultName === result);
        return f?.minValue !== undefined && f.maxValue !== undefined;
    }

    // why a result cannot be shown with some coefficients (null: it can)
    problem(result: string, mix: FemMix): string | null {
        const r = this.results.get(result);
        return r ? refusedResult(r, mix) : null;
    }

    // -----------------------------------------------------------------------------------------------------
    // The values

    private resultOf(name: string): FemResult {
        return this.results.get(name) ?? { name };
    }

    // where a mesh has a result: all its components in the same kind of file
    private kindOf(mesh: number, r: FemResult): Kind | null {
        const info = this.manifest.meshes[mesh];
        const names = componentsOf(r);
        if (names.length === 0) return null;
        return KINDS.find((kind) => names.every((n) => (kind === "nodal" ? info.nodalFields : info.elemFields).includes(n))) ?? null;
    }

    // the files of the component of a result: one kind, or both when some meshes have it on the nodes and others not
    private kindsOf(component: string): Kind[] {
        return KINDS.filter((kind) => this.manifest.meshes.some((m) => (kind === "nodal" ? m.nodalFields : m.elemFields).includes(component)));
    }

    private groupOf(step: number): { file: FemManifest["files"]["steps"][number]; group: Range } | null {
        const file = this.manifest.files.steps.find((f) => step >= f.first && step <= f.last);
        const group = file?.groups.find((g) => step >= g.first && step <= g.last);
        return file && group ? { file, group } : null;
    }

    // what has to be read to give some results with some coefficients: their keys, and how
    private missing(results: string[], mix: FemMix, ahead: boolean): Map<string, () => Promise<void>> {
        const out = new Map<string, () => Promise<void>>();
        const components = [...new Set(results.flatMap((name) => componentsOf(this.resultOf(name))))];
        const states = mix.states.size > 0 || !!mix.spectrum;
        const groups = new Set<number>();
        for (const step of mix.steps.keys()) {
            const at = this.groupOf(step);
            if (!at) continue;
            groups.add(at.group.first);
            // the one after, which the animation will ask for
            if (ahead && this.groupOf(at.group.last + 1)) groups.add(at.group.last + 1);
        }
        for (const name of components) {
            for (const kind of this.kindsOf(name)) {
                const key = `${kind}:${name}`;
                if (states && !this.states.has(key)) out.set(key, () => this.readStates(kind, name));
                for (const first of groups) {
                    const group = `${key}@${first}`;
                    if (!this.groups.has(group)) out.set(group, () => this.readGroup(kind, name, first));
                }
            }
        }
        return out;
    }

    // all the states of a result together
    private async readStates(kind: Kind, name: string) {
        const has = this.manifest.resultFields.find((f) => f.resultName === name)?.states;
        await Promise.all(
            this.manifest.files.states.map(async (file) => {
                const ids = this.manifest.states.map((s) => s.id).filter((id) => id >= file.first && id <= file.last && (!has || has.includes(id)));
                const at = file[kind];
                if (!at || ids.length === 0) return;
                const columns = await this.read(at.name, ids.map((id) => `${name}__${id}`));
                // (one that the file does not have is 0)
                for (const id of ids) if (columns[`${name}__${id}`]) this.states.set(`${kind}:${name}__${id}`, floatsOf(columns[`${name}__${id}`]));
            }),
        );
        this.states.set(`${kind}:${name}`, null);
    }

    private async readGroup(kind: Kind, name: string, first: number) {
        const at = this.groupOf(first);
        const file = at?.file[kind];
        if (!at || !file) return;
        const { total } = this.rows[kind];
        const from = (at.group.first - at.file.first) * total;
        const columns = await this.read(file.name, [name], [from, from + (at.group.last - at.group.first + 1) * total]);
        this.groups.set(`${kind}:${name}@${first}`, floatsOf(columns[name]));
    }

    // whether the values of some results are here
    has(results: string[], mix: FemMix): boolean {
        return this.missing(results, mix, false).size === 0;
    }

    // Reads what is missing to show some results. Who is subscribed is told when it comes
    async need(results: string[], mix: FemMix): Promise<void> {
        const pending: Promise<void>[] = [];
        for (const [key, read] of this.missing(results, mix, true)) {
            if (this.failed.has(key)) continue;
            let task = this.loading.get(key);
            if (!task) {
                task = read()
                    .then(() => {
                        this.letGo(results, mix);
                        this.version++;
                        this.listeners.forEach((listener) => listener());
                    })
                    .catch((error) => {
                        // (once: the viewer would ask for it again on each frame)
                        this.failed.add(key);
                        this.onError(error);
                    })
                    .finally(() => this.loading.delete(key));
                this.loading.set(key, task);
            }
            pending.push(task);
        }
        await Promise.all(pending);
    }

    // lets go the groups of steps used the longest ago, when all of them take too much
    private letGo(results: string[], mix: FemMix) {
        let bytes = 0;
        for (const values of this.groups.values()) bytes += values.byteLength;
        const components = results.flatMap((name) => componentsOf(this.resultOf(name)));
        const used = new Set([...mix.steps.keys()].flatMap((step) => {
            const first = this.groupOf(step)?.group;
            return first ? [first.first, first.last + 1] : [];
        }));
        for (const [key, values] of this.groups) {
            if (bytes <= this.maxBytes) return;
            const [, name, first] = /^\w+:(.*)@(\d+)$/.exec(key)!;
            if (components.includes(name) && used.has(Number(first))) continue;
            this.groups.delete(key);
            bytes -= values.byteLength;
        }
    }

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };
    getVersion = (): number => this.version;

    // The value of a result at each vertex of a mesh (each triangle with its 3 vertices); NaN where it has none. null: the
    // mesh does not have it, it has not come yet, or it cannot be given for these coefficients (problem)
    vertexValues(mesh: number, index: ArrayLike<number>, result: string, mix: FemMix): Float32Array | null {
        const r = this.resultOf(result);
        const kind = this.kindOf(mesh, r);
        if (!kind || refusedResult(r, mix) || !this.has([result], mix)) return null;
        const { at, n, total } = this.rows[kind];
        const values = evaluate(r, mix, n[mesh], {
            state: (name, id) => this.states.get(`${kind}:${name}__${id}`)?.subarray(at[mesh], at[mesh] + n[mesh]) ?? null,
            step: (name, step) => {
                const group = this.groupOf(step)?.group;
                const key = `${kind}:${name}@${group?.first}`;
                const block = this.groups.get(key);
                if (!group || !block) return null;
                // (the last one used: the first ones are let go)
                this.groups.delete(key);
                this.groups.set(key, block);
                const from = (step - group.first) * total + at[mesh];
                return block.subarray(from, from + n[mesh]);
            },
        });
        if (kind === "elem") return values;
        const out = new Float32Array(index.length);
        for (let i = 0; i < out.length; i++) out[i] = values[index[i] - 1];
        return out;
    }
}
