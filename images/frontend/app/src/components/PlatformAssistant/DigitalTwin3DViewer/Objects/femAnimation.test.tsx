import { describe, expect, it, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { femAnimationAdvance, femAnimationFrame, femAnimationLabel, femAnimationOf, femAnimationRest, femScaleAnimation, scaledModalValues } from "./femAnimation";
import FemAnimationBar, { nearestSpeed } from "./FemAnimationBar";
import { animationStatus, sendAnimationCommand } from "../Utils/viewerCommands";

const transient = () =>
    femAnimationOf({
        metadata: {
            animation: { kind: "transient", times: [0, 1, 2], frames: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], duration: 4, loop: true },
        },
    })!;

describe("an animation of FEM results", () => {
    it("is read only when it is valid", () => {
        expect(transient().duration).toBe(4);
        expect(femAnimationOf({ metadata: {} })).toBeNull();
        expect(femAnimationOf({ metadata: { animation: { times: [0], frames: [[1]] } } })).toBeNull();
        expect(femAnimationOf({ metadata: { animation: { times: [0, 1], frames: [[1], [1, 2]] } } })).toBeNull();
        expect(femAnimationOf({ metadata: { animation: { times: [0, 1], frames: [[1], [NaN]] } } })).toBeNull();
        // without a duration: 8 s
        expect(femAnimationOf({ metadata: { animation: { times: [0, 1], frames: [[1], [2]] } } })?.duration).toBe(8);
    });

    it("mixes the two frames around an instant", () => {
        const a = transient();
        expect(femAnimationFrame(a, -1)).toEqual([1, 0, 0]);
        expect(femAnimationFrame(a, 0.25)).toEqual([0.75, 0.25, 0]);
        expect(femAnimationFrame(a, 1.5)).toEqual([0, 0.5, 0.5]);
        expect(femAnimationFrame(a, 5)).toEqual([0, 0, 1]);
    });

    it("advances with the speed, starting again in a loop or stopping at the end", () => {
        const a = transient();
        // 4 s of playback for 2 s of analysis
        expect(femAnimationAdvance(a, 0, 1, 1, true)).toEqual({ time: 0.5, ended: false });
        expect(femAnimationAdvance(a, 0, 1, 2, true)).toEqual({ time: 1, ended: false });
        expect(femAnimationAdvance(a, 1.5, 2, 1, true).time).toBeCloseTo(0.5);
        expect(femAnimationAdvance(a, 1.5, 2, 1, false)).toEqual({ time: 2, ended: true });
    });

    it("tells the instant, or the phase of a mode", () => {
        expect(femAnimationLabel(transient(), 1.2345)).toBe("t = 1.23 s");
        const hours = femAnimationOf({ metadata: { animation: { times: [0, 43200], frames: [[1], [0]] } } })!;
        expect(femAnimationLabel(hours, 9000)).toBe("t = 2.5 h");
        const minutes = femAnimationOf({ metadata: { animation: { times: [0, 1800], frames: [[1], [0]] } } })!;
        expect(femAnimationLabel(minutes, 900)).toBe("t = 15.0 min");
        const mode = femAnimationOf({
            metadata: { animation: { kind: "mode", mode: 2, frequency: 3.2104, times: [0, 0.5], frames: [[0], [0]], duration: 2 } },
        })!;
        expect(femAnimationLabel(mode, 0.125)).toBe("Mode 2 · 3.21 Hz · 90°");
        const buckling = femAnimationOf({
            metadata: { animation: { kind: "mode", mode: 1, factor: 442.21, times: [0, 2], frames: [[0], [0]] } },
        })!;
        expect(femAnimationLabel(buckling, 0.5)).toBe("Buckling mode 1 · factor 442.2");
    });

    it("tells the load factor of a static path, mixed between its steps", () => {
        const path = femAnimationOf({
            metadata: { animation: { kind: "path", times: [0, 1, 2], loads: [0, 0.66, 0.4], frames: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] } },
        })!;
        expect(path.kind).toBe("path");
        expect(femAnimationLabel(path, 0)).toBe("Load × 0.000 · 1/3");
        expect(femAnimationLabel(path, 1.5)).toBe("Load × 0.530 · 3/3");
        expect(femAnimationLabel(path, 2)).toBe("Load × 0.400 · 3/3");
        expect(femAnimationFrame(path, 0.5)).toEqual([0.5, 0.5, 0]);
        // without a load for each frame it is a transient
        const bad = femAnimationOf({ metadata: { animation: { kind: "path", times: [0, 1], loads: [0], frames: [[1], [0]] } } })!;
        expect(bad.kind).toBe("transient");
    });
});

describe("results of a single state", () => {
    const data = {
        metadata: { resultFields: [{ resultName: "Disp_Z" }, { resultName: "Von_Mises" }] },
        meshResults: [{ resultFields: { Disp_Z: { numberOfModes: 2, defaultModalValues: [1, 0.5] }, Von_Mises: { numberOfModes: 2, defaultModalValues: [1, 0] } } }],
    };
    it("go from 0 to their size", () => {
        expect(femAnimationOf(data)).toBeNull();
        const a = femScaleAnimation(data)!;
        expect(femAnimationFrame(a, 0.25)).toEqual([0.25]);
        expect(femAnimationRest(a)).toBe(1);
        expect(femAnimationLabel(a, 0.5)).toBe("Result × 0.50");
        expect(femScaleAnimation(null)).toBeNull();
        expect(femScaleAnimation({ metadata: { resultFields: [] }, meshResults: [] })).toBeNull();
    });
    it("are scaled from what the messages gave, if it is of this model", () => {
        expect(scaledModalValues(data, 0, { Disp_Z: [4, 2], Von_Mises: [3] }, 0.5)).toEqual({ Disp_Z: [2, 1], Von_Mises: [0.5, 0] });
        expect(scaledModalValues(data, 3, undefined, 0.5)).toEqual({});
    });
});

describe("the bar of the FEM animation", () => {
    afterEach(() => vi.useRealTimers());

    it("shows an instant chosen, and plays the frames until it is paused", () => {
        vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
        const onFrame = vi.fn();
        render(<FemAnimationBar animation={transient()} onFrame={onFrame} />);
        // before playing, the last instant
        expect(screen.getByText("t = 2.00 s")).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText("Instant"), { target: { value: "0.5" } });
        expect(onFrame).toHaveBeenLastCalledWith([0.5, 0.5, 0], expect.any(Number));
        expect(screen.getByText("t = 0.50 s")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Play" }));
        act(() => {
            vi.advanceTimersByTime(1000);
        });
        const calls = onFrame.mock.calls.length;
        expect(calls).toBeGreaterThan(5);
        // 1 s of playback is 0.5 s of analysis
        const label = screen.getByText(/^t = /).textContent!;
        expect(Number(label.slice(4, -2))).toBeCloseTo(1, 1);
        fireEvent.click(screen.getByRole("button", { name: "Pause" }));
        act(() => {
            vi.advanceTimersByTime(1000);
        });
        expect(onFrame.mock.calls.length).toBe(calls);
    });

    it("stops at the end without the loop, and plays again from the start", () => {
        vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
        const onFrame = vi.fn();
        render(<FemAnimationBar animation={transient()} onFrame={onFrame} />);
        fireEvent.click(screen.getByRole("button", { name: "Loop" }));
        expect(screen.getByRole("button", { name: "Loop" })).toHaveAttribute("aria-pressed", "false");
        fireEvent.change(screen.getByLabelText("Speed"), { target: { value: "4" } });
        // at the end: from the start
        fireEvent.click(screen.getByRole("button", { name: "Play" }));
        expect(onFrame).toHaveBeenCalledWith([1, 0, 0], expect.any(Number));
        act(() => {
            vi.advanceTimersByTime(2000);
        });
        expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
        expect(onFrame).toHaveBeenLastCalledWith([0, 0, 1], expect.any(Number));
    });

    it("is played by the AI agent, and tells it what it shows", () => {
        vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
        const onFrame = vi.fn();
        const { unmount } = render(<FemAnimationBar animation={transient()} onFrame={onFrame} />);
        expect(animationStatus()).toMatchObject({ kind: "transient", playing: false, instant: "t = 2.00 s", speed: 1, loop: true });
        // at the end, with the loop: it plays on
        act(() => {
            sendAnimationCommand({ action: "play", speed: 3 });
        });
        expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
        expect(screen.getByLabelText("Speed")).toHaveValue("4");
        expect(animationStatus()?.playing).toBe(true);
        act(() => {
            sendAnimationCommand({ action: "pause", time: 0.5 });
        });
        expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
        expect(screen.getByText("t = 0.50 s")).toBeInTheDocument();
        expect(onFrame).toHaveBeenLastCalledWith([0.5, 0.5, 0], expect.any(Number));
        act(() => {
            sendAnimationCommand({ action: "stop", loop: false });
        });
        expect(screen.getByText("t = 0.00 s")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Loop" })).toHaveAttribute("aria-pressed", "false");
        unmount();
        expect(animationStatus()).toBeNull();
    });

    it("takes a command that came before it (the agent went to its slide)", () => {
        vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
        expect(sendAnimationCommand({ action: "play" })).toBe(false);
        render(<FemAnimationBar animation={transient()} onFrame={vi.fn()} />);
        expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    });

    it("goes along one of the variables of the results, with the values of the others", () => {
        const onFrame = vi.fn();
        const onVariable = vi.fn();
        const a = {
            ...{ kind: "parameter", times: [0, 100, 300], frames: [], duration: 8, loop: false, units: "Pa", rest: 140, variable: "w" },
            variables: [{ name: "p", label: "Inflation" }, { name: "w", label: "Wind" }],
            detailAt: (t: number) => `p = 300 Pa${t === 140 ? " · interpolated" : ""}`,
        };
        render(<FemAnimationBar animation={a} notice="not calculated together" onFrame={onFrame} onVariable={onVariable} />);
        expect(screen.getByText("140.0 Pa")).toBeInTheDocument();
        expect(screen.getByText("p = 300 Pa · interpolated")).toBeInTheDocument();
        expect(screen.getByRole("status")).toHaveTextContent("not calculated together");
        expect(animationStatus()?.instant).toBe("140.0 Pa, with p = 300 Pa · interpolated");
        fireEvent.change(screen.getByRole("slider", { name: "w" }), { target: { value: "300" } });
        expect(onFrame).toHaveBeenLastCalledWith([], 300);
        fireEvent.change(screen.getByLabelText("Variable"), { target: { value: "p" } });
        expect(onVariable).toHaveBeenCalledWith("p");
    });

    it("plays at the speed of the bar nearest to the one asked", () => {
        expect([0.1, 0.4, 1.2, 3, 10].map(nearestSpeed)).toEqual([0.25, 0.5, 1, 4, 4]);
    });
});
