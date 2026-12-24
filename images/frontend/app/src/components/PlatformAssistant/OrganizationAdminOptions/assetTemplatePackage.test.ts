// @vitest-environment node
// (jsdom's Blob has no stream(); every browser's has)
import { describe, expect, it } from "vitest";
import { listZipEntries } from "../DigitalTwin3DViewer/Workspace/zipStream";
import { buildTemplateZip, importTemplateZip, isTemplateFilePath, readTemplateZip, TemplatePackage, templateZipName } from "./assetTemplatePackage";
import { twinCopyText, isTwinCopyOver } from "../GroupAdminOptions/twinCopyProgress";

const pkg: TemplatePackage = {
    format: "osi4iot-asset-template",
    version: 1,
    template: { type: "Pump / v2" },
    sensorTemplates: [],
    twin: { description: "Pump 1" },
    files: [
        { path: "slides/slide-1/gltfFile/pump.glb", size: 4 },
        { path: "viewerImages/logo.png", size: 3 },
    ],
};
const contents: Record<string, string> = { "slides/slide-1/gltfFile/pump.glb": "glb!", "viewerImages/logo.png": "png" };
const api = { getPackage: async () => pkg, getFile: async (path: string) => new Blob([contents[path]]) };

describe("the .zip of an asset template (stage G3c2)", () => {
    it("takes only the paths admin_api takes", () => {
        expect(isTemplateFilePath("slides/slide-1/gltfFile/a.glb")).toBe(true);
        expect(isTemplateFilePath("viewerImages/a.png")).toBe(true);
        expect(isTemplateFilePath("s3_data/a")).toBe(false);
        expect(isTemplateFilePath("slides/../x")).toBe(false);
        expect(isTemplateFilePath("slides")).toBe(false);
        expect(templateZipName("Pump / v2")).toBe("asset_template_Pump_v2.zip");
    });

    it("writes template.json and the twin's files, and reads them back", async () => {
        const { name, zip } = await buildTemplateZip(api);
        expect(name).toBe("asset_template_Pump_v2.zip");
        const entries = await listZipEntries(zip);
        expect("error" in entries ? [] : entries.map((e) => e.path).sort()).toEqual([
            "template.json",
            "twin/slides/slide-1/gltfFile/pump.glb",
            "twin/viewerImages/logo.png",
        ]);
        const read = await readTemplateZip(zip);
        if ("error" in read) throw new Error(read.error);
        expect(read.pkg.template.type).toBe("Pump / v2");
        expect(await read.files[0].data.text()).toBe("glb!");
    });

    it("says why a zip is not a template, or lacks a file", async () => {
        const other = await buildTemplateZip({ getPackage: async () => ({ ...pkg, format: "x" }), getFile: api.getFile });
        expect(await readTemplateZip(other.zip)).toEqual({ error: "The zip is not an asset template" });
        const lacking = await buildTemplateZip({ getPackage: async () => ({ ...pkg, files: [] }), getFile: api.getFile });
        const read = await readTemplateZip(lacking.zip);
        expect("error" in read).toBe(false);
        expect(await readTemplateZip(new Blob(["nope"]))).toHaveProperty("error");
    });

    it("loads the template, then its files, then completes it", async () => {
        const { zip } = await buildTemplateZip(api);
        const read = await readTemplateZip(zip);
        if ("error" in read) throw new Error(read.error);
        const calls: string[] = [];
        const message = await importTemplateZip(read, "Pump", {
            postImport: async (_p, type) => {
                calls.push(`import ${type}`);
                return { id: 7, message: "Loaded." };
            },
            upload: async (id, f) => void calls.push(`upload ${id} ${f.path}`),
            done: async (id) => void calls.push(`done ${id}`),
        });
        expect(calls).toEqual(["import Pump", "upload 7 slides/slide-1/gltfFile/pump.glb", "upload 7 viewerImages/logo.png", "done 7"]);
        expect(message).toBe("Loaded. Its digital twin has 2 files.");
    });

    it("tells the progress of the copy to a new asset's twin", () => {
        const p = { digitalTwinId: 1, template: "Pump", total: 10, copied: 4, status: "copying" as const, error: "" };
        expect(twinCopyText(p)).toBe("Copying the viewer data of the template to its digital twin (4/10)…");
        expect(isTwinCopyOver(p)).toBe(false);
        expect(isTwinCopyOver({ ...p, status: "done" })).toBe(true);
        expect(twinCopyText({ ...p, status: "error", error: "boom" })).toContain("boom");
    });
});
