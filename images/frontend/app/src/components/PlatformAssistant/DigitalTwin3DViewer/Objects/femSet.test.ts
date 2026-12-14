// A set as pipelines writes it (images/pipelines/utils/femResults_test.go), read from a fake bucket
import { describe, expect, it, vi } from "vitest";
import { drawFemMesh, isDrawnInPage, NONE_RESULT, rangeOf, symbolsAct } from "./femDisplay";
import { FemManifest, FemSet, SetReader } from "./femSet";

const file = (name: string) => ({ name: `${name}.parquet`, bytes: 1 });
const manifest = (): FemManifest => ({
    format: 3,
    path: "set_1",
    fileName: "res.json",
    resultFields: [
        { resultName: "Disp_X", units: "m", location: "nodes" },
        { resultName: "Sx", units: "Pa", minValue: -1, maxValue: 9, location: "elements" },
        { resultName: "Sy", units: "Pa", location: "elements", states: [2] },
        { resultName: "Mises", units: "Pa", derived: { rule: "vonMises", of: { xx: "Sx", xy: "Sy" } } },
        { resultName: "VM", units: "Pa", linear: false },
    ],
    deformationFields: ["Disp_X", "Disp_Y", "Disp_Z"],
    states: [{ id: 1, name: "G" }, { id: 2, name: "Q" }],
    histories: [{ name: "quake", axis: "time", states: [2], firstRow: 0, frames: 2 }],
    sequences: [{ name: "wind", axis: "time", first: 0, last: 2, superposable: true }],
    combinations: [{ name: "ULS", factors: { G: 1, Q: 2 } }],
    defaultCombination: "ULS",
    ranges: { ULS: { Disp_X: [21, 63] } },
    meshes: [
        { name: "slab", numNodes: 3, numElems: 1, nodalFields: ["Disp_X"], elemFields: ["Sx", "Sy", "VM"] },
        { name: "snow", symbols: "loads", of: ["Q"], labels: ["1 kN"], numNodes: 3, numElems: 1, nodalFields: ["Disp_X"], elemFields: [] },
    ],
    files: {
        mesh: file("mesh"),
        points: file("points"),
        states: [
            { first: 1, last: 1, nodal: file("nodal_1"), elem: file("elem_1") },
            { first: 2, last: 2, nodal: file("nodal_2"), elem: file("elem_2") },
        ],
        stepIndex: file("steps"),
        steps: [{ first: 0, last: 2, nodal: file("nodal_steps"), elem: file("elem_steps"), groups: [{ first: 0, last: 1 }, { first: 2, last: 2 }] }],
        histories: [{ first: 0, last: 1, ...file("histories") }],
    },
});
const tables: Record<string, Record<string, (number | null)[]>> = {
    mesh: { mesh: [0, 1], elem: [1, 1], node_1: [1, 1], node_2: [2, 2], node_3: [3, 3], edges: [3, 7], local_x: [1, null], local_y: [0, null], local_z: [0, null] },
    points: { mesh: [1, 1, 1], node: [1, 2, 3], label: [1, 1, 1], lift_x: [0, 0, 0], lift_y: [0.5, 0.5, 0.5], lift_z: [0, 0, 0] },
    nodal_1: { Disp_X__1: [1, 2, 3, 7, 7, 7] },
    nodal_2: { Disp_X__2: [10, 20, 30, 8, 8, 8] },
    elem_1: { Sx__1: [1, 2, 3], VM__1: [5, 5, 5] },
    elem_2: { Sy__2: [3, 3, null], VM__2: [6, 6, 6] },
    steps: { step: [0, 1, 2], value: [0, 0.5, 2], label: [null, null, null] },
    nodal_steps: { Disp_X: [0, 1, 2].flatMap((s) => [s, s, s, 50, 50, 50]) },
    elem_steps: { Sx: Array(9).fill(0) },
    histories: { history: [0, 0], frame: [0, 1], value: [0, 2], c__2: [0, 4] },
};
const open = async (change: (m: FemManifest) => void = () => undefined, maxBytes?: number) => {
    const read = vi.fn<SetReader>(async (name, columns, rows) => {
        const table = tables[name.replace(".parquet", "")];
        const names = columns.length ? columns.filter((c) => table[c]) : Object.keys(table);
        return Object.fromEntries(names.map((c) => [c, table[c].slice(...(rows ?? []))]));
    });
    const m = manifest();
    change(m);
    const onError = vi.fn();
    const data = await FemSet.open(m, read, onError, maxBytes);
    return { data, set: data.set!, read, onError };
};
const original = new Float32Array(9);
const shown = (data: any, mesh: number, result: string, femMix?: any) => drawFemMesh(data, mesh, original, { femMix }, result, 0).values;

describe("a set of Parquet files", () => {
    it("has the meshes at once, with what is drawn of them", async () => {
        const { data, read } = await open();
        expect(data.meshResults.map((m) => [...Array.from(m.elemConnectivities.array)])).toEqual([[1, 2, 3], [1, 2, 3]]);
        expect(data.meshResults[0].localX).toEqual(new Float32Array([1, 0, 0]));
        expect(data.meshResults[1].localX).toBeUndefined();
        expect(data.meshResults.map((m) => m.edges)).toEqual(["3", undefined]);
        expect(data.meshResults[1]).toMatchObject({ symbols: "loads", labels: ["1 kN"] });
        expect(data.meshResults[1].lifts).toEqual(new Float32Array([0, 0.5, 0, 0, 0.5, 0, 0, 0.5, 0]));
        expect(data.meshResults.every(isDrawnInPage)).toBe(true);
        expect(Object.keys(data.meshResults[0].resultFields)).toEqual(["Disp_X", "Sx", "Sy", "Mises", "VM"]);
        // the colour scale: that of the file, or that of the combination shown first
        expect(data.metadata.resultFields.slice(0, 2).map((f) => [f.minValue, f.maxValue])).toEqual([[21, 63], [-1, 9]]);
        expect(read).toHaveBeenCalledTimes(4);
    });

    it("reads the states of a result once: another combination is other coefficients", async () => {
        const { data, set, read } = await open();
        const told = vi.fn();
        set.subscribe(told);
        expect(shown(data, 0, "Disp_X")).toBeNull();
        await Promise.all([set.need(["Disp_X"], set.mix), set.need(["Disp_X"], set.mix)]);
        expect(told).toHaveBeenCalledTimes(1);
        const before = read.mock.calls.length;
        expect(Array.from(shown(data, 0, "Disp_X")!)).toEqual([21, 42, 63]);
        const other = { states: new Map([[2, -1]]), steps: new Map() };
        await set.need(["Disp_X"], other);
        expect(Array.from(shown(data, 0, "Disp_X", other)!)).toEqual([-10, -20, -30]);
        expect(read.mock.calls.length).toBe(before);
        // each mesh has its own rows
        expect(Array.from(set.vertexValues(1, [3, 2, 1], "Disp_X", set.mix)!)).toEqual([23, 23, 23]);
        expect(drawFemMesh(data, 0, original, {}, NONE_RESULT, 0.1).positions[0]).toBeCloseTo(2.1, 5);
    });

    it("calculates the von Mises of the combination, and does not add up those of the states", async () => {
        const { data, set, read } = await open();
        await set.need(["Mises", "VM"], set.mix);
        const mises = shown(data, 0, "Mises")!;
        expect(mises[0]).toBeCloseTo(Math.sqrt(1 + 3 * 36), 4);
        // a point without a value
        expect(mises[2]).toBeNaN();
        expect(rangeOf(mises).every(Number.isFinite)).toBe(true);
        expect(set.problem("VM", set.mix)).toContain("do not add up");
        expect(shown(data, 0, "VM")).toBeNull();
        expect(Array.from(shown(data, 0, "VM", set.mixAt("Q"))!)).toEqual([6, 6, 6]);
        // Sy only has the state 2
        expect(read).not.toHaveBeenCalledWith("elem_1.parquet", ["Sy__1"]);
    });

    it("reads the group of the step shown and the next one, and lets go those used the longest ago", async () => {
        const { data, set, read } = await open(undefined, 60);
        await set.need(["Disp_X"], set.mixAt("wind", { frame: 0 }));
        expect(read).toHaveBeenCalledWith("nodal_steps.parquet", ["Disp_X"], [0, 12]);
        expect(read).toHaveBeenCalledWith("nodal_steps.parquet", ["Disp_X"], [12, 18]);
        expect(Array.from(shown(data, 0, "Disp_X", set.mixAt("wind", { value: 1.25 }))!)).toEqual([1.5, 1.5, 1.5]);
        await set.need(["Disp_X"], set.mix);
        expect(set.has(["Disp_X"], set.mixAt("wind", { frame: 0 }))).toBe(false);
    });

    it("plays the histories, and shows the symbols of a load when it acts", async () => {
        const { data, set } = await open();
        expect(set.mixAt("quake", { value: 1 }).states.get(2)).toBe(2);
        expect([symbolsAct(data, 1, undefined), symbolsAct(data, 1, set.mixAt("G")), symbolsAct(data, 0, set.mixAt("G"))]).toEqual([true, false, true]);
    });

    it("shows a response spectrum, and not what is derived from it", async () => {
        const { data, set } = await open((m) => {
            m.spectra = [{ name: "E", states: [2], rule: "SRSS", directions: [{ name: "x", factor: 1, peaks: [0.1] }] }];
            m.combinations = [{ name: "seismic", factors: { G: 1, E: 1 } }];
            m.defaultCombination = "seismic";
        });
        await set.need(["Disp_X", "Mises"], set.mixAt("E"));
        expect(Array.from(shown(data, 0, "Disp_X")!)).toEqual([2, 4, 6]);
        expect(Array.from(shown(data, 0, "Disp_X", set.mixAt("E"))!)).toEqual([1, 2, 3]);
        expect(shown(data, 0, "Mises")).toBeNull();
        expect(set.problem("Mises", set.mix)).toContain("spectrum");
    });

    it("tells once what could not be read", async () => {
        const { set, read, onError } = await open();
        read.mockRejectedValue(new Error("403"));
        await set.need(["Disp_X"], set.mix);
        await set.need(["Disp_X"], set.mix);
        expect(onError).toHaveBeenCalledTimes(1);
    });
});
