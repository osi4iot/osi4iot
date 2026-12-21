// The 3D models that the pipeline saves in a slide (fem.SaveToSlide; admin_api slideFemModel.ts): only in the panels
// an editor of the group marked (modelFromPipeline). The Viewer is told with a dtm2sim message: it shows the
// new model by itself, in the place of the one shown (femModelUpdate, if it is like it) or loading it. Also the scene
// that an AI agent built in Blender and an editor asked to save in the slide (admin_api slideScene.ts): scene true; and
// scene and removed when the scene of the conversation linked to the slide was emptied (the slide has no scene now).
import { type FemLook, sanitizeFemLooks } from "../Objects/femLook";
import type { SlideModelInfo } from "../ViewerTools/ViewerUtils";
import { type FemPlacement, type WorkspaceLayout, type WorkspacePage, type WorkspacePanel, SCOPE_ID, panelScope } from "./workspaceLayout";

export interface NewSlideModel {
    // the scope: the slide, or the frame of its canvas
    slide: string;
    version: string;
    // the FEM model of the slide saved ("fem" when the message does not say it)
    fem: string;
    // the pipeline removed it (fem.RemoveFromSlide): version is ""
    removed?: boolean;
    // it is the slide's scene, not a FEM model (fem is not used)
    scene?: true;
}

// what the viewer keeps of a FEM model removed by the pipeline, in the place of a version (hasNewModel)
export const removedModelMark = (fem: string) => `-${fem}`;
// and of the scene removed (not a FEM model's name)
export const REMOVED_SCENE = "!scene";

const VERSION = /^[0-9a-f]{16}$/;

// the notice of a dtm2sim message (its text); null when it is not one
export const newSlideModelOf = (message: string): NewSlideModel | null => {
    // most messages are not: they are not parsed twice
    if (!message.includes('"newSlideModel"')) return null;
    try {
        const { slide, version, fem = "fem", removed, scene } = JSON.parse(message)?.newSlideModel ?? {};
        if (scene === true && removed === true) {
            return typeof slide === "string" && SCOPE_ID.test(slide) ? { slide, version: "", fem: "fem", scene: true, removed: true } : null;
        }
        if (scene === true) {
            return typeof slide === "string" && SCOPE_ID.test(slide) && typeof version === "string" && VERSION.test(version)
                ? { slide, version, fem: "fem", scene: true }
                : null;
        }
        if (removed === true) {
            return typeof slide === "string" && SCOPE_ID.test(slide) && typeof fem === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(fem)
                ? { slide, version: "", fem, removed: true }
                : null;
        }
        return typeof slide === "string" &&
            SCOPE_ID.test(slide) &&
            typeof version === "string" &&
            VERSION.test(version) &&
            typeof fem === "string" &&
            /^[A-Za-z0-9_-]{1,40}$/.test(fem)
            ? { slide, version, fem }
            : null;
    } catch {
        return null;
    }
};

export const pipelineModelFile = (version: string) => `fem_${version}.glb`;
// the file of a scene saved from Blender (admin_api sceneFileName)
export const blenderSceneFile = (version: string) => `blender_${version}.glb`;
export const isPipelineModelFile = (fileName: string | null | undefined): boolean => /^fem_[0-9a-f]{16}\.glb$/.test(fileName ?? "");

// there is a model newer than the one listed (the pipeline saves it as a FEM model over the scene, each version a file
// of its own; before, in the place of the scene)
export const hasNewModel = (version: string | undefined, info: SlideModelInfo | undefined): boolean =>
    version === REMOVED_SCENE
        ? // the scene removed: while the slide still lists it
          !!info?.gltfFileName
        : version?.startsWith("-")
        ? // a FEM model removed: while the slide still lists it
          (info?.femModels ?? []).some((m) => m.name === version.slice(1))
        : !!version &&
    info?.gltfFileName !== pipelineModelFile(version) &&
    info?.gltfFileName !== blenderSceneFile(version) &&
    !(info?.femModels ?? []).some((m) => m.gltfFileName === pipelineModelFile(version));

// whether the new model of a scope is loaded by itself: not while the layout is edited, nor one that could not be loaded
// (its button tries again)
export const loadsByItself = (version: string | undefined, info: SlideModelInfo | undefined, state: { editing: boolean; loading: boolean; failed?: string }): boolean =>
    hasNewModel(version, info) && !state.editing && !state.loading && state.failed !== version;

// marks (or not) the 3D Model panel
export const setModelFromPipeline = <T extends WorkspacePage>(slide: T, panelId: string, on: boolean): T => ({
    ...slide,
    panels: slide.panels.map((p) => {
        if (p.id !== panelId || p.type !== "model") return p;
        const { modelFromPipeline: _, ...rest } = p;
        return on ? { ...rest, modelFromPipeline: true } : rest;
    }),
});

// the slide and the 3D Model panel of the model of a scope
export const modelPanelOf = (layout: WorkspaceLayout, scope: string | undefined): { slide: WorkspaceLayout["slides"][number]; panel: WorkspacePanel } | null => {
    for (const slide of scope ? layout.slides : []) {
        const panel = slide.panels.find((p) => p.type === "model" && panelScope(slide.id, p) === scope);
        if (panel) return { slide, panel };
    }
    return null;
};

// the sizes of the bars and the diagrams of a 3D Model panel, for everyone
export const setFemSizes = <T extends WorkspacePage>(slide: T, panelId: string, sizes: { femBarSize: number; femDiagramScale: number }): T => ({
    ...slide,
    panels: slide.panels.map((p) => (p.id === panelId && p.type === "model" ? { ...p, ...sizes } : p)),
});

// how the meshes of the FEM model of a 3D Model panel look, for everyone (those without a look of their own are left out)
export const setFemLooks = <T extends WorkspacePage>(slide: T, panelId: string, looks: Record<string, FemLook>): T => ({
    ...slide,
    panels: slide.panels.map((p) => {
        if (p.id !== panelId || p.type !== "model") return p;
        const { femLooks: _, ...rest } = p;
        const next = sanitizeFemLooks(looks);
        return next ? { ...rest, femLooks: next } : rest;
    }),
});

// where a FEM model of a 3D Model panel goes in its scene, for everyone (null: where it is, unmoved)
export const setFemPlacement = <T extends WorkspacePage>(slide: T, panelId: string, fem: string, placement: FemPlacement | null): T => ({
    ...slide,
    panels: slide.panels.map((p) => {
        if (p.id !== panelId || p.type !== "model") return p;
        const { femPlacements, ...rest } = p;
        const { [fem]: _, ...others } = femPlacements ?? {};
        const next = placement ? { ...others, [fem]: placement } : others;
        return Object.keys(next).length ? { ...rest, femPlacements: next } : rest;
    }),
});
