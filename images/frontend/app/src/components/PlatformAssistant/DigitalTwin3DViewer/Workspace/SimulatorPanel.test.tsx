import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import SimulatorPanel, { PRESSED_MS, SimulationParameter } from "./SimulatorPanel";

const format: Record<string, SimulationParameter> = {
    temperature: { label: "Temperature", units: "ºC", minValue: 0, maxValue: 50, defaultValue: 20, step: 1 },
    pressure: { label: "Pressure", units: "bar", minValue: 0, maxValue: 10, defaultValue: 1, step: 0.5 },
};

const props = () => ({
    format,
    values: { temperature: 25 } as Record<string, number>,
    simulating: false,
    onChange: vi.fn(),
    onToggleSimulation: vi.fn(),
    onGetLastMeasurements: vi.fn(),
});

describe("Simulator panel", () => {
    it("shows a slider per parameter, with the values being simulated or the defaults", () => {
        const p = props();
        render(<SimulatorPanel {...p} />);
        expect(screen.getByText("Temperature")).toBeInTheDocument();
        expect(screen.getByText("Pressure")).toBeInTheDocument();
        expect(screen.getByRole("status")).toHaveTextContent("Showing the sensors' measurements");
        fireEvent.click(screen.getByRole("button", { name: "Reset to default values" }));
        expect(p.onChange).toHaveBeenCalledWith({ temperature: 20, pressure: 1 });
        fireEvent.click(screen.getByRole("button", { name: "Get last measurements" }));
        expect(p.onGetLastMeasurements).toHaveBeenCalled();
    });

    it("shows a list as a drop-down, and sends the text chosen", () => {
        const p = props();
        const list: Record<string, SimulationParameter> = {
            ...format,
            edges: { type: "list", label: "Edges", options: ["simply supported", "clamped"], defaultValue: "simply supported" },
        };
        render(<SimulatorPanel {...p} format={list} />);
        const select = screen.getByLabelText("Edges") as HTMLSelectElement;
        expect(select.value).toBe("simply supported");
        fireEvent.change(select, { target: { value: "clamped" } });
        expect(p.onChange).toHaveBeenCalledWith({ temperature: 25, pressure: 1, edges: "clamped" });
        fireEvent.click(screen.getByRole("button", { name: "Reset to default values" }));
        expect(p.onChange).toHaveBeenLastCalledWith({ temperature: 20, pressure: 1, edges: "simply supported" });
    });

    it("shows a button that is pressed only while the simulation runs", () => {
        const p = props();
        const onPress = vi.fn();
        const withButton: Record<string, SimulationParameter> = { ...format, save: { type: "button", label: "Save in 3D" } };
        const { rerender } = render(<SimulatorPanel {...p} format={withButton} onPress={onPress} />);
        expect(screen.getByRole("button", { name: "Save in 3D" })).toBeDisabled();
        rerender(<SimulatorPanel {...p} format={withButton} onPress={onPress} simulating />);
        fireEvent.click(screen.getByRole("button", { name: "Save in 3D" }));
        expect(onPress).toHaveBeenCalledWith("save");
        fireEvent.click(screen.getByRole("button", { name: "Reset to default values" }));
        expect(p.onChange).toHaveBeenLastCalledWith({ temperature: 20, pressure: 1, save: 0 });
    });

    it("marks a button for a moment after each press", () => {
        vi.useFakeTimers();
        try {
            const buttons: Record<string, SimulationParameter> = { start: { type: "button", label: "Start" }, stop: { type: "button", label: "Stop" } };
            render(<SimulatorPanel {...props()} format={buttons} onPress={vi.fn()} simulating />);
            const start = screen.getByRole("button", { name: "Start" });
            fireEvent.click(start);
            expect(start).toHaveAttribute("data-pressed", "true");
            expect(screen.getByRole("button", { name: "Stop" })).toHaveAttribute("data-pressed", "false");
            // pressed again: the moment begins again
            act(() => void vi.advanceTimersByTime(PRESSED_MS - 100));
            fireEvent.click(start);
            act(() => void vi.advanceTimersByTime(PRESSED_MS - 100));
            expect(start).toHaveAttribute("data-pressed", "true");
            act(() => void vi.advanceTimersByTime(100));
            expect(start).toHaveAttribute("data-pressed", "false");
        } finally {
            vi.useRealTimers();
        }
    });

    it("starts and stops the simulation", () => {
        const p = props();
        const { rerender } = render(<SimulatorPanel {...p} />);
        fireEvent.click(screen.getByRole("button", { name: /Start simulation/ }));
        expect(p.onToggleSimulation).toHaveBeenCalledTimes(1);
        rerender(<SimulatorPanel {...p} simulating />);
        expect(screen.getByRole("status")).toHaveTextContent("Sending simulated values to the digital twin");
        fireEvent.click(screen.getByRole("button", { name: /Stop simulation/ }));
        expect(p.onToggleSimulation).toHaveBeenCalledTimes(2);
    });

    it("lets an editor choose who sees the results, and says why somebody cannot simulate", () => {
        const p = props();
        const onSharedChange = vi.fn();
        const { rerender } = render(<SimulatorPanel {...p} simulating onSharedChange={onSharedChange} />);
        expect(screen.getByRole("status")).toHaveTextContent("only you see the results");
        expect(screen.getByRole("button", { name: "Only me" })).toHaveAttribute("aria-pressed", "true");
        fireEvent.click(screen.getByRole("button", { name: "Everyone" }));
        expect(onSharedChange).toHaveBeenCalledWith(true);
        rerender(<SimulatorPanel {...p} simulating shared onSharedChange={onSharedChange} />);
        expect(screen.getByRole("status")).toHaveTextContent("everyone sees the results");
        // a Viewer
        rerender(<SimulatorPanel {...p} blocked="No View tab listens to it." />);
        expect(screen.queryByRole("button", { name: "Everyone" })).toBeNull();
        expect(screen.getByRole("button", { name: /Start simulation/ })).toBeDisabled();
        expect(screen.getByText("No View tab listens to it.")).toBeInTheDocument();
    });

    it("says when the twin has no format", () => {
        render(<SimulatorPanel {...props()} format={{}} canEdit />);
        expect(screen.getByText(/This digital twin has no simulator format\. Write its parameters with the Edit icon .* with its Upload icon/)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /Start simulation/ })).toBeNull();
    });
});
