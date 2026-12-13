import { vi, describe, expect, it } from "vitest";
// jsdom's Blob has no stream() (every browser's has): Node's is used instead
vi.hoisted(() => {
    const node = globalThis as unknown as { process: { getBuiltinModule: (id: string) => { Blob: unknown } } };
    (globalThis as { Blob: unknown }).Blob = node.process.getBuiltinModule("node:buffer").Blob;
});
import { isGidZip, joinGidFiles } from "./gidResults";
import { readViewerDataFiles, unzipViewerData } from "./viewerData";

const file = (name: string, text = "x") => ({ name, data: new Blob([text]) });

describe("the files of GiD", () => {
    it("go together in a .zip of their project", async () => {
        const { projects, others, problems } = await joinGidFiles([file("slab.post.res", "results"), file("a.json"), file("slab.post.msh", "mesh"), file("beam.post.msh")]);
        expect(projects.map((p) => p.name)).toEqual(["slab.zip"]);
        expect(others.map((p) => p.name)).toEqual(["a.json"]);
        expect(problems).toEqual(["beam.post.msh: choose it together with beam.post.res"]);
        const inside = await unzipViewerData(projects[0].data);
        expect(Array.isArray(inside) && inside.map((f) => f.name)).toEqual(["slab.post.msh", "slab.post.res"]);
        expect(await isGidZip(projects[0])).toBe(true);
    });

    it("are the results of a FEM model, loose or in a .zip", async () => {
        const pair = [file("slab.post.msh"), file("slab.post.res")];
        const loose = await readViewerDataFiles(pair);
        expect(loose.items).toMatchObject([{ part: "fem", fem: "fem", file: { name: "slab.zip" } }]);
        const zipped = await readViewerDataFiles([loose.items[0].file]);
        expect(zipped.items).toMatchObject([{ part: "fem", fem: "fem", file: { name: "slab.zip" } }]);
        expect((await readViewerDataFiles(pair, { looseModel: false })).items).toEqual([]);
    });
});
