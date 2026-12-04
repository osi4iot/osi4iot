import { describe, expect, it } from "vitest";
import { femInlineLegendOf } from "./FemModelsExtra";
import { femSourceLabel } from "./femModels";

describe("the cross sections saved as FEM models of their own", () => {
    it("are named model · section", () => {
        expect(femSourceLabel("secciones--centro_viga")).toBe("secciones · centro_viga");
        expect(femSourceLabel("portico")).toBe("portico");
        expect(femSourceLabel("")).toBe("Scene FEM");
    });

    it("have their legend in 3D, where the results say", () => {
        expect(femInlineLegendOf({ metadata: { legend: { at: [2.7, 4.1, 0.2], size: 0.5 } } })).toEqual({ at: [2.7, 4.1, 0.2], size: 0.5 });
        for (const legend of [undefined, null, {}, { at: [1, 2], size: 1 }, { at: [1, 2, "x"], size: 1 }, { at: [1, 2, 3], size: 0 }, { at: [1, 2, 3] }]) {
            expect(femInlineLegendOf({ metadata: { legend } })).toBeNull();
        }
        expect(femInlineLegendOf(null)).toBeNull();
    });
});
