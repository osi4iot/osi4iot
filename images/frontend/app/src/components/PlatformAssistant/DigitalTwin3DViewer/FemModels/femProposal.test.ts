import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyChanges, openFemProposal, sanitizeFemProposal } from "./femProposal";
import * as api from "./femModelsApi";

vi.mock("./femModelsApi");
const data = { materials: { steel: { E: 2e11 } }, loads: [{ fz: 1 }, { fz: 2 }], "a/b": 1 };
const auth = {} as any;
const proposal = { modelId: "m1", name: "frame", base: 3, revision: "", changes: [{ op: "replace" as const, path: "/materials/steel/E", value: 1 }] };

describe("what an agent proposes for a FEM model", () => {
    beforeEach(() => vi.resetAllMocks());

    it("applies a JSON Patch to a copy", () => {
        const next = applyChanges(data, [
            { op: "replace", path: "/materials/steel/E", value: 2.1e11 },
            { op: "remove", path: "/loads/0" },
            { op: "add", path: "/loads/-", value: { fz: 3 } },
            { op: "add", path: "/loads/0", value: { fz: 0 } },
            { op: "replace", path: "/a~1b", value: 2 },
        ]);
        expect(next).toEqual({ materials: { steel: { E: 2.1e11 } }, loads: [{ fz: 0 }, { fz: 2 }, { fz: 3 }], "a/b": 2 });
        expect(data.loads).toHaveLength(2);
        for (const path of ["/loads/5", "/materials/wood/E", "/loads/x", "/materials/steel/nu", "/__proto__/x"]) {
            expect(() => applyChanges(data, [{ op: "replace", path, value: 1 }])).toThrow(/has no/);
        }
    });

    it("is the draft of the model that it was made on, and of no other", async () => {
        const model: any = { id: "m1", draft: null, version: { version: 3 } };
        vi.mocked(api.readFemModelInfo).mockResolvedValue(model);
        vi.mocked(api.readFemModel).mockResolvedValue({ data, view: null });
        await openFemProposal("g" as any, proposal, auth);
        expect(api.readFemModel).toHaveBeenCalledWith("g", "m1", 3, auth);
        expect(api.saveFemModelDraft).toHaveBeenCalledWith("g", "m1", { data: { ...data, materials: { steel: { E: 1 } } }, revision: "", base: 3, check: true }, auth);
        vi.mocked(api.readFemModelInfo).mockResolvedValue({ ...model, draft: { revision: "r2", base: 3 } });
        await expect(openFemProposal("g" as any, proposal, auth)).rejects.toThrow(/was changed/);
        await openFemProposal("g" as any, { ...proposal, revision: "r2" }, auth);
        expect(api.readFemModel).toHaveBeenLastCalledWith("g", "m1", 0, auth);
    });

    it("takes only what is well formed", () => {
        expect(sanitizeFemProposal(proposal)).toEqual(proposal);
        expect(sanitizeFemProposal({ ...proposal, changes: [{ op: "move", path: "/a" }] })).toBeUndefined();
    });
});
