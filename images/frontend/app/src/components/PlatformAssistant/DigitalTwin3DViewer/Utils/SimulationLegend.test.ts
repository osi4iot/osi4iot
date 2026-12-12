import { describe, expect, it } from "vitest";
import { legendScale } from "./SimulationLegend";

describe("the colour legend over the 3D model", () => {
    it("is made smaller in a low panel, leaving room below for the animation bar and the minimum and maximum", () => {
        expect(legendScale(800)).toBe(1);
        expect(legendScale(530)).toBe(1);
        expect(legendScale(350)).toBeCloseTo(0.5, 5);
        // never smaller than about a third, and as it is before it is measured
        expect(legendScale(100)).toBe(0.35);
        expect(legendScale(0)).toBe(1);
    });
});
