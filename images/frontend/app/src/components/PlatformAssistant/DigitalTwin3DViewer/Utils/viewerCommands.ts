// What the AI agent does in the viewer besides its options (uiOpts): go to a slide or a frame, start or stop the
// simulator, and play the animation of the FEM results. The commands go through small buses, as the camera's
// (cameraControl.ts): the slides are the viewer's, the animation is its bar's (FemAnimationBar).

// ---- slides and frames ----

// A slide or a frame of the viewer named by the agent: its position (1 the first), "next", "previous", "first",
// "last", or its title (its id, its exact title, or the only one that starts with or contains the text, whatever its
// capitals and accents)
export type StepRef = string | number;

export interface StepItem {
    id: string;
    title: string;
}

const plain = (text: string) =>
    text
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();

// The index of the item named, from the one shown (current: its index); null when it names none
export const resolveStep = (items: readonly StepItem[], current: number, ref: unknown): number | null => {
    const count = items.length;
    if (count === 0) return null;
    const at = (index: number) => (index >= 0 && index < count ? index : null);
    if (typeof ref === "number") return Number.isInteger(ref) ? at(ref - 1) : null;
    if (typeof ref !== "string" || !ref.trim()) return null;
    const text = plain(ref);
    switch (text) {
        case "next":
            return at(current + 1);
        case "previous":
            return at(current - 1);
        case "first":
            return 0;
        case "last":
            return count - 1;
    }
    if (/^\d+$/.test(text)) return at(Number(text) - 1);
    const byId = items.findIndex((item) => item.id === ref);
    if (byId !== -1) return byId;
    const titles = items.map((item) => plain(item.title));
    const exact = titles.indexOf(text);
    if (exact !== -1) return exact;
    for (const test of [(t: string) => t.startsWith(text), (t: string) => t.includes(text)]) {
        const found = titles.flatMap((t, i) => (test(t) ? [i] : []));
        if (found.length === 1) return found[0];
    }
    return null;
};

export interface GoToCommand {
    slide?: StepRef;
    frame?: StepRef;
}

export interface ViewerCommand {
    goTo?: GoToCommand;
    // start (true) or stop (false) the simulator: its values are sent to the digital twin while it runs
    simulatorRunning?: boolean;
}

const isRef = (v: unknown): v is StepRef => (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.trim() !== "");

// A command of the agent (uiOpts.goTo, uiOpts.simulator), checked: null when nothing is left
export const sanitizeViewerCommand = (goTo: unknown, simulator: unknown): ViewerCommand | null => {
    const out: ViewerCommand = {};
    if (isRef(goTo)) out.goTo = { slide: goTo };
    else if (goTo && typeof goTo === "object" && !Array.isArray(goTo)) {
        const g = goTo as Record<string, unknown>;
        const step: GoToCommand = {};
        if (isRef(g.slide)) step.slide = g.slide;
        if (isRef(g.frame)) step.frame = g.frame;
        if (step.slide !== undefined || step.frame !== undefined) out.goTo = step;
    }
    if (typeof simulator === "boolean") out.simulatorRunning = simulator;
    else if (simulator && typeof simulator === "object" && typeof (simulator as Record<string, unknown>).running === "boolean") {
        out.simulatorRunning = (simulator as { running: boolean }).running;
    }
    return Object.keys(out).length > 0 ? out : null;
};

type ViewerListener = (command: ViewerCommand) => void;
const viewerListeners = new Set<ViewerListener>();

export const subscribeViewerCommands = (listener: ViewerListener) => {
    viewerListeners.add(listener);
    return () => {
        viewerListeners.delete(listener);
    };
};

export const sendViewerCommand = (command: ViewerCommand) => viewerListeners.forEach((listener) => listener(command));

// ---- the animation of the FEM results ----

export const ANIMATION_ACTIONS = ["play", "pause", "stop"] as const;
export type AnimationAction = (typeof ANIMATION_ACTIONS)[number];

export interface AnimationCommand {
    // stop: paused at the start
    action?: AnimationAction;
    // a speed of the bar (0.25 … 4: the nearest one)
    speed?: number;
    // the instant shown, in the units of the analysis (seconds, or the phase of a mode in its period)
    time?: number;
    loop?: boolean;
}

export const sanitizeAnimationCommand = (raw: unknown): AnimationCommand | null => {
    if (typeof raw === "string") raw = { action: raw };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const src = raw as Record<string, unknown>;
    const out: AnimationCommand = {};
    if (typeof src.action === "string" && (ANIMATION_ACTIONS as readonly string[]).includes(src.action)) out.action = src.action as AnimationAction;
    if (typeof src.speed === "number" && Number.isFinite(src.speed) && src.speed > 0) out.speed = src.speed;
    if (typeof src.time === "number" && Number.isFinite(src.time)) out.time = src.time;
    if (typeof src.loop === "boolean") out.loop = src.loop;
    return Object.keys(out).length > 0 ? out : null;
};

// What the bar shows: told to the agent with each question
export interface AnimationStatus {
    kind: string;
    playing: boolean;
    // the instant, as the bar writes it ("t = 1.23 s", "Mode 2 · 3.21 Hz · 90°"), and its range
    instant: string;
    time: number;
    start: number;
    end: number;
    speed: number;
    loop: boolean;
}

type AnimationListener = (command: AnimationCommand) => void;
const animationListeners = new Set<AnimationListener>();
let status: AnimationStatus | null = null;
// a command that came before its bar (the agent goes to a slide and plays its animation): the bar takes it when it
// shows an animation, if it is recent
const PENDING_MS = 15000;
let pending: { command: AnimationCommand; at: number } | null = null;

export const subscribeAnimationCommands = (listener: AnimationListener) => {
    animationListeners.add(listener);
    return () => {
        animationListeners.delete(listener);
    };
};

// the bar of a slide gone to has shown its animation by then (if it is the same, it takes the command then)
export const PENDING_DELIVERY_MS = 1500;

// Returns whether a bar took it (if not, it waits for one). wait: the viewer is going to another slide, whose bar
// takes it (not the one shown now)
export const sendAnimationCommand = (command: AnimationCommand, wait = false): boolean => {
    if (wait || animationListeners.size === 0 || status === null) {
        const entry = { command, at: Date.now() };
        pending = entry;
        if (wait) {
            setTimeout(() => {
                if (pending === entry && status !== null && animationListeners.size > 0) {
                    pending = null;
                    animationListeners.forEach((listener) => listener(command));
                }
            }, PENDING_DELIVERY_MS);
        }
        return false;
    }
    pending = null;
    animationListeners.forEach((listener) => listener(command));
    return true;
};

export const takePendingAnimationCommand = (now = Date.now()): AnimationCommand | null => {
    const p = pending;
    pending = null;
    return p && now - p.at <= PENDING_MS ? p.command : null;
};

export const setAnimationStatus = (next: AnimationStatus | null) => {
    status = next;
};
export const animationStatus = (): AnimationStatus | null => status;
