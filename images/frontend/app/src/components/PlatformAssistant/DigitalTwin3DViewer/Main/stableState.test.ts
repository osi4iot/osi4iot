import { describe, expect, it } from "vitest";
import { NO_FEM_INFO, resolveSetStateAction, withField } from "./stableState";

describe("withField", () => {
    const state = { femMinValues: [1, 2], femMaxValues: [3, 4], other: "x" };

    it("keeps the same state when the field does not change", () => {
        expect(withField(state, "femMinValues", (prev) => prev)).toBe(state);
        expect(withField(state, "femMinValues", state.femMinValues)).toBe(state);
    });

    it("gives a new state with the new value", () => {
        const next = withField(state, "femMinValues", (prev) => [...prev, 5]);
        expect(next).not.toBe(state);
        expect(next.femMinValues).toEqual([1, 2, 5]);
        expect(next.femMaxValues).toBe(state.femMaxValues);
    });

    it("takes a value or an updater", () => {
        expect(resolveSetStateAction(2, 1)).toBe(2);
        expect(resolveSetStateAction((p: number) => p + 1, 1)).toBe(2);
    });
});

describe("NO_FEM_INFO", () => {
    it("is always the same object", () => {
        const a: Record<string, any> | null = null;
        expect(a ?? NO_FEM_INFO).toBe(NO_FEM_INFO);
        expect(Object.isFrozen(NO_FEM_INFO)).toBe(true);
    });
});
