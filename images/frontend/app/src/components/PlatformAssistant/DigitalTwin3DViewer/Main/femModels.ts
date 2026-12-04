// The FEM models of a slide (admin_api slideModels.ts): each one a file of its own over the slide's scene, with its own
// results, placement (femPlacements of the 3D Model panel), chosen result and legend. Their names are their ids; the
// pipelines save the model "fem" unless they say another (fem.SaveToSlide). The FEM objects inside the scene, with the
// results of the slide itself, are kept only for compatibility (the "Scene FEM": source ""): they are FEM objects when
// the slide has no FEM model, or when it has results of its own; otherwise they are drawn as generic objects.
import type * as THREE from "three";
import type { FemModelInfo, SlideModelInfo } from "../ViewerTools/ViewerUtils";
import type { FemModelView, ViewerOptions } from "../Types/types";

export const DEFAULT_FEM_MODEL = "fem";
// the source of the FEM objects of the scene
export const SCENE_FEM = "";
export const FEM_MODEL_NAME = /^[A-Za-z0-9_-]{1,40}$/;
export const MAX_FEM_MODELS = 20;

export const femModelsOf = (info: SlideModelInfo | undefined): FemModelInfo[] => (info?.femModels ?? []).filter((m) => !!m.gltfFileName);

export const femModelInfo = (info: SlideModelInfo | undefined, name: string): FemModelInfo | undefined =>
    femModelsOf(info).find((m) => m.name === name);

// the FEM objects of the scene are FEM objects
export const keepsSceneFem = (info: SlideModelInfo | undefined): boolean => femModelsOf(info).length === 0 || (info?.femResults ?? 0) > 0;

// what has FEM results in a slide, in the order its objects are drawn: the scene's FEM objects, then the FEM models.
// The first one is the main one: the FEM settings of the viewer and the live messages of the pipeline are its own
export const femSourcesOf = (info: SlideModelInfo | undefined): string[] => [
    ...(keepsSceneFem(info) ? [SCENE_FEM] : []),
    ...femModelsOf(info).map((m) => m.name),
];

export const mainFemSource = (info: SlideModelInfo | undefined): string => femSourcesOf(info)[0] ?? SCENE_FEM;

// a cross section saved as a FEM model of its own is <model>--<section> (pipelines fem.SaveToSlide): shown "model · section"
export const femSourceLabel = (source: string): string => (source === SCENE_FEM ? "Scene FEM" : source.replace("--", " · "));

// the FEM model of an object of the 3D model ("" those of the scene)
export const femSourceOfObject = (node: THREE.Object3D | null | undefined): string => {
    for (let o = node; o; o = o.parent) {
        const source = o.userData?.femModel;
        if (typeof source === "string") return source;
    }
    return SCENE_FEM;
};

// The indices, in the list of FEM objects, of those of each source
export const femObjectsBySource = (objects: { node: THREE.Object3D }[]): Map<string, number[]> => {
    const out = new Map<string, number[]>();
    objects.forEach((obj, index) => {
        const source = femSourceOfObject(obj.node);
        out.set(source, [...(out.get(source) ?? []), index]);
    });
    return out;
};

export const DEFAULT_FEM_MODEL_VIEW: FemModelView = {
    femSimulationResult: "None result",
    femResultDate: "-",
    showFemSimulationDeformation: false,
    femSimulationDefScale: 0,
    hideFemSimulationLegend: false,
    hide: false,
    showMesh: false,
};

// how a FEM model is shown (those never changed: the defaults)
export const femModelViewOf = (opts: Pick<ViewerOptions, "femModelOptions">, name: string): FemModelView => ({
    ...DEFAULT_FEM_MODEL_VIEW,
    ...opts.femModelOptions?.[name],
});
