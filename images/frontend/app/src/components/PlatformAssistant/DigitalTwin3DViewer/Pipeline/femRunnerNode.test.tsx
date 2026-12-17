import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { SignalNodeSettings } from "./SignalNodesSettings";
import { SIGNAL_DEFAULT_SETTINGS, femRunnerProblems, isSignalNode, signalProblems } from "./signalNodes";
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
});
