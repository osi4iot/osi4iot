// The FEM settings of each 3D model (the 3D Model panel of a slide, or of a frame of its canvas): the result, the
// deformation, the legend, the meshes, the collections, the loads and the supports. They are independent: the models
// of pipelines fem all have meshes named fem_mesh…, and a collection, a result or a scale chosen in one panel would
// apply to the others. When another model is shown, those of the one left are kept and those of the new one come back
// (or the defaults). The sizes of the bars and the diagrams are already kept by scope (femBarSizes, femDiagramScales).
import type { ViewerOptions } from "../Types/types";
import { DEFAULT_VIEWER_OPTIONS } from "./constants";

export const FEM_SCOPE_KEYS = [
    "femSimulationObjectsOpacity",
    "highlightAllFemSimulationObjects",
    "hideAllFemSimulationObjects",
    "femSimulationObjectsVisibilityState",
    "hideFemSimulationLegend",
    "femSimulationResult",
    "femResultDate",
    "showFemSimulationDeformation",
    "showFemAnimation",
    "showFemLoads",
    "showFemSupports",
    "showFemForceReactions",
    "showFemMomentReactions",
    "showFemRotation",
    "femSimulationDefScale",
    "showAllFemSimulationMeshes",
    "femElemLabels",
    "femNodeLabels",
    "femModelOptions",
] as const satisfies readonly (keyof ViewerOptions)[];

export type FemScopeOptions = Pick<ViewerOptions, (typeof FEM_SCOPE_KEYS)[number]>;

export const femOptionsOf = (opts: ViewerOptions): FemScopeOptions =>
    Object.fromEntries(FEM_SCOPE_KEYS.map((key) => [key, opts[key]])) as FemScopeOptions;

// those of a model never shown before
export const defaultFemOptions = (): FemScopeOptions => ({
    ...femOptionsOf(DEFAULT_VIEWER_OPTIONS as unknown as ViewerOptions),
    femSimulationObjectsVisibilityState: {},
    showFemAnimation: undefined,
    showFemLoads: undefined,
    showFemSupports: undefined,
    showFemForceReactions: undefined,
    showFemMomentReactions: undefined,
    showFemRotation: undefined,
});

// the options when the model of scope `to` takes the place of that of `from`: those of `from` are kept in `kept`
export const switchFemScope = (opts: ViewerOptions, from: string | undefined, to: string, kept: Map<string, FemScopeOptions>): ViewerOptions => {
    if (from) kept.set(from, femOptionsOf(opts));
    return { ...opts, ...(kept.get(to) ?? defaultFemOptions()) };
};
