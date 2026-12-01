// The 3D models that the pipeline saves in a slide (fem.SaveToSlide; admin_api slideFemModel.ts): only in the panels
// an editor of the group marked (modelFromPipeline). The Viewer is told with a dtm2sim message and offers to show
// the new model: it does not change under whoever is looking at it.
import type { SlideModelInfo } from "../ViewerTools/ViewerUtils";
import { type WorkspacePage, SCOPE_ID } from "./workspaceLayout";

export interface NewSlideModel {
    // the scope: the slide, or the frame of its canvas
    slide: string;
    version: string;
}

const VERSION = /^[0-9a-f]{16}$/;

// the notice of a dtm2sim message (its text); null when it is not one
export const newSlideModelOf = (message: string): NewSlideModel | null => {
    // most messages are not: they are not parsed twice
    if (!message.includes('"newSlideModel"')) return null;
    try {
        const { slide, version } = JSON.parse(message)?.newSlideModel ?? {};
        return typeof slide === "string" && SCOPE_ID.test(slide) && typeof version === "string" && VERSION.test(version) ? { slide, version } : null;
    } catch {
        return null;
    }
};

export const pipelineModelFile = (version: string) => `fem_${version}.glb`;
export const isPipelineModelFile = (fileName: string | null | undefined): boolean => /^fem_[0-9a-f]{16}\.glb$/.test(fileName ?? "");

// there is a model newer than the one listed
export const hasNewModel = (version: string | undefined, info: SlideModelInfo | undefined): boolean =>
    !!version && info?.gltfFileName !== pipelineModelFile(version);

// marks (or not) the 3D Model panel
export const setModelFromPipeline = <T extends WorkspacePage>(slide: T, panelId: string, on: boolean): T => ({
    ...slide,
    panels: slide.panels.map((p) => {
        if (p.id !== panelId || p.type !== "model") return p;
        const { modelFromPipeline: _, ...rest } = p;
        return on ? { ...rest, modelFromPipeline: true } : rest;
    }),
});
