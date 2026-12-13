import { describe, expect, it } from "vitest";
import { femAnimationFrame, femAnimationLabel, femAnimationRest } from "./femAnimation";
import { femHistoryOfMessage, femMixOfMessage, historyAnimation, neededResults, scaledMix, setAnimation, widerScales, withFemMix, withoutSpectrum, withScales } from "./femPlay";
import { FemManifest, FemSet, SetReader } from "./femSet";

const field = (numberOfModes: number) => ({ numberOfModes, defaultModalValues: [], resultLocation: "OnNodes", modalValues: {} });
// the JSON of results of three load cases
const json = (states?: unknown) => ({ metadata: { resultFields: [], states }, meshResults: [{ resultFields: { Disp_X: field(3), Sx: field(3) } }] });
const state = { highlight: false, clipValue: 4, resultFieldModalValues: { Disp_X: [1, 0, 0] } };

const open = async (content: Partial<FemManifest>) => {
    const tables: Record<string, any> = {
        mesh: { mesh: [0], node_1: [1], node_2: [2], node_3: [3] },
        steps: { step: [0, 1, 2], value: [1, 5, 3], label: ["ULS 1", "ULS 2", "SLS"] },
        histories: { history: [0, 0], frame: [0, 1], value: [0, 4], c__2: [0, 8] },
    };
    const read: SetReader = async (name) => tables[name];
    const manifest = {
        format: 3,
        resultFields: [{ resultName: "Disp_X" }],
        deformationFields: ["Disp_X", "Disp_Y", "Disp_Z"],
        states: [{ id: 1, name: "G" }, { id: 2, name: "Q" }],
        histories: [],
        sequences: [],
        combinations: [],
        meshes: [{ name: "m", numNodes: 3, numElems: 1, nodalFields: ["Disp_X"], elemFields: [] }],
        files: { mesh: { name: "mesh" }, states: [], stepIndex: { name: "steps" }, steps: [], histories: [{ name: "histories" }] },
        ...content,
    } as unknown as FemManifest;
    if (!content.histories) manifest.files.histories = [];
    const data = await FemSet.open(manifest, read);
    return { data, set: data.set! };
};

describe("the coefficients that the pipeline sends", () => {
    it("by name or in order go to every result of the JSON", () => {
        const named = json([{ id: 2, name: "Q" }, { id: 1, name: "G" }, { id: 3, name: "S" }]);
        const mix = femMixOfMessage(named, { Q: 1.5, G: 1.35 })!;
        expect(withFemMix(named, [state], mix)[0]).toEqual({ ...state, resultFieldModalValues: { Disp_X: [1.35, 1.5, 0], Sx: [1.35, 1.5, 0] } });
        expect([...femMixOfMessage(json(), [0, 2, 0])!.states]).toEqual([[2, 2]]);
        expect([...femMixOfMessage(json(), { state_3: 1 })!.states]).toEqual([[3, 1]]);
        // the form of the present twins is taken by each field, as before
        expect(femMixOfMessage(json(), [[[1, 2, 3], [1, 2, 3]]])).toBeNull();
        expect(femMixOfMessage(null, { G: 1 })).toBeNull();
    });

    it("go to the mix of a set, also in the older form", async () => {
        const { data } = await open({});
        const mix = femMixOfMessage(data, [[[1, 2], [1, 2]]])!;
        expect([...mix.states]).toEqual([[1, 1], [2, 2]]);
        expect(withFemMix(data, [state], mix)[0]).toEqual({ ...state, femMix: mix });
        expect([...scaledMix(mix, 0.5).states]).toEqual([[1, 0.5], [2, 1]]);
    });

    it("along a history are played as soon as they come", () => {
        const a = historyAnimation(femHistoryOfMessage(json(), { states: ["state_2"], values: [0, 2], coefficients: [[0], [3]], base: { state_1: 1 } })!)!;
        expect(a).toMatchObject({ kind: "transient", autoplay: true, loop: false, duration: 8 });
        expect([...a.mixAt(1).states]).toEqual([[1, 1], [2, 1.5]]);
        expect(femAnimationFrame(a, 1)).toEqual([]);
    });
});

describe("what moves in a set", () => {
    it("is the history of its combination, or else the first one", async () => {
        const histories = [{ name: "quake", axis: "time", units: "s", states: [2], firstRow: 0, frames: 2, duration: 3 }];
        const { set } = await open({ histories, combinations: [{ name: "c", factors: { G: 1, quake: 1 }, frame: 0 }] });
        const a = setAnimation(set)!;
        expect([a.kind, a.duration, femAnimationRest(a)]).toEqual(["transient", 3, 0]);
        expect([...a.mixAt(1).states]).toEqual([[1, 1], [2, 2]]);
        const alone = setAnimation((await open({ histories })).set)!;
        expect([...alone.mixAt(4).states]).toEqual([[2, 8]]);
    });

    it("goes by step along the cases and the load factors", async () => {
        const sequence = { name: "s", first: 0, last: 2 };
        const cases = setAnimation((await open({ states: [], sequences: [{ ...sequence, axis: "case" }] })).set)!;
        expect([cases.kind, femAnimationLabel(cases, 1), femAnimationRest(cases)]).toEqual(["cases", "ULS 2", 2]);
        expect([...cases.mixAt(1).steps]).toEqual([[1, 1]]);
        const path = setAnimation((await open({ states: [], sequences: [{ ...sequence, axis: "loadFactor" }] })).set)!;
        expect(femAnimationLabel(path, 1)).toBe("Load × 5.000 · 2/3");
        expect([...path.mixAt(0.5).steps]).toEqual([[0, 0.5], [1, 0.5]]);
    });

    it("is the two ends of a spectrum, or of an envelope", async () => {
        const spectra = [{ name: "E", states: [2], rule: "SRSS", directions: [{ name: "x", factor: 1, peaks: [3] }] }];
        const combinations = [{ name: "c", factors: { G: 1, E: 1 } }];
        const a = setAnimation((await open({ spectra, combinations })).set)!;
        expect([a.kind, femAnimationRest(a), femAnimationLabel(a, 0), femAnimationLabel(a, 1)]).toEqual(["cases", 1, "min", "max"]);
        expect([0, 1].map((t) => a.mixAt(t).spectrum?.side)).toEqual([-1, 1]);
        expect(scaledMix(a.mixAt(1), 0.5).spectrum?.factor).toBe(0.5);
        // the JSON does not have it, and says so
        const given = { metadata: { spectra, combinations, defaultCombination: "c" } };
        expect(withoutSpectrum(given)).toContain('"E"');
        expect(withoutSpectrum({ metadata: { ...given.metadata, defaultCombination: "G" } })).toBeNull();
        expect(withoutSpectrum(json())).toBeNull();
    });

    it("is nothing in states alone", async () => {
        expect(setAnimation((await open({})).set)).toBeNull();
    });
});

describe("the colour scale", () => {
    it("takes in what the pipeline shows, unless the file gives it", async () => {
        const { data } = await open({});
        const first = widerScales(data, {}, "Disp_X", -1, 2);
        expect(first).toEqual({ Disp_X: [-1, 2] });
        expect(widerScales(data, first, "Disp_X", 0, 1)).toBe(first);
        expect(widerScales(data, first, "Disp_X", 0, 5)).toEqual({ Disp_X: [-1, 5] });
        expect(widerScales(data, first, "Disp_X", NaN, NaN)).toBe(first);
        expect(withScales(data, first).metadata.resultFields[0]).toMatchObject({ resultName: "Disp_X", minValue: -1, maxValue: 2 });
        const given = await open({ resultFields: [{ resultName: "Disp_X", minValue: 0, maxValue: 1 }] });
        expect(widerScales(given.data, {}, "Disp_X", -9, 9)).toEqual({});
        expect(widerScales(json(), {}, "Disp_X", -9, 9)).toEqual({});
    });
});

describe("the results that have to be read", () => {
    it("are those shown, and the displacements if it is deformed", async () => {
        const { data } = await open({});
        expect(neededResults(data, ["None result", "Disp_X"], false)).toEqual(["Disp_X"]);
        expect(neededResults(data, ["None result"], true)).toEqual(["Disp_X", "Disp_Y", "Disp_Z"]);
    });
});
