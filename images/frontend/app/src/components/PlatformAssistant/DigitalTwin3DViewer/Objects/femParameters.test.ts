// The same cases as pipelines (fem_go_lib results/parameters_test.go): a membrane with an inflation and the wind from the front or
// from the side, and a bridge with a moving load
import { describe, expect, it } from "vitest";
import { combinationOf, FemContent, FemSequence, mixOf, parametricOf } from "./femContent";
import { femAnimationLabel, femAnimationRest } from "./femAnimation";
import { FemGiven, pointOf } from "./femParameters";
import { femMixOfMessage, setAnimation } from "./femPlay";
import { FemManifest, FemSet, SetReader } from "./femSet";

const pressures = [200, 300, 400];
const winds = [0, 100, 200, 300];
const points: FemGiven[] = [
    ...pressures.flatMap((p_int) => winds.map((w_front) => ({ p_int, w_front }))),
    ...pressures.flatMap((p_int) => winds.slice(1).map((w_lat) => ({ p_int, w_lat }))),
];
const loose: FemGiven[] = [{ p_int: 0, w_lat: 0 }, { p_int: 10, w_lat: 0 }, { p_int: 10, w_lat: 100 }];
const content: FemContent = {
    parameters: [{ name: "p_int", units: "Pa", default: 300 }, { name: "w_front", units: "Pa", tolerance: 1 }, { name: "w_lat", label: "Side wind", units: "Pa", tolerance: 1 }],
    states: [],
    histories: [],
    combinations: [],
    sequences: [
        { name: "hangar", axis: "parameters", first: 0, last: 20, play: "w_front", families: [{ name: "frontal", grid: { p_int: pressures, w_front: winds }, order: ["p_int", "w_front"] }, { name: "lateral", grid: { p_int: pressures, w_lat: winds } }] },
        { name: "jumps", axis: "parameters", first: 21, last: 23, families: [{ name: "a", grid: { p_int: [1, 2, 4] }, interpolate: false }] },
        { name: "loose", axis: "parameters", first: 24, last: 26, families: [{ name: "b", points: loose }] },
    ],
};
const pointsOf = (s: FemSequence) => ({ hangar: points, jumps: [1, 2, 4].map((p_int): FemGiven => ({ p_int })), loose })[s.name]!.map((p) => pointOf(content, p)).slice(0, s.last - s.first + 1);
const axes = { axisValues: () => [], historyFrame: () => [], points: pointsOf };
const mix = (name: string, given?: FemGiven) => mixOf(content, combinationOf(content, name), undefined, axes, given);

describe("the results that depend on variables", () => {
    it.each([
        ["hangar", undefined, "calculated", [[4, 1]], ""],
        ["hangar", { w_front: 100 }, "calculated", [[5, 1]], ""],
        ["hangar", { p_int: 310, w_front: 140 }, "interpolated", [[5, 0.54], [6, 0.36], [9, 0.06], [10, 0.04]], ""],
        ["hangar", { w_lat: 150 }, "interpolated", [[15, 0.5], [16, 0.5]], ""],
        ["hangar", { w_front: 0.5, w_lat: 100 }, "calculated", [[15, 1]], ""],
        ["hangar", { p_int: 500, w_front: 300 }, "calculated", [[11, 1]], "p_int = 500 Pa is out of what was calculated, from 200 to 400"],
        ["jumps", { p_int: 3.5 }, "nearest", [[23, 1]], "nearest point calculated: p_int = 4 Pa"],
        ["loose", { p_int: 9, w_lat: 20 }, "nearest", [[25, 1]], "nearest"],
        ["loose", { p_int: 10, w_lat: 100 }, "calculated", [[26, 1]], ""],
    ] as [string, FemGiven | undefined, string, [number, number][], string][])("%s at %j: %s", (name, given, kind, steps, notice) => {
        const found = mix(name, given);
        expect([...found.steps].map(([k, w]) => [k, Math.round(w * 1e9) / 1e9]).sort((a, b) => a[0] - b[0])).toEqual(steps);
        expect(found.place?.kind).toBe(kind);
        expect(found.place?.notices.join("; ")).toContain(notice);
        expect(found.place?.notices.length === 0).toBe(notice === "");
    });

    it("are not given for what was not calculated together", () => {
        expect(() => mix("hangar", { w_front: 100, w_lat: 50 })).toThrow(
            "w_front = 100 Pa, w_lat = 50 Pa: not calculated together. What changes together is frontal (p_int, w_front); lateral (p_int, w_lat)",
        );
        expect(() => mix("hangar", { wind: 1 })).toThrow('there is no parameter "wind"');
    });

    it("take the nearest point when one of those around did not converge", () => {
        const short: FemContent = { ...content, sequences: [{ ...content.sequences[0], last: 19 }] };
        const found = mixOf(short, combinationOf(short, "hangar"), undefined, axes, { p_int: 390, w_lat: 290 });
        expect([found.place?.kind, found.steps.size]).toEqual(["nearest", 1]);
    });
});

const file = (name: string) => ({ name, bytes: 1 });
const column = (n: number, value: (i: number) => number | string | null) => Array.from({ length: n }, (_, i) => value(i));
const open = async (more: Partial<FemManifest>, tables: Record<string, Record<string, any>>) => {
    const manifest = {
        format: 3,
        path: "set_1",
        fileName: "x.json",
        resultFields: [{ resultName: "Disp_X", units: "m" }],
        states: [],
        histories: [],
        sequences: [],
        combinations: [],
        meshes: [{ name: "m", numNodes: 3, numElems: 1, nodalFields: ["Disp_X"], elemFields: [] }],
        ...more,
        files: { mesh: file("mesh"), states: [], steps: [], histories: [], stepIndex: file("steps"), ...more.files },
    } as unknown as FemManifest;
    const read: SetReader = async (name) => ({ mesh: { mesh: [0], node_1: [1], node_2: [2], node_3: [3] }, ...tables })[name] as any;
    const data: any = await FemSet.open(manifest, read);
    return { data, set: data.set as FemSet };
};
const membrane = () =>
    open({ parameters: content.parameters, sequences: [content.sequences[0]], combinations: [{ name: "shown", factors: { hangar: 1 } }], defaultCombination: "shown" }, {
        steps: {
            step: column(21, (i) => i),
            value: column(21, () => null),
            label: column(21, () => null),
            ...Object.fromEntries(content.parameters!.map((p, j) => [`param__${p.name}`, points.map((x) => pointOf(content, x)[j])])),
        },
    });

describe("the variables of a set in the viewer", () => {
    it("take the values of a message, and keep what was shown when they were not calculated together", async () => {
        const { data, set } = await membrane();
        expect([...set.mix.steps]).toEqual([[4, 1]]);
        expect([...femMixOfMessage(data, undefined, { p_int: 400, w_front: 200 })!.steps]).toEqual([[10, 1]]);
        expect(() => femMixOfMessage(data, undefined, { w_front: 100, w_lat: 50 })).toThrow("not calculated together");
        expect(set.given).toEqual({ p_int: 400, w_front: 200 });
        // what is not named has its default, and not the value before
        expect([...femMixOfMessage(data, undefined, { w_lat: 100 })!.steps]).toEqual([[15, 1]]);
        // of another model, or nothing of this
        expect(femMixOfMessage(data, undefined, { other: 1 })).toBeNull();
        expect(femMixOfMessage(data, undefined, undefined)).toBeNull();
        expect([...femMixOfMessage(data, { hangar: 1 }, { p_int: 200 })!.steps]).toEqual([[0, 1]]);
    });

    it("are played along one of them, with the others as they are", async () => {
        const { data, set } = await membrane();
        femMixOfMessage(data, undefined, { p_int: 310, w_front: 140 });
        const a = setAnimation(set)!;
        expect([a.kind, a.variable, a.times, femAnimationRest(a), femAnimationLabel(a, 140)]).toEqual(["parameter", "w_front", winds, 140, "140.0 Pa"]);
        expect(a.detailAt!(140)).toBe("p_int = 310 Pa · w_lat = 0 Pa · interpolated");
        // looking at it does not change what is shown; playing it does
        expect(set.given.w_front).toBe(140);
        expect([...a.mixAt(300).steps.keys()]).toEqual([7, 11]);
        expect(set.given.w_front).toBe(300);
        const other = setAnimation(set, "p_int")!;
        expect([other.variable, other.times, femAnimationRest(other)]).toEqual(["p_int", pressures, 310]);
        expect([...other.mixAt(400).steps]).toEqual([[11, 1]]);
        // with the wind from the side, that of the front does not change
        femMixOfMessage(data, undefined, { w_lat: 100 });
        expect(setAnimation(set)!.variables!.map((v) => v.label)).toEqual(["p_int", "Side wind"]);
    });

    it("move a load over a bridge, whose states are added up", async () => {
        const states = ["G", "pos_1", "pos_2", "pos_3"].map((name, i) => ({ id: i + 1, name }));
        const { data, set } = await open(
            {
                parameters: [{ name: "x", units: "m" }],
                states,
                histories: [{ name: "truck", axis: "parameter", parameter: "x", states: [2, 3, 4], firstRow: 0, frames: 3 }],
                combinations: [{ name: "ULS", factors: { G: 1.35, truck: 1.5 } }],
                files: { histories: [{ first: 0, last: 2, ...file("histories") }] } as any,
            },
            { steps: { step: [], value: [], label: [] }, histories: { history: [0, 0, 0], frame: [0, 1, 2], value: [0, 5, 10], c__2: [1, 0, 0], c__3: [0, 1, 0], c__4: [0, 0, 1] } },
        );
        const at = femMixOfMessage(data, undefined, { x: 7 })!.states;
        expect([at.get(1), at.get(2), at.get(3)!.toFixed(6), at.get(4)!.toFixed(6)]).toEqual([1.35, undefined, "0.900000", "0.600000"]);
        // other factors, by name, at the same place; the others go on without the load
        expect(femMixOfMessage(data, { truck: 1 })!.states.get(4)).toBeCloseTo(0.4, 6);
        const a = setAnimation(set)!;
        expect([a.variable, a.times, a.rest]).toEqual(["x", [0, 5, 10], 7]);
        expect([...femMixOfMessage(data, { G: 1 })!.states]).toEqual([[1, 1]]);
        expect(parametricOf(set.manifest, { truck: 1 })).toHaveLength(1);
        expect(setAnimation(set)).toBeNull();
    });
});
