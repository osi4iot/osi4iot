// What the 3D viewer of the digital twin holds, sent with each chat question so that the AI agent changes it
// with the right names: the viewer options (uiOpts) take the collections by their exact name ("Sea", not
// "sea"). And, if the agent still writes a name with other capitals or spaces, the viewer takes the
// collection it means (resolveCollectionKeys).

import { AnimationStatus, animationStatus } from "./viewerCommands";
import { describeRange, type PageTime } from "../Workspace/charts/timeRange";

export interface SimulatorField {
    field: string;
    label: string;
    units: string;
    // a number: its range; a list: its texts
    min?: number;
    max?: number;
    options?: string[];
    value: number | string | null;
}

export interface ViewerContents {
    sensors: string[];
    assets: string[];
    animatedObjects: string[];
    genericObjects: string[];
    femSimulationObjects: string[];
    femResults: string[];
    // inputs of the digital twin simulator (digitalTwinSimulatorState), with their range and current value
    simulator: SimulatorField[];
    // the slide whose 3D model the viewer shows: the AI agent reads its FEM results (each slide has its own)
    slide?: string;
}

interface SimulatorFormat {
    label?: string;
    units?: string;
    minValue?: number;
    maxValue?: number;
    type?: string;
    options?: string[];
}
const listOptions = (format: SimulatorFormat | undefined): string[] | null =>
    format?.type === "list" && Array.isArray(format.options) ? format.options : null;

const MAX_NAMES = 80;
const names = (list: readonly unknown[] | undefined) =>
    Array.from(new Set((list ?? []).filter((n): n is string => typeof n === "string" && n.trim() !== ""))).slice(
        0,
        MAX_NAMES,
    );

export const viewerContents = (source: {
    sensorCollectionNames?: readonly string[];
    assetCollectionNames?: readonly string[];
    animatedObjectNames?: readonly string[];
    genericObjectCollectionNames?: readonly string[];
    femSimObjectCollectionNames?: readonly string[];
    femResultNames?: readonly string[];
    simulationFormat?: Record<string, SimulatorFormat>;
    simulatorState?: Record<string, number | string>;
    slideId?: string;
}): ViewerContents => ({
    ...(source.slideId ? { slide: source.slideId } : {}),
    sensors: names(source.sensorCollectionNames),
    assets: names(source.assetCollectionNames),
    animatedObjects: names(source.animatedObjectNames),
    genericObjects: names(source.genericObjectCollectionNames),
    femSimulationObjects: names(source.femSimObjectCollectionNames),
    femResults: names(source.femResultNames),
    // (not the buttons: the agent does not press them)
    simulator: Object.entries(source.simulationFormat ?? {})
        .filter(([, format]) => format?.type !== "button")
        .slice(0, MAX_NAMES)
        .map(([field, format]): SimulatorField => {
            const value = source.simulatorState?.[field];
            const options = listOptions(format);
            if (options) {
                return { field, label: format?.label ?? field, units: format?.units ?? "", options, value: typeof value === "string" ? value : null };
            }
            return {
                field,
                label: format?.label ?? field,
                units: format?.units ?? "",
                min: Number(format?.minValue),
                max: Number(format?.maxValue),
                value: typeof value === "number" ? value : null,
            };
        }),
});

const compact = (name: string) => name.toLowerCase().replace(/[\s_-]+/g, "");

// The inputs of the simulator sent by the AI agent, as the viewer has them: a field written with other
// capitals, spaces or by its label ("wind speed", "Wind speed" for windSpeed) is renamed to the field, and
// each value is kept within the field's range; that of a list is one of its texts, whatever its capitals. Unknown
// fields and values that are not numbers (or not texts of the list) are left out.
export const resolveSimulatorValues = (
    updates: Record<string, unknown>,
    format: Record<string, SimulatorFormat> | undefined,
): Record<string, number | string> => {
    const fields = Object.keys(format ?? {});
    const out: Record<string, number | string> = {};
    for (const [key, raw] of Object.entries(updates)) {
        let field = fields.find((f) => f === key);
        if (!field) {
            const matches = fields.filter(
                (f) => compact(f) === compact(key) || compact(format?.[f]?.label ?? "") === compact(key),
            );
            if (matches.length === 1) field = matches[0];
        }
        if (!field || format?.[field]?.type === "button") continue;
        const options = listOptions(format?.[field]);
        if (options) {
            const text = typeof raw === "string" || typeof raw === "number" ? normalize(String(raw)) : null;
            const option = options.find((o) => normalize(o) === text);
            if (option !== undefined) out[field] = option;
            continue;
        }
        const value = typeof raw === "string" ? Number(raw) : raw;
        if (typeof value !== "number" || !Number.isFinite(value)) continue;
        const { minValue, maxValue } = format?.[field] ?? {};
        let v = value;
        if (typeof minValue === "number" && v < minValue) v = minValue;
        if (typeof maxValue === "number" && v > maxValue) v = maxValue;
        out[field] = v;
    }
    return out;
};

const normalize = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

// The keys of a per-collection map of uiOpts (sensorsVisibilityState...) written as the collections are
// named: a key that is not a collection but matches exactly one of them ignoring capitals and spaces is
// renamed to it. Other keys stay as they are.
export const resolveCollectionKeys = (
    updates: Record<string, unknown>,
    existing: Record<string, unknown> | undefined,
): Record<string, unknown> => {
    if (!existing) return updates;
    const known = Object.keys(existing);
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(updates)) {
        if (key in existing) {
            out[key] = value;
            continue;
        }
        const matches = known.filter((name) => normalize(name) === normalize(key));
        out[matches.length === 1 ? matches[0] : key] = value;
    }
    return out;
};

export const isCollectionMapKey = (key: string) => key.endsWith("VisibilityState");
// ---- where the user is ----

// The slides shown, the frames of the slide shown (the steps of its canvas) and the panels in sight, the simulator and
// the animation of the FEM results: the AI agent knows where the user is, and goes to a slide or a frame with
// uiOpts.goTo (Utils/viewerCommands.ts)
export interface WorkspaceContext {
    // the titles of the slides shown, in order (uiOpts.goTo.slide: a title or a position, 1 the first)
    slides?: string[];
    currentSlide?: { position: number; title: string };
    frames?: string[];
    currentFrame?: { position: number; name: string };
    panels?: { type: string; title?: string }[];
    // the simulator sends its values to the digital twin (uiOpts.simulator.running)
    simulatorRunning?: boolean;
    // the panel shown full page, and what is in full screen (a panel, or "the slide"): their title or type (uiOpts.panel)
    maximizedPanel?: string;
    fullscreen?: string;
    // the range of time of the chart panels and its refresh (uiOpts.timeRange), and how the time picker says it
    timeRange?: { from: string; to: string; refresh: string; display: string };
    // the scope of the 3D Model panel in sight (the slide, or "<slide>:<frame>" in a canvas), with or without a model:
    // where a scene built in the chat is saved (blender__save_scene_to_slide). Not "slide", which is the scope of the
    // model shown, for its FEM results
    modelSlide?: string;
}

interface ContextSlide {
    id: string;
    title: string;
    canvas?: unknown;
    panels: { type: string; title?: string; frame?: string }[];
}

export const workspaceContext = (source: {
    slides: readonly ContextSlide[];
    current: ContextSlide;
    frames: readonly { id: string; title: string }[];
    frame: string | null;
    simulator?: boolean;
    maximized?: string;
    fullscreen?: string;
    time?: PageTime;
}): WorkspaceContext => {
    const out: WorkspaceContext = {
        slides: source.slides.slice(0, MAX_NAMES).map((s) => s.title),
        currentSlide: { position: source.slides.indexOf(source.current) + 1, title: source.current.title },
    };
    if (source.current.canvas && source.frames.length > 0) {
        out.frames = source.frames.slice(0, MAX_NAMES).map((f) => f.title);
        const at = source.frames.findIndex((f) => f.id === source.frame);
        if (at !== -1) out.currentFrame = { position: at + 1, name: source.frames[at].title };
    }
    // on a canvas presented, the panels of the frame shown
    const inSight = source.current.canvas && source.frame ? source.current.panels.filter((p) => p.frame === source.frame) : source.current.panels;
    out.panels = inSight.slice(0, MAX_NAMES).map((p) => (p.title ? { type: p.type, title: p.title } : { type: p.type }));
    if (source.simulator !== undefined) out.simulatorRunning = source.simulator;
    if (source.maximized) out.maximizedPanel = source.maximized;
    if (source.fullscreen) out.fullscreen = source.fullscreen;
    if (source.time) {
        const { from, to, refresh } = source.time;
        out.timeRange = { from, to, refresh, display: describeRange(source.time) };
    }
    return out;
};

// The animation of the FEM results shown (its bar), for the AI agent: uiOpts.femAnimation plays it
export const animationContext = (status: AnimationStatus | null = animationStatus()): { femAnimation?: AnimationStatus } =>
    status ? { femAnimation: status } : {};
