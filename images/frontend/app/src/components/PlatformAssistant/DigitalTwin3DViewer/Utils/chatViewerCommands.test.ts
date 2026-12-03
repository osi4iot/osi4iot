import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useChatMessages } from "./customHooks";
import { setAnimationStatus, subscribeAnimationCommands, subscribeViewerCommands, takePendingAnimationCommand } from "./viewerCommands";

describe("an answer of the AI agent that moves the viewer", () => {
    afterEach(() => {
        setAnimationStatus(null);
        takePendingAnimationCommand();
    });

    it("goes to a slide, starts the simulator, shows a panel, sets the range of time and plays the animation, which are not viewer options", () => {
        const setOpts = vi.fn();
        const viewer = vi.fn();
        const animation = vi.fn();
        const stopViewer = subscribeViewerCommands(viewer);
        const stopAnimation = subscribeAnimationCommands(animation);
        setAnimationStatus({ kind: "mode", playing: false, instant: "", time: 0, start: 0, end: 1, speed: 1, loop: true });
        const { result } = renderHook(() => useChatMessages(setOpts));
        act(() =>
            result.current.handleUpdateChatAssistantMessages({
                sender: "assistant",
                message: "Done",
                uiOpts: {
                    goTo: { slide: "Losa", frame: 2 },
                    simulator: { running: true },
                    femAnimation: { action: "pause" },
                    panel: { view: "fullscreen", panel: "Deflection" },
                    timeRange: { from: "now-6h", to: "now" },
                    showFemLoads: false,
                },
            }),
        );
        expect(viewer).toHaveBeenCalledWith({
            goTo: { slide: "Losa", frame: 2 },
            simulatorRunning: true,
            panel: { view: "fullscreen", panel: "Deflection" },
            timeRange: { from: "now-6h", to: "now" },
        });
        // after going to a slide: for the bar of that slide
        expect(animation).not.toHaveBeenCalled();
        expect(takePendingAnimationCommand()).toEqual({ action: "pause" });
        const opts = setOpts.mock.calls[0][0]({});
        expect(opts).toEqual({ showFemLoads: false });
        // without going anywhere: to the bar shown
        act(() => result.current.handleUpdateChatAssistantMessages({ sender: "assistant", message: "", uiOpts: { femAnimation: "play" } }));
        expect(animation).toHaveBeenCalledWith({ action: "play" });
        stopViewer();
        stopAnimation();
    });
});
