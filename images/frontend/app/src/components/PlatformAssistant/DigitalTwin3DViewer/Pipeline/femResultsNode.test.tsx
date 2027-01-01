import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { SignalNodeSettings } from "./SignalNodesSettings";
import { NODE_HELP } from "./nodeHelp";
import { nodeViewProblem } from "./pipelineNodeClasses";
import { femResultsProblems, isSignalNode, SIGNAL_DEFAULT_SETTINGS, signalProblems } from "./signalNodes";

vi.mock("../../../../contexts/authContext", () => ({ useAuthState: () => ({ accessToken: "a", refreshToken: "r" }), useAuthDispatch: () => vi.fn() }));
vi.mock("../FemModels/femModelsApi", () => ({
    listFemModels: async () => [{ id: "m1", name: "tower", title: "The tower", version: { version: 2, summary: { modelGroups: { foot: {} }, sets: { tip: 1 } } } }],
    listFemModelVersions: async () => [{ version: 2, state: "ready", note: "", summary: { modelGroups: { foot: {} }, sets: { tip: 1 } } }],
}));

describe("FEM Results node", () => {
    it("is known, has its help and may be in a View tab", () => {
        expect(isSignalNode("FemResults")).toBe(true);
        expect(signalProblems("FemResults", SIGNAL_DEFAULT_SETTINGS.FemResults)).toEqual([]);
        expect(nodeViewProblem("FemResults", SIGNAL_DEFAULT_SETTINGS.FemResults)).toBeNull();
        expect(NODE_HELP).toHaveProperty("FemResults");
    });

    it("checks its values as pipelines does", () => {
        const value = (more = {}) => femResultsProblems({ values: [{ name: "a", field: "uz", ...more }] });
        expect(value()).toEqual([]);
        expect(value({ scale: "1e-6", check: "<", limit: "235" })).toEqual([]);
        expect(value({ name: "a.b" })[0]).toMatch(/without points/);
        expect(value({ field: " " })[0]).toMatch(/needs its result/);
        expect(value({ scale: "0" })[0]).toMatch(/scale/);
        expect(value({ check: "<" })[0]).toMatch(/compared/);
        expect(value({ check: "<", limit: 1, statistic: "series" })[0]).toMatch(/greatest value/);
        expect(femResultsProblems({ source: "model" })[0]).toMatch(/Choose the FEM model/);
        expect(femResultsProblems({ values: [{ name: "a", field: "uz" }, { name: "a", field: "ux" }] })[0]).toMatch(/two values/);
    });

    it("suggests the groups of the model and adds values", async () => {
        const onChange = vi.fn();
        const settings = { source: "model", model: "tower", version: 0, values: [{ name: "top", field: "uz", group: "tip", statistic: "abs" }] };
        const { container } = render(
            <QueryClientProvider client={new QueryClient()}>
                <SignalNodeSettings type="FemResults" formData={settings} onChange={onChange} topicRefs={[]} twin={{ groupId: "1" as any, digitalTwinId: "2" as any }} />
            </QueryClientProvider>,
        );
        expect(await screen.findByRole("option", { name: "The tower (tower)" })).toBeTruthy();
        await vi.waitFor(() => expect([...container.querySelectorAll("datalist")][1].querySelectorAll("option")).toHaveLength(2));
        fireEvent.change(screen.getByLabelText("Check"), { target: { value: "<" } });
        expect(onChange).toHaveBeenCalledWith("values", [{ name: "top", field: "uz", group: "tip", statistic: "abs", check: "<" }]);
        fireEvent.click(screen.getByRole("button", { name: "Add a value" }));
        expect(onChange.mock.calls[1][1]).toHaveLength(2);
        fireEvent.click(screen.getByRole("button", { name: "Remove the value top" }));
        expect(onChange).toHaveBeenLastCalledWith("values", []);
    });
});
