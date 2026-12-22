import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { SignalNodeSettings } from "./SignalNodesSettings";
import { SIGNAL_DEFAULT_SETTINGS, isSignalNode, sensorFieldProblems, signalProblems } from "./signalNodes";
import { NODE_HELP } from "./nodeHelp";

describe("Sensor field node", () => {
    it("is a signal node with valid defaults and help", () => {
        expect(isSignalNode("SensorField")).toBe(true);
        expect(signalProblems("SensorField", SIGNAL_DEFAULT_SETTINGS.SensorField)).toEqual([]);
        expect(NODE_HELP.SensorField.description).toMatch(/inverse distance/);
    });

    it("checks its settings like pipelines", () => {
        const v = [{ name: "t", path: "t" }];
        expect(sensorFieldProblems({ variables: [] })[0]).toMatch(/1 to 8/);
        expect(sensorFieldProblems({ variables: [{ name: "t", path: "t" }, { name: "t", path: "u" }] })[0]).toMatch(/name of its own/);
        expect(sensorFieldProblems({ variables: [{ name: "t", path: "" }] })[0]).toMatch(/path of its value/);
        expect(sensorFieldProblems({ variables: v, cells: 200 })[0]).toMatch(/2 to 100/);
        expect(sensorFieldProblems({ variables: v, center: "point" })[0]).toMatch(/longitude and latitude/);
        expect(sensorFieldProblems({ variables: v, keepTimes: 0 })[0]).toMatch(/1 to 500/);
        expect(sensorFieldProblems({ variables: v, center: "asset", radiusKm: 2 })).toEqual([]);
    });

    it("edits its variables", () => {
        const Harness = () => {
            const [s, setS] = useState<Record<string, any>>({ ...SIGNAL_DEFAULT_SETTINGS.SensorField });
            return (
                <>
                    <SignalNodeSettings type="SensorField" formData={s} onChange={(k, v) => setS((p) => ({ ...p, [k]: v }))} topicRefs={[]} />
                    <span data-testid="variables">{JSON.stringify(s.variables)}</span>
                </>
            );
        };
        render(<Harness />);
        fireEvent.click(screen.getByText("+ Add variable"));
        fireEvent.change(screen.getByLabelText("Name of variable 2"), { target: { value: "wind" } });
        fireEvent.change(screen.getByLabelText("Path of variable 2"), { target: { value: "windSpeed" } });
        fireEvent.change(screen.getByLabelText("Direction of variable 2"), { target: { value: "windDirection" } });
        expect(JSON.parse(screen.getByTestId("variables").textContent!)[1]).toEqual({ name: "wind", path: "windSpeed", directionPath: "windDirection" });
        fireEvent.click(screen.getByLabelText("Remove variable 1"));
        expect(JSON.parse(screen.getByTestId("variables").textContent!)).toHaveLength(1);
    });
});
