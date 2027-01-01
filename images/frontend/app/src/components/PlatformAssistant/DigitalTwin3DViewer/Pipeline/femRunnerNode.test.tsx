import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { SignalNodeSettings } from "./SignalNodesSettings";
import {
    SIGNAL_DEFAULT_SETTINGS,
    FEM_JSON_EXAMPLE,
    cfdHeightsOf,
    femJsonProblems,
    twinParameterProblem,
    femRunnerProblems,
    isSignalNode,
    parseFemPlaceholders,
    signalProblems,
    windHeightsOf,
} from "./signalNodes";
import { NODE_HELP } from "./nodeHelp";

describe("FEM Runner node", () => {
    it("is a signal node with valid defaults and help", () => {
        expect(isSignalNode("FemRunner")).toBe(true);
        expect(signalProblems("FemRunner", SIGNAL_DEFAULT_SETTINGS.FemRunner)).toEqual([]);
        expect(NODE_HELP.FemRunner.description).toMatch(/FEM runner/);
    });

    it("checks its settings like pipelines", () => {
        expect(femRunnerProblems({ fem: "beam" })[0]).toMatch(/needs the slide/);
        expect(femRunnerProblems({ slide: "s1", fem: "a b" })[0]).toMatch(/letters/);
        expect(femRunnerProblems({ kind: "solve", slide: "s1" })[0]).toMatch(/numbers/);
        expect(femRunnerProblems({ kind: "parametric", slide: "s1", fem: "beam", onNew: "queue" })).toEqual([]);
    });

    it("edits what happens with a new message", () => {
        const Harness = () => {
            const [s, setS] = useState<Record<string, any>>({ ...SIGNAL_DEFAULT_SETTINGS.FemRunner });
            return (
                <>
                    <SignalNodeSettings type="FemRunner" formData={s} onChange={(k, v) => setS((p) => ({ ...p, [k]: v }))} topicRefs={[]} />
                    <span data-testid="onNew">{s.onNew}</span>
                </>
            );
        };
        render(<Harness />);
        fireEvent.change(screen.getByLabelText("On a new message"), { target: { value: "queue" } });
        expect(screen.getByTestId("onNew").textContent).toBe("queue");
        fireEvent.change(screen.getByLabelText("FEM model"), { target: { value: "beam" } });
        expect(screen.getByRole("alert").textContent).toMatch(/needs the slide/);
    });

    it("reads the placeholders of a FEM JSON", () => {
        const { placeholders, error } = parseFemPlaceholders('{"a": {{dev2pdb_1.cyclesPerHour|0}}, "b": "{{payload.sensors.*.t}}", "c": "{{dtm2pdb_2/power/dc.v|[1, 2]}}", "d": "{{sim2dtm|steel}}"}');
        expect(error).toBeUndefined();
        expect(placeholders.map((p) => [p.source, p.path, p.hasDefault, p.defaultValue])).toEqual([
            ["dev2pdb_1", ".cyclesPerHour", true, 0],
            ["payload", ".sensors.*.t", false, undefined],
            ["dtm2pdb_2", "/power/dc.v", true, [1, 2]],
            ["sim2dtm", "", true, "steel"],
        ]);
        expect(parseFemPlaceholders('{"a": {{1x.y}}}').error).toMatch(/must start with payload/);
        expect(parseFemPlaceholders('{"a": {{dev2pdb_1.y}').error).toMatch(/without its/);
    });

    it("checks a FEM JSON as pipelines does", () => {
        expect(femJsonProblems(FEM_JSON_EXAMPLE, ["dev2pdb_1"])).toEqual([]);
        expect(femJsonProblems(FEM_JSON_EXAMPLE, [])[0]).toMatch(/dev2pdb_1 is not a topic reference/);
        expect(femJsonProblems('{"name": "case {{payload.id}}", "q": {{payload.q}}}', [])).toEqual([]);
        expect(femJsonProblems('{"q": {{payload.q}}', [])[0]).toMatch(/not JSON/);
        expect(femJsonProblems("[1]", [])[0]).toMatch(/JSON object/);
        expect(femJsonProblems("  ", [])[0]).toMatch(/empty/);
        expect(femRunnerProblems({ modelSource: "node", kind: "parametric", femJson: "{}" })[0]).toMatch(/viewer or solve/);
        expect(femRunnerProblems({ modelSource: "node", kind: "solve", femJson: "" })[0]).toMatch(/FEM JSON tab/);
    });

    it("chooses the FEM JSON in the node, with its interval", () => {
        const Harness = () => {
            const [s, setS] = useState<Record<string, any>>({ ...SIGNAL_DEFAULT_SETTINGS.FemRunner, kind: "parametric" });
            return (
                <>
                    <SignalNodeSettings type="FemRunner" formData={s} onChange={(k, v) => setS((p) => ({ ...p, [k]: v }))} topicRefs={[]} />
                    <span data-testid="kind">{s.kind}</span>
                </>
            );
        };
        render(<Harness />);
        expect(screen.getByText(/when payload.fem_runner_type does not say it/)).toBeTruthy();
        expect(screen.queryByText(/Minimum interval/)).toBeNull();
        fireEvent.change(screen.getByLabelText("Model"), { target: { value: "node" } });
        expect(screen.getByTestId("kind").textContent).toBe("viewer");
        expect(screen.getByText(/Minimum interval/)).toBeTruthy();
        expect(screen.getByText(/Write the model in the FEM JSON tab/)).toBeTruthy();
    });

    it("simulates a flood on the terrain of its slide", () => {
        expect(femRunnerProblems({ ...SIGNAL_DEFAULT_SETTINGS.FemRunner, kind: "flood" })[0]).toMatch(/needs the slide/);
        expect(femRunnerProblems({ ...SIGNAL_DEFAULT_SETTINGS.FemRunner, kind: "flood", slide: "slide-2" })).toEqual([]);
        expect(femRunnerProblems({ kind: "flood", slide: "slide-2:f1" })[0]).toMatch(/needs the slide/);
        expect(femRunnerProblems({ kind: "flood", slide: "slide-2", fem: "beam" })[0]).toMatch(/geo sets, not a FEM model/);
        expect(femRunnerProblems({ kind: "flood", slide: "slide-2", manning: 2 })[0]).toMatch(/Manning/);
        expect(femRunnerProblems({ kind: "flood", slide: "slide-2", floodSet: "a".repeat(37) })[0]).toMatch(/36 at most/);
        expect(femRunnerProblems({ kind: "flood", slide: "slide-2", outputMinutes: 0.5 })[0]).toMatch(/every minute/);
        expect(NODE_HELP.FemRunner.params?.some((p) => p.name === "Flood")).toBe(true);
        const Harness = () => {
            const [s, setS] = useState<Record<string, any>>({ ...SIGNAL_DEFAULT_SETTINGS.FemRunner, slide: "slide-2" });
            return (
                <>
                    <SignalNodeSettings type="FemRunner" formData={s} onChange={(k, v) => setS((p) => ({ ...p, [k]: v }))} topicRefs={[]} />
                    <span data-testid="edges">{s.edges}</span>
                </>
            );
        };
        render(<Harness />);
        expect(screen.queryByLabelText("Edges")).toBeNull();
        fireEvent.change(screen.getByLabelText("Type"), { target: { value: "flood" } });
        fireEvent.change(screen.getByLabelText("Edges"), { target: { value: "closed" } });
        expect(screen.getByTestId("edges").textContent).toBe("closed");
        expect(screen.queryByLabelText("FEM model")).toBeNull();
        expect(screen.queryByLabelText("Model")).toBeNull();
    });

    it("adjusts the wind of a forecast to the terrain of its slide", () => {
        expect(femRunnerProblems({ ...SIGNAL_DEFAULT_SETTINGS.FemRunner, kind: "wind" })[0]).toMatch(/needs the slide/);
        expect(femRunnerProblems({ ...SIGNAL_DEFAULT_SETTINGS.FemRunner, kind: "wind", slide: "slide-2" })).toEqual([]);
        expect(femRunnerProblems({ kind: "wind", slide: "slide-2", fem: "beam" })[0]).toMatch(/geo set, not a FEM model/);
        expect(femRunnerProblems({ kind: "wind", slide: "slide-2", windHeights: "50, 10" })[0]).toMatch(/growing/);
        expect(femRunnerProblems({ kind: "wind", slide: "slide-2", roughness: 5 })[0]).toMatch(/roughness/);
        expect(femRunnerProblems({ kind: "wind", slide: "slide-2", layers: 2 })[0]).toMatch(/layers/);
        expect(femRunnerProblems({ kind: "wind", slide: "slide-2", windHours: 0 })[0]).toMatch(/hours/);
        expect(windHeightsOf("10, 50 ;100")).toEqual([10, 50, 100]);
        expect(windHeightsOf("")).toBeNull();
        expect(NODE_HELP.FemRunner.params?.some((p) => p.name === "Wind")).toBe(true);
        render(<SignalNodeSettings type="FemRunner" formData={{ ...SIGNAL_DEFAULT_SETTINGS.FemRunner, kind: "wind", slide: "slide-2" }} onChange={() => {}} topicRefs={[]} />);
        expect(screen.getByText("Roughness length z0 (m)")).toBeTruthy();
        expect(screen.getByText("Only when the winds change")).toBeTruthy();
        expect(screen.queryByLabelText("FEM model")).toBeNull();
        expect(screen.queryByLabelText("Edges")).toBeNull();
    });

    it("loads a model with the pressures of OpenFOAM", () => {
        const viewer = { ...SIGNAL_DEFAULT_SETTINGS.FemRunner, kind: "viewer" as const, cfdLoads: true };
        expect(femRunnerProblems(viewer)[0]).toMatch(/origin of the model/);
        const placed = { ...viewer, cfdLoadLon: -0.4185, cfdLoadLat: 39.4268 };
        expect(femRunnerProblems(placed)).toEqual([]);
        expect(femRunnerProblems({ ...placed, cfdLoadGust: 9 })[0]).toMatch(/gust factor/);
        expect(femRunnerProblems({ ...placed, cfdLoadKey: "abc" })[0]).toMatch(/key of the cases/);
        expect(femRunnerProblems({ ...placed, cfdLoadElements: "[1," })[0]).toMatch(/selector in JSON/);
        expect(femRunnerProblems({ ...placed, cfdLoadElements: "walls" })).toEqual([]);
        expect(femRunnerProblems({ ...placed, cfdLoadScene: "warehouse" })).toEqual([]);
        expect(femRunnerProblems({ ...placed, cfdLoadScene: "a b" })[0]).toMatch(/scene of the model/);
        expect(femRunnerProblems({ ...viewer, kind: "parametric" })).toEqual([]);
        expect(NODE_HELP.FemRunner.params?.some((p) => p.name === "Loads of the wind of OpenFOAM")).toBe(true);
        render(<SignalNodeSettings type="FemRunner" formData={placed} onChange={() => {}} topicRefs={[]} />);
        expect(screen.getByText("Bearing of its y axis (°)")).toBeTruthy();
        expect(screen.getByText("Cp inside")).toBeTruthy();
    });

    it("offers the transient method of the wind around buildings, with its warning and its turbulence", () => {
        const cfd = { ...SIGNAL_DEFAULT_SETTINGS.FemRunner, kind: "cfd_wind" as const, slide: "map" };
        const onChange = vi.fn();
        const { rerender } = render(<SignalNodeSettings type="FemRunner" formData={cfd} onChange={onChange} topicRefs={[]} />);
        expect(screen.getByText("Iterations")).toBeTruthy();
        expect(screen.queryByText("Turbulence of the wind that arrives")).toBeNull();
        fireEvent.change(screen.getByLabelText("Method"), { target: { value: "les" } });
        expect(onChange).toHaveBeenCalled();
        rerender(<SignalNodeSettings type="FemRunner" formData={{ ...cfd, cfdMethod: "les" }} onChange={onChange} topicRefs={[]} />);
        expect(screen.queryByText("Iterations")).toBeNull();
        expect(screen.getByText("Turbulence of the wind that arrives")).toBeTruthy();
        expect(screen.getByText(/8 to 12 hours/)).toBeTruthy();
    });

    it("calculates the wind around buildings with OpenFOAM", () => {
        const cfd = { ...SIGNAL_DEFAULT_SETTINGS.FemRunner, kind: "cfd_wind" as const };
        expect(femRunnerProblems(cfd)[0]).toMatch(/needs the slide/);
        expect(femRunnerProblems({ ...cfd, slide: "map" })).toEqual([]);
        expect(femRunnerProblems({ ...cfd, slide: "map", fem: "beam" })[0]).toMatch(/geo set, not a FEM model/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdSource: "geojson" })[0]).toMatch(/GeoJSON of the buildings/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdSource: "geojson", cfdGeojson: "{nope" })[0]).toMatch(/not JSON/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdSource: "scene" })[0]).toMatch(/origin of the scene/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdRadius: 5000, cfdResolution: 1 })[0]).toMatch(/million cells/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdDirections: 40 })[0]).toMatch(/directions/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdHeights: "10, 1.75" })[0]).toMatch(/growing/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdComfortYears: 50 })[0]).toMatch(/years of ERA5/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdComfortSet: "a b" })[0]).toMatch(/geo set of the comfort/);
        const scenes = '[{"slide": "warehouse", "lon": -0.4186, "lat": 39.4266, "bearing": 0}, {"slide": "tanks", "lon": -0.4179, "lat": 39.4271, "z": 52}]';
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdSource: "scene", cfdScenes: scenes })).toEqual([]);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdScenes: "[{" })[0]).toMatch(/scenes are not JSON/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdScenes: '[{"slide": "a", "lon": 1}]' })[0]).toMatch(/scene 1 needs/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdScenes: '[{"slide": "a", "lon": 1, "lat": 2, "z": 20000}]' })[0]).toMatch(/elevation of the origin/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdScenes: '[{"slide": "a", "lon": 1, "lat": 2, "x": 1}]' })[0]).toMatch(/x is not known/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdTerrainSet: "a b" })[0]).toMatch(/terrain is the name/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdTerrainSet: "mdt" })).toEqual([]);
        const les = { ...cfd, slide: "map", cfdMethod: "les" as const };
        expect(femRunnerProblems({ ...les, cfdInletTurbulence: "0.2, 0.15, 0.12" })).toEqual([]);
        expect(femRunnerProblems({ ...les, cfdInletTurbulence: "0.2, 0.15" })[0]).toMatch(/three numbers/);
        expect(femRunnerProblems({ ...les, cfdTerrainSet: "mdt" })).toEqual([]);
        expect(femRunnerProblems({ ...les, cfdLoadBuildings: "Nave", cfdOnly: "270, 300" })).toEqual([]);
        expect(femRunnerProblems({ ...les, cfdOnly: "45" })[0]).toMatch(/every 30°/);
        expect(femRunnerProblems({ ...les, cfdOnly: "270, 270" })[0]).toMatch(/each once/);
        expect(femRunnerProblems({ ...les, cfdOnly: "north" })[0]).toMatch(/each once/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdModelSlide: "geometry", cfdScenes: scenes })).toEqual([]);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdModelSlide: "tanks", cfdScenes: scenes })[0]).toMatch(/take another slide/);
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdModelSlide: "map", cfdSource: "scene", cfdSceneLon: 1, cfdSceneLat: 2 })[0]).toMatch(/take another slide/);
        expect(cfdHeightsOf("1.75, 10")).toEqual([1.75, 10]);
        expect(NODE_HELP.FemRunner.params?.some((p) => p.name === "Wind around buildings")).toBe(true);
        expect(NODE_HELP.FemRunner.params?.some((p) => p.name === "Comfort of the pedestrians")).toBe(true);
        render(<SignalNodeSettings type="FemRunner" formData={{ ...cfd, slide: "map", cfdSource: "scene" }} onChange={() => {}} topicRefs={[]} />);
        expect(screen.getByText("Bearing of the y axis of the scene (°)")).toBeTruthy();
        expect(screen.getByText("Only when the buildings or the winds change")).toBeTruthy();
        expect(screen.getByText("GeoJSON of more buildings")).toBeTruthy();
        expect(screen.getByText("Buildings of the pressures")).toBeTruthy();
        expect(femRunnerProblems({ ...cfd, slide: "map", cfdGeojson: "{nope" })[0]).toMatch(/not JSON/);
        expect(screen.getByLabelText("Comfort criteria")).toBeTruthy();
        // its own terrain, optional: the variable only with a set
        expect(screen.getByLabelText("Terrain")).toBeTruthy();
        expect(screen.queryByLabelText("Variable of the terrain")).toBeNull();
        expect(screen.getByText("Scenes")).toBeTruthy();
        expect(screen.queryByLabelText("Model")).toBeNull();
    });

    it("calculates a FEM model of the twin", () => {
        expect(femRunnerProblems({ modelSource: "twin" })[0]).toMatch(/Choose the FEM model/);
        expect(femRunnerProblems({ modelSource: "twin", twinModel: "tank" })).toEqual([]);
        expect(twinParameterProblem("wind", "{{dev2pdb_1.speed|0}}", ["dev2pdb_1"])).toBe("");
        expect(twinParameterProblem("wind", "[10, 20]", [])).toBe("");
        expect(twinParameterProblem("wind", "fast", [])).toMatch(/^wind: write a number/);
        expect(twinParameterProblem("wind", "{{dev2pdb_9.speed}}", [])).toMatch(/not a topic reference/);
    });

    it("keeps the model that it sends with a name", () => {
        expect(femRunnerProblems({ keepModel: "frame" })).toEqual([]);
        expect(femRunnerProblems({ keepModel: "my frame" })[0]).toMatch(/Keep as FEM model is a name/);
        // (left by a change of the other settings)
        expect(femRunnerProblems({ keepModel: "my frame", kind: "parametric" })).toEqual([]);
    });
});
