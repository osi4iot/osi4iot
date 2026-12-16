import { vi, describe, expect, it } from "vitest";
// jsdom's Blob has no stream() (every browser's has): Node's is used instead
vi.hoisted(() => {
    const node = globalThis as unknown as { process: { getBuiltinModule: (id: string) => { Blob: unknown } } };
    (globalThis as { Blob: unknown }).Blob = node.process.getBuiltinModule("node:buffer").Blob;
});
import { femZipOf, joinGidFiles } from "./gidResults";
import { writeZip } from "./zipStream";
import { readViewerDataFiles, unzipViewerData } from "./viewerData";

const file = (name: string, text = "x") => ({ name, data: new Blob([text]) });

describe("a .zip of Parquet files", () => {
    const zip = async (...paths: string[]) => ({ name: "results.zip", data: await writeZip(paths.map((path) => ({ path, data: new Blob(["x"]), deflate: false }))) });

    it("is of the scene, or of a FEM model when it brings its own", async () => {
        const read = async (...paths: string[]) => (await readViewerDataFiles([await zip(...paths)])).items;
        expect(await read("manifest.json", "mesh.parquet")).toMatchObject([{ part: "fem", file: { name: "results.zip" } }]);
        expect((await read("manifest.json", "mesh.parquet"))[0].fem).toBeUndefined();
        expect((await read("run/manifest.json", "run/mesh.parquet", "run/model.glb"))[0].fem).toBe("fem");
    });

    it("is not that of the viewer data", async () => {
        expect(await femZipOf(await zip("manifest.json", "slides/a/fem/results.zip"))).toBeNull();
        expect(await femZipOf(await zip("mesh.parquet"))).toBeNull();
    });
});

describe("the files of GiD", () => {
    it("go together in a .zip of their project", async () => {
        const { projects, others, problems } = await joinGidFiles([file("slab.post.res", "results"), file("a.json"), file("slab.post.msh", "mesh"), file("beam.post.msh")]);
        expect(projects.map((p) => p.name)).toEqual(["slab.zip"]);
        expect(others.map((p) => p.name)).toEqual(["a.json"]);
        expect(problems).toEqual(["beam.post.msh: choose it together with beam.post.res"]);
        const inside = await unzipViewerData(projects[0].data);
        expect(Array.isArray(inside) && inside.map((f) => f.name)).toEqual(["slab.post.msh", "slab.post.res"]);
        expect(await femZipOf(projects[0])).toEqual({ kind: "gid", model: true });
    });

    it("take the states.json of their project", async () => {
        const { projects, others, problems } = await joinGidFiles([
            file("slab.post.msh"),
            file("slab.states.json", "{}"),
            file("slab.post.res"),
            file("beam.states.json"),
            file("results.json"),
        ]);
        expect(others.map((p) => p.name)).toEqual(["results.json"]);
        expect(problems).toEqual(["beam.states.json: choose it together with beam.post.msh and beam.post.res"]);
        const inside = await unzipViewerData(projects[0].data);
        expect(Array.isArray(inside) && inside.map((f) => f.name)).toEqual(["slab.post.msh", "slab.post.res", "slab.states.json"]);
        expect(await femZipOf(projects[0])).toEqual({ kind: "gid", model: true, states: true });
        const read = await readViewerDataFiles([file("slab.post.msh"), file("slab.post.res"), file("slab.states.json")]);
        expect(read.items).toMatchObject([{ part: "fem", fem: "fem", summary: expect.stringMatching(/^GiD, mesh, results and states/) }]);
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
