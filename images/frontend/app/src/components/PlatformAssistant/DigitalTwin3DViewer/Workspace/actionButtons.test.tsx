import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { actionProblems, freeActionName, pipelineActions } from "../Pipeline/actionNode";
import { duplicateTab } from "../Pipeline/editorTabs";
import { signalProblems, SIGNAL_DEFAULT_SETTINGS } from "../Pipeline/signalNodes";
import { SignalNodeSettings } from "../Pipeline/SignalNodesSettings";
import ActionRunsDialog from "../Pipeline/ActionRunsDialog";
import ActionButton, { ActionContext } from "./ActionButton";
import { createActionClient, type ActionClient, type ActionState } from "./actionRequests";
import { MarkdownEditor, MarkdownView } from "./MarkdownPanel";
import { createOwnSimulation, createSimulationFilter } from "./ownSimulation";
import SimulatorPanel from "./SimulatorPanel";
import { formatOf, rowsOf } from "./SimulatorFormatEditor";
import { sanitizePanelActions, sanitizeSimulatorFormat } from "./workspaceLayout";

const info = { name: "wind", description: "Wind around the yard", parameters: [{ name: "speed", type: "number", unit: "m/s" }], effects: ["costly"], estimatedTime: "20 min", minRole: "Editor", confirm: "agent" as const };

const fakeClient = (state: ActionState, launch = vi.fn().mockResolvedValue("launched")) => {
    let listener = () => undefined as void;
    let now = state;
    const client: ActionClient = {
        get: () => now,
        watch: (_name, l) => {
            listener = l;
            return () => undefined;
        },
        launch,
        close: () => undefined,
    };
    return { client, launch, change: (next: ActionState) => act(() => ((now = next), listener())) };
};

describe("The buttons of the actions", () => {
    it("launches with the values of the simulator, for its slide and its window", async () => {
        const { client, launch } = fakeClient({ info, allowed: true, running: false });
        render(
            <ActionContext.Provider value={{ client, slide: "s3", prepare: () => "w1" }}>
                <SimulatorPanel
                    format={{ speed: { label: "Speed", units: "m/s", minValue: 0, maxValue: 50, defaultValue: 25, step: 1 }, go: { type: "button", label: "Calculate", action: "wind" } }}
                    values={{ speed: 30 }}
                    simulating={false}
                    onChange={vi.fn()}
                    onToggleSimulation={vi.fn()}
                    onGetLastMeasurements={vi.fn()}
                />
            </ActionContext.Provider>,
        );
        fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
        await waitFor(() => expect(launch).toHaveBeenCalledWith("wind", { values: { speed: 30 }, slide: "s3", confirmed: false, window: "w1" }));
    });

    it("says that it runs, by whom, and how it ended", () => {
        const { client, change } = fakeClient({ info, allowed: true, running: false });
        render(
            <ActionContext.Provider value={{ client }}>
                <ActionButton action="wind" label="Calculate" />
            </ActionContext.Provider>,
        );
        change({ info, allowed: true, running: true, started: Date.now() - 65_000, by: "ana" });
        expect(screen.getByRole("status")).toHaveTextContent("Running for 1 min 5 s, by ana");
        change({ info, allowed: true, running: false, ended: { ok: false, error: "no mesh", at: 0 } });
        expect(screen.getByRole("status")).toHaveTextContent("no mesh");
    });

    it("asks for a confirmation when the action wants it, and is disabled for whom may not", async () => {
        const { client, launch, change } = fakeClient({ info: { ...info, confirm: "always" }, allowed: true, running: false });
        render(
            <ActionContext.Provider value={{ client }}>
                <ActionButton action="wind" label="Calculate" values={{ speed: 12 }} />
            </ActionContext.Provider>,
        );
        fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
        expect(launch).not.toHaveBeenCalled();
        expect(screen.getByRole("alertdialog")).toHaveTextContent("12 m/s");
        fireEvent.click(screen.getByRole("button", { name: "Launch" }));
        await waitFor(() => expect(launch).toHaveBeenCalledWith("wind", expect.objectContaining({ confirmed: true })));
        change({ info, allowed: false, running: false });
        expect(screen.getByRole("button", { name: "Calculate" })).toBeDisabled();
    });

    it("the client asks on the user's own subject and follows the events of everybody", async () => {
        const encode = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
        let push = (_: unknown) => undefined as void;
        const queue: unknown[] = [];
        const sub = {
            unsubscribe: vi.fn(),
            async *[Symbol.asyncIterator]() {
                for (;;) {
                    if (queue.length === 0) await new Promise<void>((resolve) => (push = () => resolve()));
                    yield { data: encode(queue.shift()) };
                }
            },
        };
        const request = vi.fn(async (_s: string, data: Uint8Array) => {
            const body = JSON.parse(new TextDecoder().decode(data));
            return { data: encode(body.do === "status" ? { ok: true, action: info, allowed: true, state: { running: false } } : { ok: true, runId: "r1", state: { running: true, by: "ana", started: 1 } }) };
        });
        const client = createActionClient({ subscribe: () => sub, request } as any, "ana", "action/Group_g/Topic_t");
        const changed = vi.fn();
        client.watch("wind", changed);
        await waitFor(() => expect(client.get("wind").allowed).toBe(true));
        expect(request.mock.calls[0][0]).toBe("user.ana.action.Group_g.Topic_t");
        await expect(client.launch("wind", { values: { speed: 1 } })).resolves.toBe("launched");
        expect(client.get("wind")).toMatchObject({ running: true, by: "ana" });
        queue.push({ action: "wind", event: "failed", error: "no mesh" });
        push(null);
        await waitFor(() => expect(client.get("wind")).toMatchObject({ running: false, ended: { ok: false, error: "no mesh" } }));
    });

    it("the answers of an action are shown without a simulation, and what everybody sees too", () => {
        const own = createOwnSimulation("w1");
        const filter = createSimulationFilter(own);
        const h = { get: (name: string) => (name === "Sim-Window" ? "w1" : "") } as any;
        expect(filter("dtm2sim", true, h, { a: 1 })).toBe("drop");
        own.act();
        expect(filter("dtm2sim", true, h, { a: 1 })).toBe("show");
        expect(filter("dtm2sim", false, undefined, { eventTriggerTopicType: "sim2dtm" })).toBe("show");
        own.stop();
        expect(filter("dtm2sim", true, h, { a: 1 })).toBe("drop");
    });
});

describe("Where the buttons are written", () => {
    it("the format of a simulator and the Text panel keep the action", () => {
        const format = { go: { type: "button" as const, label: "Go", action: "wind" } };
        expect(formatOf(rowsOf(format))).toEqual(format);
        expect(sanitizeSimulatorFormat(format)).toEqual(format);
        expect(sanitizeSimulatorFormat({ go: { type: "button", label: "Go", action: "no way" } })).toEqual({ go: { type: "button", label: "Go" } });
        expect(sanitizePanelActions([{ action: "wind", label: " Go ", values: { speed: 3, bad: {} } }, { action: "1", label: "x" }, null])).toEqual([{ action: "wind", label: "Go", values: { speed: 3 } }]);
        render(<MarkdownView text="" actions={[{ action: "wind", label: "Go" }]} />);
        expect(screen.getByRole("button", { name: "Go" })).toBeInTheDocument();
    });

    it("the editor of the Text panel adds a button with typed values", () => {
        const onApply = vi.fn();
        render(
            <MarkdownEditor
                panel={{ id: "p", type: "markdown", x: 0, y: 0, w: 4, h: 4 } as any}
                topics={[]}
                pipelineActions={[{ name: "wind", description: "", parameters: [{ name: "speed", type: "number", default: 25 }] }]}
                onApply={onApply}
                onDiscard={vi.fn()}
            />,
        );
        fireEvent.click(screen.getByRole("button", { name: "Add a button" }));
        fireEvent.change(screen.getByLabelText("speed"), { target: { value: "12.5" } });
        fireEvent.click(screen.getByRole("button", { name: "Apply" }));
        expect(onApply.mock.calls[0][0].actions).toEqual([{ action: "wind", label: "wind", values: { speed: 12.5 } }]);
    });
});

describe("The Action node in the editor", () => {
    const node = (name: string) => ({ id: name, type: "Action", position: { x: 0, y: 0 }, data: { label: name, nodeUid: name, settings: { ...SIGNAL_DEFAULT_SETTINGS.Action, actionName: name } } });

    it("checks its name, parameters and limits", () => {
        expect(actionProblems({ actionName: "wind", parameters: [{ name: "speed", type: "number", min: 0, max: 50, default: 25 }] })).toEqual([]);
        expect(signalProblems("Action", { actionName: "" })).toHaveLength(1);
        expect(actionProblems({ actionName: "wind", parameters: [{ name: "speed", type: "number", min: "0", max: "50", default: "60" }] })[0]).toMatch(/out of its limits/);
        expect(actionProblems({ actionName: "wind", parameters: [{ name: "speed", type: "integer", default: "1.5" }] })[0]).toMatch(/whole number/);
    });

    it("gives each one its own name", () => {
        expect(freeActionName([node("action_1")])).toBe("action_2");
        const tab = { tabUid: "t", name: "Server", class: "Operate", enabled: true, nodes: [node("wind")], edges: [], changes: 0 } as any;
        const copy = duplicateTab({ tabs: [tab], active: "t" } as any, "t");
        expect(copy.tabs.flatMap((t) => t.nodes.map((n: any) => n.data.settings.actionName)).sort()).toEqual(["wind", "wind_2"]);
        render(<SignalNodeSettings type="Action" formData={node("wind").data.settings} onChange={vi.fn()} topicRefs={[]} otherActions={["wind"]} />);
        expect(screen.getByRole("alert")).toHaveTextContent("Another Action node");
    });

    it("reads the actions of a stored pipeline, and lists what was launched", async () => {
        const stored = JSON.stringify({ tabs: [{ tabUid: "t", name: "Server", class: "Operate", enabled: true, nodes: [{ nodeUid: "a", type: "Action", settings: JSON.stringify({ actionName: "wind" }), wires: [[]] }] }] });
        expect(pipelineActions(stored).map((a) => a.name)).toEqual(["wind"]);
        render(<ActionRunsDialog onClose={vi.fn()} load={async () => [{ time: "", runId: "r", action: "wind", event: "failed", launchedBy: "ana", via: "button", parameters: { speed: 3 }, error: "no mesh", startedAt: "2026-12-31T10:00:00Z", seconds: 12 }]} />);
        expect(await screen.findByText("no mesh")).toBeInTheDocument();
        expect(screen.getByText("speed = 3")).toBeInTheDocument();
    });
});
