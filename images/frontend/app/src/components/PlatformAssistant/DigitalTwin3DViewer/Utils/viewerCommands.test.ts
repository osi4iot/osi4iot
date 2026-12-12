import { afterEach, describe, expect, it, vi } from "vitest";
import {
    animationStatus,
    PENDING_DELIVERY_MS,
    resolvePanel,
    resolveStep,
    sanitizeAnimationCommand,
    sanitizeViewerCommand,
    sendAnimationCommand,
    setAnimationStatus,
    subscribeAnimationCommands,
    subscribePendingAnimation,
    hasPendingAnimationCommand,
    takePendingAnimationCommand,
    type AnimationStatus,
} from "./viewerCommands";
import { animationContext, workspaceContext } from "./viewerContents";

const slides = ["Viga en voladizo", "Pórtico: diagramas en 3D", "Losa sobre pilares", "Losa de cimentación"].map((title, i) => ({ id: `s${i}`, title }));

describe("a slide or a frame named by the AI agent", () => {
    it("is found by its position, next or previous, its id or its title", () => {
        expect(resolveStep(slides, 0, 2)).toBe(1);
        expect(resolveStep(slides, 0, "3")).toBe(2);
        expect(resolveStep(slides, 1, "next")).toBe(2);
        expect(resolveStep(slides, 1, "Previous")).toBe(0);
        expect(resolveStep(slides, 1, "last")).toBe(3);
        expect(resolveStep(slides, 1, "first")).toBe(0);
        expect(resolveStep(slides, 0, "s3")).toBe(3);
        // the title, whatever its capitals and accents; the only one that starts with the text or contains it
        expect(resolveStep(slides, 0, "losa sobre pilares")).toBe(2);
        expect(resolveStep(slides, 0, "portico")).toBe(1);
        expect(resolveStep(slides, 0, "cimentación")).toBe(3);
    });

    it("is none when it is out of the list, or not only one", () => {
        expect(resolveStep(slides, 3, "next")).toBeNull();
        expect(resolveStep(slides, 0, "previous")).toBeNull();
        expect(resolveStep(slides, 0, 9)).toBeNull();
        expect(resolveStep(slides, 0, 1.5)).toBeNull();
        expect(resolveStep(slides, 0, "losa")).toBeNull();
        expect(resolveStep(slides, 0, "puente")).toBeNull();
        expect(resolveStep([], 0, 1)).toBeNull();
        expect(resolveStep(slides, 0, { slide: 1 })).toBeNull();
    });

    it("comes in uiOpts.goTo and uiOpts.simulator, checked", () => {
        expect(sanitizeViewerCommand({ slide: "Losa", frame: 2 }, undefined)).toEqual({ goTo: { slide: "Losa", frame: 2 } });
        expect(sanitizeViewerCommand("next", { running: true })).toEqual({ goTo: { slide: "next" }, simulatorRunning: true });
        expect(sanitizeViewerCommand(undefined, false)).toEqual({ simulatorRunning: false });
        expect(sanitizeViewerCommand({ slide: "" }, { running: "yes" })).toBeNull();
        expect(sanitizeViewerCommand(undefined, undefined)).toBeNull();
    });

    it("comes in uiOpts.panel and uiOpts.timeRange, checked", () => {
        expect(sanitizeViewerCommand(undefined, undefined, { view: "Maximized", panel: "Deflection" }, undefined)).toEqual({
            panel: { view: "maximized", panel: "Deflection" },
        });
        expect(sanitizeViewerCommand(undefined, undefined, "normal", { from: "now-6h", to: "now", refresh: "off" })).toEqual({
            panel: { view: "normal" },
            timeRange: { from: "now-6h", to: "now", refresh: "" },
        });
        expect(sanitizeViewerCommand(undefined, undefined, { view: "huge" }, { from: "" })).toBeNull();
    });

    it("names a panel in sight by its position, its title or its type (the only one of it)", () => {
        const panels = [
            { id: "m", type: "model" },
            { id: "c1", type: "chart", title: "Deflection" },
            { id: "c2", type: "chart", title: "Temperatures" },
        ];
        expect(resolvePanel(panels, 1)).toBe(0);
        expect(resolvePanel(panels, "deflection")).toBe(1);
        expect(resolvePanel(panels, "temp")).toBe(2);
        expect(resolvePanel(panels, "Model")).toBe(0);
        expect(resolvePanel(panels, "chart")).toBeNull();
        expect(resolvePanel(panels, "video")).toBeNull();
    });
});

describe("the animation of the FEM results played by the AI agent", () => {
    const status: AnimationStatus = { kind: "mode", playing: false, instant: "Mode 1 · 3.21 Hz · 90°", time: 0.1, start: 0, end: 0.4, speed: 1, loop: true };
    afterEach(() => {
        setAnimationStatus(null);
        takePendingAnimationCommand();
        vi.useRealTimers();
    });

    it("takes its commands checked", () => {
        expect(sanitizeAnimationCommand("play")).toEqual({ action: "play" });
        expect(sanitizeAnimationCommand({ action: "pause", speed: 2, loop: false, time: 0.5 })).toEqual({ action: "pause", speed: 2, loop: false, time: 0.5 });
        expect(sanitizeAnimationCommand({ action: "jump", speed: -1 })).toBeNull();
        expect(sanitizeAnimationCommand(null)).toBeNull();
    });

    it("goes to the bar shown, or waits for one (a while)", () => {
        const got = vi.fn();
        const stop = subscribeAnimationCommands(got);
        // no animation shown: it waits
        const waiting = vi.fn();
        const stopWaiting = subscribePendingAnimation(waiting);
        expect(sendAnimationCommand({ action: "play" })).toBe(false);
        // a bar hidden by its switch can be shown for it
        expect(waiting).toHaveBeenCalledTimes(1);
        expect(hasPendingAnimationCommand()).toBe(true);
        stopWaiting();
        expect(got).not.toHaveBeenCalled();
        expect(takePendingAnimationCommand()).toEqual({ action: "play" });
        expect(takePendingAnimationCommand()).toBeNull();
        setAnimationStatus(status);
        expect(sendAnimationCommand({ action: "pause" })).toBe(true);
        expect(got).toHaveBeenCalledWith({ action: "pause" });
        // too old
        sendAnimationCommand({ action: "play" }, true);
        expect(takePendingAnimationCommand(Date.now() + 60000)).toBeNull();
        stop();
    });

    it("after going to a slide, goes to the bar then shown (the same one, if the slide has not changed)", () => {
        vi.useFakeTimers();
        const got = vi.fn();
        const stop = subscribeAnimationCommands(got);
        setAnimationStatus(status);
        expect(sendAnimationCommand({ action: "play" }, true)).toBe(false);
        expect(got).not.toHaveBeenCalled();
        vi.advanceTimersByTime(PENDING_DELIVERY_MS);
        expect(got).toHaveBeenCalledWith({ action: "play" });
        expect(takePendingAnimationCommand()).toBeNull();
        stop();
    });

    it("is told to the agent with the question", () => {
        expect(animationContext(null)).toEqual({});
        setAnimationStatus(status);
        expect(animationStatus()).toBe(status);
        expect(animationContext()).toEqual({ femAnimation: status });
    });
});

describe("where the user is, told to the AI agent", () => {
    const panels = [
        { type: "model", frame: "f1" },
        { type: "chart", title: "Deflection", frame: "f2" },
        { type: "simulator", frame: "f2" },
    ];
    const canvasSlide = { id: "c", title: "Chat en 3D", canvas: { style: "clean" }, panels };

    it("is the slide shown among the others, and the panels in sight", () => {
        const plainSlides = slides.map((s) => ({ ...s, panels: [{ type: "model" }, { type: "markdown", title: "Notes" }] }));
        expect(workspaceContext({ slides: plainSlides, current: plainSlides[1], frames: [], frame: null, simulator: false })).toEqual({
            slides: slides.map((s) => s.title),
            currentSlide: { position: 2, title: "Pórtico: diagramas en 3D" },
            panels: [{ type: "model" }, { type: "markdown", title: "Notes" }],
            simulatorRunning: false,
        });
    });

    it("on a canvas, its frames and the one shown, with the panels of that frame", () => {
        const frames = [
            { id: "f1", title: "1 Idea" },
            { id: "f2", title: "2 Results" },
        ];
        const out = workspaceContext({ slides: [canvasSlide], current: canvasSlide, frames, frame: "f2" });
        expect(out.frames).toEqual(["1 Idea", "2 Results"]);
        expect(out.currentFrame).toEqual({ position: 2, name: "2 Results" });
        expect(out.panels).toEqual([{ type: "chart", title: "Deflection" }, { type: "simulator" }]);
        // without a simulator: not said
        expect(out.simulatorRunning).toBeUndefined();
    });

    it("with the panel maximized or in full screen, and the range of time of the charts", () => {
        const out = workspaceContext({
            slides: [canvasSlide],
            current: canvasSlide,
            frames: [],
            frame: null,
            maximized: "Deflection",
            fullscreen: "the slide",
            time: { from: "now-6h", to: "now", refresh: "5s" },
        });
        expect(out.maximizedPanel).toBe("Deflection");
        expect(out.fullscreen).toBe("the slide");
        expect(out.timeRange).toEqual({ from: "now-6h", to: "now", refresh: "5s", display: "Last 6 hours" });
    });
});
