import { describe, expect, it } from "vitest";
import { modelShown, sameView, slideModelKey } from "./slideModel";
import { slideModelCacheKey } from "../../../../tools/fileSystem";

describe("the 3D model of a slide", () => {
    it("is another one when its slide, its file or its date change", () => {
        const info = { gltfFileName: "pump.glb", gltfFileDate: "2026-11-24", gltfFileSize: 10, femResults: 0 };
        expect(slideModelKey("slide-1", info)).toBe("slide-1|pump.glb|2026-11-24");
        expect(slideModelKey("s-a", info)).not.toBe(slideModelKey("slide-1", info));
        expect(slideModelKey("slide-1", { ...info, gltfFileDate: "2026-11-25" })).not.toBe(slideModelKey("slide-1", info));
        expect(slideModelKey("slide-1", undefined)).toBeNull();
        expect(slideModelKey(null, info)).toBeNull();
    });

    it("is kept in the browser apart from the other slides' (a twin's uid has no '-')", () => {
        expect(slideModelCacheKey("Abc123xX", "s-k2")).toBe("Abc123xX--s-k2");
        expect(slideModelCacheKey("Abc123xX", "s-k2").split("--")[0]).toBe("Abc123xX");
    });
});

describe("the camera of a slide", () => {
    const info = (file: string, date: string, fem: string) => ({
        gltfFileName: file, gltfFileDate: date, gltfFileSize: 1, femResults: 0,
        femModels: [{ name: "fem", gltfFileName: fem, gltfFileDate: fem, gltfFileSize: 1, femResults: 1 }],
    });
    const key = (...a: [string, string, string]) => slideModelKey("s-1", info(...a) as any) as string;
    it("stays when the pipeline saves new results over the same scene", () => {
        expect(sameView(key("hangar.glb", "1", "fem_a.glb"), key("hangar.glb", "1", "fem_b.glb"))).toBe(true);
    });
    it("is framed again with another scene, or without a scene", () => {
        expect(sameView(key("hangar.glb", "1", "fem_a.glb"), key("hangar.glb", "2", "fem_a.glb"))).toBe(false);
        expect(sameView(key("", "", "fem_a.glb"), key("", "", "fem_b.glb"))).toBe(false);
        expect(sameView(key("", "", "fem_a.glb"), key("", "", "fem_a.glb"))).toBe(true);
        expect(sameView(undefined, key("hangar.glb", "1", "fem_a.glb"))).toBe(false);
    });
});

describe("the model shown", () => {
    const old = { key: "s-1|fem_a.glb|1", fileName: "fem_a.glb", model: { gltfFile: {}, url: "blob:a" } };
    it("is the last one of the same slide while the new one is read, and not empty", () => {
        expect(modelShown(old, "s-1|fem_b.glb|2", "s-1", "fem_b.glb")).toBe(old);
    });
    it("is that of the key once the state has it", () => {
        const next = { key: "s-1|fem_b.glb|2", fileName: "fem_b.glb", model: { gltfFile: {}, url: "blob:b" } };
        expect(modelShown(next, "s-1|fem_b.glb|2", "s-1", "fem_b.glb")).toBe(next);
    });
    it("is nothing for another slide until its model is there", () => {
        expect(modelShown(old, "s-2|pump.glb|1", "s-2", "pump.glb")).toBeNull();
        expect(modelShown(old, null, "s-1")).toBeNull();
        expect(modelShown(null, "s-1|fem_b.glb|2", "s-1")).toBeNull();
    });
});
