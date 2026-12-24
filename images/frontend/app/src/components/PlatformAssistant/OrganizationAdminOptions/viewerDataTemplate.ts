// The digital twin of an asset template from a viewer_data.zip (stage G3d): the templates of the examples
// (digital_twin_examples/build_templates.py) bring the .zip of the Viewer instead of the twin's files. The browser
// reads it as the Viewer does (readViewerDataFiles) and gives each part the place it has in a twin's folder, as the
// Viewer would have saved it; what the database keeps goes to the template's twin.
import { DataFile, pipelineNodesOf, readViewerDataFiles, simulatorFormatOf } from "../DigitalTwin3DViewer/Workspace/viewerData";
import { parseViewerConfig } from "../DigitalTwin3DViewer/Workspace/viewerConfig";
import { isZipName, readViewerPackage } from "../DigitalTwin3DViewer/Workspace/viewerPackage";
import { sanitizeCanvasScene } from "../DigitalTwin3DViewer/Workspace/canvas/canvasScene";
import type { TemplateFile } from "./assetTemplatePackage";

export const DEFAULT_FEM_MODEL = "fem";

export interface ViewerDataTwin {
    // the parts of the template's twin that the database keeps
    twin: {
        layout: unknown;
        viewerSettings: Record<string, unknown>;
        simulationFormat: Record<string, unknown>;
        simulationFormatFileName: string;
        pipelineFileName: string;
        pipelineFileData: string;
        slideModels: { slideId: string; fileName: string; sensorsRef: string[] }[];
    };
    files: TemplateFile[];
    // what was left out
    warnings: string[];
}

// the folder of a scope in a twin's folder: slides/<slide>, or slides/<slide>/frames/<frame>
export const scopeFolder = (scope: string): string => {
    const [slide, frame] = scope.split(":");
    return frame ? `slides/${slide}/frames/${frame}` : `slides/${slide}`;
};

export const viewerDataToTwin = async (
    zip: Blob,
    // the sensors a 3D model points at (viewerDataApi.readModel: the browser parses the model)
    readModel: (file: DataFile) => Promise<{ sensorsRef: string[] } | { error: string }>,
): Promise<ViewerDataTwin> => {
    const set = await readViewerDataFiles([{ name: "viewer_data.zip", data: zip }]);
    const out: ViewerDataTwin = {
        twin: {
            layout: null,
            viewerSettings: {},
            simulationFormat: {},
            simulationFormatFileName: "-",
            pipelineFileName: "-",
            pipelineFileData: "",
            slideModels: [],
        },
        files: [],
        warnings: [...set.ignored],
    };
    for (const item of set.items) {
        const { file } = item;
        const scope = item.slideId;
        if ((item.part === "model" || item.part === "femModel" || item.part === "fem") && !scope) {
            out.warnings.push(`${file.name}: it has no slide`);
            continue;
        }
        if (item.part === "model") {
            const read = await readModel(file);
            if ("error" in read) {
                out.warnings.push(`${file.name}: ${read.error}`);
                continue;
            }
            out.files.push({ path: `${scopeFolder(scope as string)}/gltfFile/${file.name}`, data: file.data });
            out.twin.slideModels.push({ slideId: scope as string, fileName: file.name, sensorsRef: read.sensorsRef });
        } else if (item.part === "femModel") {
            const fem = item.fem ?? DEFAULT_FEM_MODEL;
            out.files.push({ path: `${scopeFolder(scope as string)}/femModels/${fem}/gltfFile/${file.name}`, data: file.data });
        } else if (item.part === "fem") {
            // (converted to Parquet when an asset's twin gets them: admin_api asks the pipelines, as on an upload)
            const folder = item.fem ? `${scopeFolder(scope as string)}/femModels/${item.fem}` : scopeFolder(scope as string);
            out.files.push({ path: `${folder}/femResJson/${file.name}`, data: file.data });
        } else if (item.part === "canvas") {
            let scene = null;
            try {
                scene = sanitizeCanvasScene(JSON.parse(await file.data.text()));
            } catch {
                scene = null;
            }
            if (!scene || !scope) out.warnings.push(`${file.name}: not the scene of a canvas`);
            else out.files.push({ path: `${scopeFolder(scope)}/canvas/scene.json`, data: new Blob([JSON.stringify(scene)], { type: "application/json" }) });
        } else if (item.part === "simulator") {
            const format = simulatorFormatOf(await file.data.text());
            if (!format) out.warnings.push(`${file.name}: not a simulator format`);
            else {
                out.twin.simulationFormat = format;
                out.twin.simulationFormatFileName = file.name;
            }
        } else if (item.part === "config") {
            let text: string;
            if (isZipName(file.name)) {
                const read = readViewerPackage(new Uint8Array(await file.data.arrayBuffer()));
                if ("error" in read) {
                    out.warnings.push(`${file.name}: ${read.error}`);
                    continue;
                }
                text = read.configText;
                for (const image of read.images) {
                    out.files.push({ path: `viewerImages/${image.fileName}`, data: new Blob([image.data as BlobPart]) });
                }
            } else text = await file.data.text();
            const parsed = parseViewerConfig(text);
            if ("error" in parsed) {
                out.warnings.push(`${file.name}: ${parsed.error}`);
                continue;
            }
            out.warnings.push(...parsed.warnings);
            out.twin.layout = parsed.layout;
            if (parsed.lighting) out.twin.viewerSettings = { lighting: parsed.lighting };
        } else if (item.part === "pipeline") {
            const nodes = pipelineNodesOf(await file.data.text());
            if (!nodes) out.warnings.push(`${file.name}: not a pipeline`);
            else {
                out.twin.pipelineFileName = file.name;
                out.twin.pipelineFileData = JSON.stringify(nodes);
            }
        }
    }
    return out;
};
