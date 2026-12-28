// @vitest-environment node
// (jsdom's Blob has no stream(); every browser's has)
import { describe, expect, it } from "vitest";
import { listZipEntries, writeZip } from "../DigitalTwin3DViewer/Workspace/zipStream";
import { AssetFile, assetFileSummary, assetZipName, buildAssetZip, isTwinFilePath, readAssetZip, sendTwinFiles } from "./assetFile";

const file: AssetFile = {
    format: "osi4iot-asset",
    version: 1,
    asset: { description: "Pump / v2", type: "Pump", nature: "physical" },
    structure: { topicsRef: [{}, {}], sensorsRef: [{}], devices: [{}], folders: [], subassets: [{}, {}] },
    twin: { description: "Pump" },
    files: [
        { path: "slides/slide-1/gltfFile/pump.glb", size: 4 },
        { path: "viewerImages/logo.png", size: 3 },
    ],
};
const contents: Record<string, string> = { "slides/slide-1/gltfFile/pump.glb": "glb!", "viewerImages/logo.png": "png" };
const api = { getAsset: async () => file, getPart: async (path: string) => new Blob([contents[path]]) };
const noViewerData = async () => {
    throw new Error("it has none");
};
const reading = async (zip: Blob) => {
    const read = await readAssetZip(zip, noViewerData);
    if ("error" in read) throw new Error(read.error);
    return read;
};

describe("the .zip of an asset", () => {
    it("takes only the paths admin_api takes", () => {
        expect(isTwinFilePath("slides/slide-1/gltfFile/a.glb")).toBe(true);
        expect(isTwinFilePath("viewerImages/a.png")).toBe(true);
        expect(isTwinFilePath("s3_data/a")).toBe(false);
        expect(isTwinFilePath("slides/../x")).toBe(false);
        expect(isTwinFilePath("slides")).toBe(false);
        expect(assetZipName("Pump / v2")).toBe("asset_Pump_v2.zip");
    });

    it("has asset.json and the files of the twin, and is read back", async () => {
        const { name, zip } = await buildAssetZip(api);
        expect(name).toBe("asset_Pump_v2.zip");
        const entries = await listZipEntries(zip);
        expect("error" in entries ? [] : entries.map((e) => e.path)).toEqual(["asset.json", "twin/slides/slide-1/gltfFile/pump.glb", "twin/viewerImages/logo.png"]);
        const read = await reading(zip);
        expect(read.file).toEqual(file);
        expect(await (await read.parts[0].read()).text()).toBe("glb!");
        expect(assetFileSummary(read.file)).toBe("2 topics · 1 sensor · 1 device · 2 subassets · digital twin with 2 files");
        expect(assetFileSummary({ ...file, structure: {}, twin: null })).toBe("only the asset");
    });

    it("says why a zip is not the file of an asset, or lacks a file", async () => {
        const zipOf = (path: string, value: unknown) => writeZip([{ path, data: new Blob([JSON.stringify(value)]), deflate: true }], () => undefined);
        const problem = async (zip: Blob) => (await readAssetZip(zip, noViewerData)) as { error: string };
        expect((await problem(await zipOf("asset.json", { ...file, format: "x" }))).error).toMatch(/not the file of an asset/);
        expect((await problem(await zipOf("template.json", {}))).error).toMatch(/template of an earlier version/);
        expect((await problem(await zipOf("asset.json", file))).error).toBe("The zip lacks twin/slides/slide-1/gltfFile/pump.glb");
        expect((await problem(await zipOf("asset.json", { ...file, files: [{ path: "slides/../x", size: 1 }] }))).error).toMatch(/not valid/);
        expect(await problem(new Blob(["nope"]))).toHaveProperty("error");
    });

    it("sends the files of the twin, and starts it when all are there", async () => {
        const read = await reading((await buildAssetZip(api)).zip);
        const calls: string[] = [];
        await sendTwinFiles(read, { putPart: async (path) => void calls.push(path), done: async (twin) => (calls.push(`done ${String(twin.description)}`), "") });
        expect(calls.slice(0, 2).sort()).toEqual(Object.keys(contents));
        expect(calls[2]).toBe("done Pump");
    });

    it("does not start a twin that lacks a file", async () => {
        const read = await reading((await buildAssetZip(api)).zip);
        const calls: string[] = [];
        const putPart = async (path: string) => {
            if (path.startsWith("viewer")) throw new Error("no connection");
        };
        await expect(sendTwinFiles(read, { putPart, done: async () => (calls.push("done"), "") })).rejects.toThrow("no connection");
        expect(calls).toEqual([]);
    });
});
