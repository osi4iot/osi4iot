// The same cases as the fem_results MCP server (images/pipelines/mcp_servers/fem_results/main_test.go): the same results,
// combinations and values, so that the viewer and the agents say the same.
import { describe, expect, it } from "vitest";
import { combinationOf, evaluate, FemAt, FemAxisData, FemContent, FemResult, FemValues, historyOfMessage, mixOf, mixOfHistory, mixOfMessage } from "./femContent";

const content: FemContent = {
    states: [{ id: 1, name: "G" }, { id: 2, name: "Q" }, { id: 3, name: "mode_1" }],
    histories: [{ name: "quake", axis: "time", units: "s", states: [3], firstRow: 0, frames: 3 }],
    sequences: [
        { name: "wind", axis: "time", units: "s", first: 0, last: 2, superposable: true },
        { name: "contact", axis: "case", first: 3, last: 4 },
    ],
    spectra: [{ name: "EC8" }],
    combinations: [
        { name: "ULS", factors: { G: 1, Q: 2 } },
        { name: "seismic", factors: { G: 1, quake: 1 } },
        { name: "all", factors: { G: 1, quake: 1, wind: 1 } },
    ],
};
const axes: FemAxisData = {
    axisValues: (t) => (t.history ? [0, 1, 2] : [0, 0.5, 2]),
    historyFrame: (_, frame) => [[3, [0, 2, -1][frame]]],
};
const states: Record<string, Record<number, number[]>> = {
    Disp_X: { 1: [1, 2, 3], 2: [10, 20, 30], 3: [100, 0, -100] },
    Sx: { 1: [1, 2, 3] },
    Sy: { 2: [3, 3, 3] },
    VM: { 1: [5, 5, 5], 2: [6, 6, 6], 3: [7, 7, 7] },
};
const steps: Record<string, number[][]> = {
    Disp_X: [0, 1, -20, 3, 4].map((x) => [x + 0.1, x + 0.2, x + 0.3]),
    VM: [1, 1, 2, 3, 4].map((x) => [x, x, x]),
};
const values: FemValues = { state: (r, id) => states[r]?.[id] ?? null, step: (r, s) => steps[r]?.[s] ?? null };
const results: Record<string, FemResult> = {
    Disp_X: { name: "Disp_X" },
    VM: { name: "VM", nonlinear: true },
    Mises: { name: "Mises", derived: { rule: "vonMises", of: { xx: "Sx", xy: "Sy" } } },
};
const valuesOf = (result: string, combination: string | Record<string, number>, at?: FemAt) => {
    const b = typeof combination === "string" ? combinationOf(content, combination) : { name: "", factors: combination };
    return Array.from(evaluate(results[result], mixOf(content, b, at, axes), 3, values));
};

describe("the values of a combination", () => {
    it.each([
        ["Disp_X", "ULS", undefined, 63],
        ["Disp_X", { mode_1: 1 }, undefined, 100],
        ["Disp_X", "Q", undefined, 30], // a state alone
        // with a history: at its end, in an instant, between two, and by its frame
        ["Disp_X", "seismic", undefined, 103],
        ["Disp_X", "seismic", { value: 0.5 }, 101],
        ["Disp_X", "seismic", { value: 1 }, 201],
        ["Disp_X", "seismic", { frame: 1 }, 201],
        ["Disp_X", "seismic", { frame: 0.5 }, 101],
        // a history and a sequence: G + 2 · mode + wind at 1 s, a third of the way between its steps at 0.5 and 2 s
        ["Disp_X", "all", { value: 1 }, 195.1],
        ["Disp_X", "wind", { value: 0.5 }, 1.3],
        ["Disp_X", "wind", { frame: 0 }, 0.3],
        ["Disp_X", "wind", { value: 99 }, -19.7],
        // the cases are not interpolated
        ["Disp_X", "contact", { frame: 0 }, 3.3],
        ["Disp_X", "contact", { frame: 0.4 }, 3.3],
        ["VM", "contact", { frame: 0.5 }, 4],
        // what is calculated from the components: √(Sx² + 3 Sxy²), with Sy as the shear
        ["Mises", "ULS", undefined, 10.817],
        ["VM", "Q", undefined, 6],
        ["VM", { Q: -2 }, undefined, 12],
    ] as [string, string | Record<string, number>, FemAt | undefined, number][])("%s of %j at %j: at most %d", (result, combination, at, want) => {
        expect(Math.max(...valuesOf(result, combination, at))).toBeCloseTo(want, 3);
    });

    it.each([
        ["VM", "ULS", undefined, "the values of VM do not add up"],
        ["Disp_X", { contact: 1, G: 1 }, undefined, 'the sequence "contact" is of a nonlinear analysis'],
        ["Disp_X", { X: 1 }, undefined, 'there is no state, history or sequence "X"'],
        ["Disp_X", "nothing", undefined, 'there is no combination "nothing"'],
        ["Disp_X", "EC8", undefined, "response spectra"],
        ["Disp_X", "all", { frame: 1 }, "give the time"],
        ["Disp_X", "contact", { value: 1 }, "has no axis"],
        ["Disp_X", { G: NaN }, undefined, "is not a number"],
    ] as [string, string | Record<string, number>, FemAt | undefined, string][])("%s of %j is refused", (result, combination, at, why) => {
        expect(() => valuesOf(result, combination, at)).toThrow(why);
    });

    it("a state of reference has only the factor 1", () => {
        const fixed: FemContent = { ...content, states: [{ id: 1, name: "P", fixed: true }], histories: [], combinations: [] };
        expect(() => mixOf(fixed, { name: "", factors: { P: 2 } }, undefined, axes)).toThrow("of reference");
        expect(mixOf(fixed, { name: "", factors: { P: 1 } }, undefined, axes).states.get(1)).toBe(1);
    });

    it("the principal stresses are the eigenvalues", () => {
        const one: FemValues = { state: (r) => ({ xx: [2], yy: [2], zz: [5], xy: [1] })[r] ?? null, step: () => null };
        const of = { xx: "xx", yy: "yy", zz: "zz", xy: "xy" };
        const mix = { states: new Map([[1, 1]]), steps: new Map<number, number>() };
        expect(evaluate({ name: "S1", derived: { rule: "principalMax", of } }, mix, 1, one)[0]).toBeCloseTo(5, 5);
        expect(evaluate({ name: "S3", derived: { rule: "principalMin", of } }, mix, 1, one)[0]).toBeCloseTo(1, 5);
    });
});

describe("the messages of the pipeline", () => {
    it("give the coefficients by name or in the order of the states", () => {
        expect([...mixOfMessage(content, { G: 1.35, mode_1: 0 })!.states]).toEqual([[1, 1.35]]);
        expect([...mixOfMessage(content, [1.35, 0, 2])!.states]).toEqual([[1, 1.35], [3, 2]]);
    });
    it("of another model, or with the older form, are not taken", () => {
        for (const other of [{ X: 1 }, { G: "1" }, [1, 2], [[[1, 2, 3]]], null, 3]) expect(mixOfMessage(content, other)).toBeNull();
    });
    it("bring a history, with the coefficients that do not change", () => {
        const message = { name: "El_Centro", axis: "time", units: "s", states: ["mode_1", "Q"], values: [0, 2], coefficients: [[0, 0], [4, 1]], base: { G: 1, Q: 0.3 } };
        const h = historyOfMessage(content, message)!;
        const { states } = mixOfHistory(h, 1);
        expect([states.get(1), states.get(2), states.get(3)]).toEqual([1, 0.8, 2]);
        for (const wrong of [{ values: [0] }, { values: [2, 0] }, { states: ["mode_1", "X"] }, { coefficients: [[0], [4]] }, { base: { X: 1 } }]) {
            expect(historyOfMessage(content, { ...message, ...wrong })).toBeNull();
        }
    });
});
