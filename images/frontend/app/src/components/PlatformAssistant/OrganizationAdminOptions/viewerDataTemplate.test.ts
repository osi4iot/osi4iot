import { vi, describe, expect, it } from "vitest";
// jsdom's Blob has no stream() (every browser's has): Node's is used instead
vi.hoisted(() => {
    const node = globalThis as unknown as { process: { getBuiltinModule: (id: string) => { Blob: unknown } } };
    (globalThis as { Blob: unknown }).Blob = node.process.getBuiltinModule("node:buffer").Blob;
});
import YAML from "yaml";
import { buildViewerDataZip, DataFile } from "../DigitalTwin3DViewer/Workspace/viewerData";
import { VIEWER_CONFIG_FORMAT } from "../DigitalTwin3DViewer/Workspace/viewerConfig";
import { scopeFolder, viewerDataToTwin } from "./viewerDataTemplate";
import { withViewerData } from "./assetTemplatePackage";
import { isTemplateOfOrg } from "../TableColumns/assetTypesColumns";

const text = (name: string, value: string): DataFile => ({ name, data: new Blob([value]) });
const json = (name: string, value: unknown): DataFile => text(name, JSON.stringify(value));
const fem = { metadata: { resultFields: [] }, results: [] };
const simulator = { temperature: { label: "Temperature", units: "ºC", minValue: 0, maxValue: 100, defaultValue: 20, step: 1 } };
const pipeline = { nodes: [{ name: "Inject", nodeUid: "n1", type: "inject", x: 0, y: 0, numOutputs: 1, settings: { a: 1 }, wires: [[]] }] };
const config = { format: VIEWER_CONFIG_FORMAT, version: 1, layout: { version: 2, slides: [] } };

const exampleZip = () =>
    buildViewerDataZip(
        {
            config: json("viewer_config.json", config),
            slides: [
                {
                    slideId: "slide-1",
                    model: text("pump.glb", "binary model"),
                    femModels: [{ name: "fem", model: text("fem_0123456789abcdef.glb", "fem model"), fem: [json("t1.json", fem)] }],
                    fem: [json("r1.json", fem)],
                },
                { slideId: "s-idea", canvas: json("scene.json", { elements: [{ id: "a", type: "text" }] }) },
            ],
            simulator,
            pipelineYaml: YAML.stringify(pipeline),
        },
        { digitalTwinUid: "abc", description: "Pump" },
    );

describe("the twin of a template from a viewer_data.zip (stage G3d)", () => {
    it("names the folder of a slide and of a frame of its canvas", () => {
        expect(scopeFolder("slide-1")).toBe("slides/slide-1");
        expect(scopeFolder("slide-1:frame-2")).toBe("slides/slide-1/frames/frame-2");
    });

    it("puts each part where a twin keeps it", async () => {
        const made = await viewerDataToTwin(await exampleZip(), async () => ({ sensorsRef: ["sensor_1"] }));
        expect(made.files.map((f) => f.path).sort()).toEqual([
            "slides/s-idea/canvas/scene.json",
            "slides/slide-1/femModels/fem/femResJson/t1.json",
            "slides/slide-1/femModels/fem/gltfFile/fem_0123456789abcdef.glb",
            "slides/slide-1/femResJson/r1.json",
            "slides/slide-1/gltfFile/pump.glb",
        ]);
        expect(made.twin.slideModels).toEqual([{ slideId: "slide-1", fileName: "pump.glb", sensorsRef: ["sensor_1"] }]);
        expect(made.twin.simulationFormat).toEqual(simulator);
        expect(JSON.parse(made.twin.pipelineFileData)[0].name).toBe("Inject");
        // (a layout without slides is none: the layouts of the examples were checked on their zips)
    });

    it("gives the template its twin and the list of its files", async () => {
        const read = { pkg: { format: "osi4iot-asset-template", version: 1, template: { type: "Pump" }, twin: { description: "Pump" }, files: [] }, files: [], viewerData: await exampleZip() };
        const done = await withViewerData(read, (zip) => viewerDataToTwin(zip, async () => ({ sensorsRef: [] })));
        expect(done.files).toHaveLength(5);
        expect(done.pkg.files.map((f) => f.path)).toContain("slides/slide-1/gltfFile/pump.glb");
        expect((done.pkg.twin as { description: string; slideModels: unknown[] }).description).toBe("Pump");
        expect((done.pkg.twin as { slideModels: unknown[] }).slideModels).toHaveLength(1);
    });

    it("lets every organization use the templates of the platform", () => {
        expect(isTemplateOfOrg({ orgId: null }, 3)).toBe(true);
        expect(isTemplateOfOrg({ orgId: 3 }, 3)).toBe(true);
        expect(isTemplateOfOrg({ orgId: 2 }, 3)).toBe(false);
    });
});
