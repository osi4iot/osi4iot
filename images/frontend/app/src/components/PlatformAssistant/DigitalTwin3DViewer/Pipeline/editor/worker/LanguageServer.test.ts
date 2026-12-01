import { describe, expect, it } from "vitest";
import { getDiagnostics } from "./LanguageServer";

describe("diagnostics of a Function script", () => {
    it("accepts properties added later to an object literal (valid JavaScript)", () => {
        const script = `function process(msg) {
    const state = {};
    state.buttonX = 1;
    if (state.buttonX > 0) state.updatedAt = msg.topic;
    return msg;
}`;
        expect(getDiagnostics(script)).toEqual([]);
    });

    it("still reports a method that does not exist and syntax errors", () => {
        const typo = getDiagnostics("function process(msg) {\n    const img = msg.GetImagee();\n    return msg;\n}");
        expect(typo.map((d) => d.message)).toEqual([expect.stringContaining("GetImagee")]);
        expect(getDiagnostics("function process(msg) {\n    return msg\n").length).toBeGreaterThan(0);
    });

    it("knows the finite element package, as All() and Go() give it", () => {
        const script = (save: string) => `function process(msg) {
    const all = Go().All();
    const fem = all.fem;
    const x = fem.ToViewer({ ...fem.Beam({ L: 4, n: 2 }), problem: "structural", materials: {} }, { normalize: "max" });
    const r = Go().Fem().${save}(x, { slide: "slide-1" });
    if (!r.saved && r.reason === "too soon") return null;
    return msg;
}`;
        expect(getDiagnostics(script("SaveToSlide"))).toEqual([]);
        expect(getDiagnostics(script("SaveSlide")).map((d) => d.message)).toEqual([expect.stringContaining("SaveSlide")]);
    });
});
