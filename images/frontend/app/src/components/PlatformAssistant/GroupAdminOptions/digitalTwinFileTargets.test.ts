import { describe, expect, it, vi } from "vitest";
import { digitalTwinFileTargets, isFemResultsDocument, isSimulationFormatDocument, isViewerConfigDocument } from "./digitalTwinFileTargets";

const text = JSON.stringify({
    format: "osi4iot-viewer-config",
    version: 1,
    viewerSettings: { lighting: { lightingPreset: "outdoor" } },
    layout: { version: 2, slides: [{ id: "slide-1", title: "Slide 1", tag: "Slide_1", panels: [] }] },
});

describe("viewer configuration among the files of a twin", () => {
    it("is told apart from the other json files", () => {
        expect(isViewerConfigDocument(text)).toBe(true);
        expect(isSimulationFormatDocument(text)).toBe(false);
        expect(isFemResultsDocument(text)).toBe(false);
        expect(isViewerConfigDocument(JSON.stringify({ metadata: {} }))).toBe(false);
    });

    it("sends a .zip dropped with the other files to the viewer configuration", () => {
        const noop = { clear: vi.fn(), loadFiles: vi.fn(async () => {}) };
        const targets = digitalTwinFileTargets({
            digitalTwinType: "Glb 3D model",
            pipeline: noop,
            clearPipeline: vi.fn(),
            gltf: noop,
            clearGltf: vi.fn(),
            femResults: noop,
            clearFemResults: vi.fn(),
            loadSimulationFormat: vi.fn(),
            loadViewerConfig: vi.fn(),
        });
        const viewerConfig = targets.find((t) => t.key === "viewerConfig")!;
        expect(viewerConfig.accept).toContain(".zip");
        expect(viewerConfig.test!("PK\u0003\u0004…", new File(["x"], "twin.zip"))).toBe(true);
        expect(viewerConfig.test!("{}", new File(["{}"], "other.json"))).toBe(false);
    });
});
