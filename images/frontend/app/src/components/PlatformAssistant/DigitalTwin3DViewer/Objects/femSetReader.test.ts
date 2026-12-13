import { describe, expect, it, vi } from "vitest";
import type { FemManifest } from "./femSet";
import { openFemSet, ReadFile } from "./femSetReader";

const manifest = (path = "set_1"): FemManifest => ({
    format: 3,
    path,
    fileName: "p.zip",
    resultFields: [{ resultName: "Disp_X", location: "nodes" }],
    states: [{ id: 1, name: "G" }],
    histories: [],
    sequences: [],
    combinations: [{ name: "ULS", factors: { G: 1 } }],
    defaultCombination: "ULS",
    meshes: [{ name: "slab", numNodes: 3, numElems: 1, nodalFields: ["Disp_X"], elemFields: [] }],
    files: { mesh: { name: "mesh.parquet", bytes: 10 }, states: [{ first: 1, last: 1, nodal: { name: "n.parquet", bytes: 20 } }], steps: [], histories: [] },
});
const access = (url: string, minutes: number, path?: string) => ({
    manifest: manifest(path),
    urls: { "mesh.parquet": `${url}/mesh`, "n.parquet": `${url}/n` },
    expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
});
const answer = { mesh: [0], elem: [1], node_1: [1], node_2: [2], node_3: [3] };
const reader = (refused: string[] = []) =>
    vi.fn<ReadFile>(async ({ url }) => {
        if (refused.some((r) => url.startsWith(r))) throw Object.assign(new Error("the storage answered 403"), { status: 403 });
        return answer;
    });

describe("the set read with presigned URLs", () => {
    it("is read with the size of its files, which the storage does not say", async () => {
        const read = reader();
        const renew = vi.fn();
        const data = await openFemSet(access("a", 20), renew, vi.fn(), read);
        expect(data.meshResults).toHaveLength(1);
        expect(read).toHaveBeenCalledWith({ key: "set_1/mesh.parquet", url: "a/mesh", bytes: 10, columns: [], rows: undefined });
        expect(renew).not.toHaveBeenCalled();
    });

    it("asks for the URLs again when they expire, or the storage refuses them", async () => {
        for (const [minutes, refused] of [[0, []], [20, ["a"]]] as [number, string[]][]) {
            const read = reader(refused);
            const renew = vi.fn(async () => access("b", 20));
            await openFemSet(access("a", minutes), renew, vi.fn(), read);
            expect(renew).toHaveBeenCalledTimes(1);
            expect(read.mock.lastCall?.[0].url).toBe("b/mesh");
        }
    });

    it("says that there are newer results", async () => {
        await expect(openFemSet(access("a", 0), async () => access("b", 20, "set_2"), vi.fn(), reader())).rejects.toThrow("newer results");
    });
});
