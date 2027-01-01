import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import FemModelsView from "./FemModelsView";
import { staleOf } from "./StaleResultsNotice";
import { SEND_AFTER_MS } from "./useModelDraft";

const api = vi.hoisted(() =>
    Object.fromEntries(
        [
            "listFemModels", "listFemModelVersions", "readFemModel", "readFemModelInfo", "saveFemModelDraft", "discardFemModelDraft",
            "saveFemModelVersion", "listFemModelRuns", "listShownRuns", "runFemModel", "pinFemModelRun", "deleteFemModelRun", "showFemModelRun",
        ].map((name) => [name, vi.fn()]),
    ),
);
vi.mock("./femModelsApi", async (original) => ({ ...(await original<object>()), ...api }));
vi.mock("./FemModelScene", () => ({ default: () => null }));

const auth = { accessToken: "a", refreshToken: "r", authDispatch: vi.fn() } as any;
const zeros = btoa("\0".repeat(12));
const view = { version: 1, dim: 3, points: zeros, nodes: btoa("\0\0\0\0"), selections: {}, symbols: [] };
const data = { problem: "structural", materials: { steel: { E: 2.1e11 } }, sections: { wall: { t: 0.01 } }, loads: [{ elements: "roof", p: 1000 }] };
const version = (n: number, more = {}) => ({
    version: n, state: "ready", origin: "gid", sourceName: "a.zip", sourceBytes: 1, problems: [], error: "", createdBy: "ann", created: "2026-12-31T10:00:00Z",
    base: 0, note: "", revision: "", summary: { nodes: 4, elements: 2, groups: { roof: { elements: 2 } }, dim: 3 }, ...more,
});
const model = (more = {}) => ({ id: "m1", name: "tank", title: "", createdBy: "", created: "", updated: "", version: version(2), draft: null, run: null, ...more });

// admin_api: the draft it has
let server: any;
const conflict = () => Object.assign(new Error("changed"), { response: { status: 409, data: { message: "changed" } } });

beforeEach(() => {
    vi.clearAllMocks();
    server = model();
    api.listFemModels.mockImplementation(async () => [server]);
    api.readFemModelInfo.mockImplementation(async () => server);
    api.listFemModelVersions.mockImplementation(async () => [version(2, { note: "thicker" }), version(1)]);
    api.readFemModel.mockImplementation(async (_g: unknown, _id: unknown, n: number) => ({
        data: n === 1 ? { ...data, sections: { wall: { t: 0.008 } } } : n === 0 ? { ...data, sections: { wall: { t: 0.5 } } } : data,
        view,
    }));
    api.saveFemModelDraft.mockImplementation(async (_g: unknown, _id: unknown, change: any) => {
        if (change.revision !== (server.draft?.revision ?? "")) throw conflict();
        server = model({ draft: version(0, { base: 2, revision: `r${api.saveFemModelDraft.mock.calls.length}` }) });
        return server;
    });
    api.saveFemModelVersion.mockImplementation(async () => (server = model({ version: version(3) })));
    api.listFemModelRuns.mockResolvedValue([]);
    api.listShownRuns.mockResolvedValue([]);
    api.runFemModel.mockResolvedValue({});
});

const onNewSlide = vi.fn();
const show = async (canEdit = true, slides = [{ scope: "s1", title: "1. Tank" }]) => {
    const onOpenSlide = vi.fn();
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <FemModelsView groupId="1" digitalTwinId="2" canEdit={canEdit} auth={auth} top={0} slides={slides} onNewSlide={onNewSlide} onOpenSlide={onOpenSlide} />
        </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: /^Properties/ });
    return onOpenSlide;
};
const thickness = async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Properties/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Sections/ }));
    fireEvent.click(screen.getByRole("button", { name: /^wall/ }));
    return screen.findByLabelText("t (sections.wall.t)");
};
const write = (field: HTMLElement, text: string) => {
    fireEvent.change(field, { target: { value: text } });
    fireEvent.blur(field);
};
const sent = () => waitFor(() => expect(api.saveFemModelDraft).toHaveBeenCalled(), { timeout: SEND_AFTER_MS + 1500 });

describe("a FEM model that an Editor changes", () => {
    it("goes to a draft, and the draft to a version", async () => {
        await show();
        const field = await thickness();
        write(field, "20 kg");
        expect(screen.getByRole("alert")).toHaveTextContent("Write a number, in m, cm, mm");
        write(field, "20 mm");
        // nothing is saved as a version before the change arrives
        expect(screen.getByRole("button", { name: "Save version" })).toBeDisabled();
        await sent();
        expect(api.saveFemModelDraft.mock.calls[0][2]).toEqual({ data: { ...data, sections: { wall: { t: 0.02 } } }, revision: "", base: 2, check: true });
        await waitFor(() => expect(screen.getByRole("button", { name: "Save version" })).toBeEnabled());
        fireEvent.click(screen.getByRole("button", { name: "Save version" }));
        fireEvent.change(screen.getByLabelText("What changed"), { target: { value: "wall of 20 mm" } });
        fireEvent.click(screen.getByRole("button", { name: "Save as version 3" }));
        await waitFor(() => expect(api.saveFemModelVersion).toHaveBeenCalledWith("1", "m1", "r1", "wall of 20 mm", auth));
        expect(await screen.findByText(/Version 3, the last one/)).toBeInTheDocument();
    });

    it("makes another draft when the one there was had come back to its version and went away", async () => {
        await show();
        const field = await thickness();
        write(field, "20 mm");
        await sent();
        // admin_api took it away, and the page does not know yet
        server = model();
        write(field, "30 mm");
        await waitFor(() => expect(api.saveFemModelDraft).toHaveBeenCalledTimes(3), { timeout: SEND_AFTER_MS + 1500 });
        expect(api.saveFemModelDraft.mock.calls[2][2]).toMatchObject({ data: { sections: { wall: { t: 0.03 } } }, revision: "", base: 2 });
        expect(screen.queryByText(/Somebody else changed/)).toBeNull();
    });

    it("is undone", async () => {
        await show();
        write(await thickness(), "0.02");
        fireEvent.click(screen.getByRole("button", { name: "Undo" }));
        await sent();
        expect(api.saveFemModelDraft.mock.calls[0][2].data).toEqual(data);
    });

    it("is not written over what somebody else changed", async () => {
        await show();
        write(await thickness(), "0.02");
        server = model({ draft: version(0, { base: 2, revision: "theirs" }) });
        expect(await screen.findByText(/Somebody else changed/, undefined, { timeout: 3000 })).toBeInTheDocument();
        expect(api.saveFemModelDraft).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
        await waitFor(() => expect(api.saveFemModelDraft).toHaveBeenCalledTimes(2));
        expect(api.saveFemModelDraft.mock.calls[1][2]).toMatchObject({ revision: "theirs", data: { sections: { wall: { t: 0.02 } } } });
    });

    it("shows the draft of the other one when it is asked to", async () => {
        await show();
        write(await thickness(), "0.02");
        server = model({ draft: version(0, { base: 2, revision: "theirs" }) });
        fireEvent.click(await screen.findByRole("button", { name: "Load theirs" }, { timeout: 3000 }));
        expect(await screen.findByDisplayValue("0.5")).toBeInTheDocument();
        expect(api.saveFemModelDraft).toHaveBeenCalledTimes(1);
    });

    it("takes loads and profiles with a form, and says its errors in their field", async () => {
        server = model({ draft: version(0, { base: 2, revision: "r0", state: "invalid", problems: [{ level: "error", path: "loads[0].p", message: "too much" }] }) });
        await show();
        fireEvent.click(screen.getByRole("button", { name: /^Loads/ }));
        fireEvent.click(screen.getByRole("button", { name: /^Shell loads/ }));
        fireEvent.click(screen.getByRole("button", { name: /^roof.*With errors|^roof/ }));
        expect(screen.getAllByText("too much").length).toBeGreaterThan(1);
        fireEvent.click(screen.getByRole("button", { name: "New: Shell loads" }));
        const form = screen.getByRole("form", { name: "New: Shell loads" });
        fireEvent.submit(form);
        expect(within(form).getByRole("alert")).toHaveTextContent("Choose its group");
        fireEvent.change(within(form).getByLabelText("Group"), { target: { value: "roof" } });
        fireEvent.change(within(form).getByLabelText("Pressure p (Pa)"), { target: { value: "2 kPa" } });
        fireEvent.submit(form);
        await sent();
        const change = api.saveFemModelDraft.mock.calls[0][2];
        expect(change.data.loads).toEqual([...data.loads, { elements: "roof", p: 2000 }]);
        expect(change.revision).toBe("r0");
    });

    it("compares its versions, and starts again from one of before", async () => {
        await show();
        fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
        fireEvent.click(await screen.findByRole("button", { name: "Changes of Version 2" }));
        expect(await screen.findByRole("list", { name: "Changes" })).toHaveTextContent("sections.wall.t0.008 m → 0.01 m");
        fireEvent.click(screen.getByRole("button", { name: "Show Version 1" }));
        fireEvent.click(await screen.findByRole("button", { name: "Edit from this version" }));
        await sent();
        expect(api.saveFemModelDraft.mock.calls[0][2]).toMatchObject({ base: 1, revision: "", data: { sections: { wall: { t: 0.008 } } } });
    });
});

describe("the calculations of a FEM model", () => {
    const run = (id: string, more = {}) => ({
        id, version: 1, state: "done", userName: "ann", slide: "s1", fem: "tank", savedToSlide: true, saveError: "", percent: 100, cpuSeconds: 30, wallSeconds: 10,
        peakMemoryMb: 2048, resultBytes: 1e6, warnings: [], error: "", pinned: false, results: "kept", createdAt: "2026-12-31T10:00:00Z", startedAt: null, finishedAt: null, ...more,
    });

    it("are asked for and shown", async () => {
        const slow = run("fj_slow0001", { state: "running", percent: 40 });
        api.listFemModelRuns.mockResolvedValue([slow, run("fj_done0001"), run("fj_old00001", { results: "removed" })]);
        api.listShownRuns.mockResolvedValue([{ slide: "s1", fem: "tank", modelId: "m1", model: "tank", version: 1, lastVersion: 2, jobId: "fj_done0001" }]);
        const onOpenSlide = await show();
        fireEvent.click(screen.getByRole("tab", { name: "Calculations" }));
        fireEvent.click(screen.getByRole("button", { name: "Calculate version 2" }));
        await waitFor(() => expect(api.runFemModel).toHaveBeenCalledWith("1", "m1", { version: 2, parameters: {}, slide: "s1", fem: "tank", maxSeconds: 0 }, auth));
        const done = within(await screen.findByTestId("run fj_done0001"));
        fireEvent.click(await done.findByRole("button", { name: "Open 1. Tank" }));
        expect(onOpenSlide).toHaveBeenCalledWith("s1");
        await waitFor(() => expect(done.getByRole("button", { name: "Repeat" })).toBeEnabled());
        await act(async () => fireEvent.click(done.getByRole("button", { name: "Repeat" })));
        expect(api.runFemModel).toHaveBeenLastCalledWith("1", "m1", { repeat: "fj_done0001", slide: "s1", fem: "tank" }, auth);
        expect(within(screen.getByTestId("run fj_old00001")).queryByRole("button", { name: "Show in a slide" })).toBeNull();
        expect(within(screen.getByTestId("run fj_slow0001")).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    });

    it("go to a new slide, the one by default when there is none", async () => {
        api.listFemModelRuns.mockResolvedValue([run("fj_done0001", { slide: "", fem: "", savedToSlide: false })]);
        api.showFemModelRun.mockRejectedValueOnce(new Error("busy")).mockResolvedValue({});
        onNewSlide.mockResolvedValue("s-new00001");
        await show(true, []);
        fireEvent.click(screen.getByRole("tab", { name: "Calculations" }));
        const done = within(await screen.findByTestId("run fj_done0001"));
        fireEvent.click(done.getByRole("button", { name: "Show in a slide" }));
        const submit = () => act(async () => fireEvent.submit(done.getByRole("form", { name: "Show in a slide" })));
        await submit();
        expect(await screen.findByText("busy")).toBeInTheDocument();
        // (trying again does not make another slide)
        await submit();
        expect(onNewSlide).toHaveBeenCalledTimes(1);
        expect(api.showFemModelRun).toHaveBeenLastCalledWith("1", "fj_done0001", { slide: "s-new00001", fem: "tank" }, auth);

        onNewSlide.mockRejectedValueOnce(new Error("no room"));
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Calculate version 2" })));
        expect(await screen.findByText("no room")).toBeInTheDocument();
        expect(api.runFemModel).not.toHaveBeenCalled();
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Calculate version 2" })));
        expect(api.runFemModel).toHaveBeenCalledWith("1", "m1", { version: 2, parameters: {}, slide: "s-new00001", fem: "tank", maxSeconds: 0 }, auth);
    });

    it("of a draft save it as a version first", async () => {
        server = model({ draft: version(0, { base: 2, revision: "r0" }) });
        await show();
        fireEvent.click(screen.getByRole("tab", { name: "Calculations" }));
        expect(screen.getByText(/saved as version 3, and that one is calculated/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Save and calculate" }));
        await waitFor(() => expect(api.runFemModel).toHaveBeenCalled());
        expect(api.saveFemModelVersion).toHaveBeenCalledWith("1", "m1", "r0", "", auth);
        expect(api.runFemModel.mock.calls[0][2]).toMatchObject({ version: 3 });
        expect(await screen.findByRole("button", { name: "Calculate version 3" })).toBeInTheDocument();
    });

    it("of a draft that cannot be calculated say why", async () => {
        server = model({ draft: version(0, { base: 2, revision: "r0", state: "invalid" }) });
        await show();
        fireEvent.click(screen.getByRole("tab", { name: "Calculations" }));
        expect(screen.getByText(/The draft has errors/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Save and calculate" })).toBeDisabled();
    });

    it("a Viewer sees the last version, without fields", async () => {
        server = model({ draft: version(0, { base: 2, revision: "r0" }) });
        api.listFemModelRuns.mockResolvedValue([run("fj_done0001")]);
        await show(false);
        expect(screen.getByText(/Version 2, the last one/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /^Properties/ }));
        fireEvent.click(screen.getByRole("button", { name: /^Sections/ }));
        fireEvent.click(screen.getByRole("button", { name: /^wall/ }));
        expect(screen.queryByRole("textbox")).toBeNull();
        fireEvent.click(screen.getByRole("tab", { name: "Calculations" }));
        const done = within(await screen.findByTestId("run fj_done0001"));
        expect(done.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Log"]);
    });

    it("are of before when the model has a later version", () => {
        const shown = (slide: string, v: number) => ({ slide, fem: "tank", modelId: "m1", model: "tank", version: v, lastVersion: 2, jobId: "j" });
        expect(staleOf([shown("s1", 1), shown("s1", 2), shown("s2", 1)], "s1")).toEqual([shown("s1", 1)]);
    });

    it("makes a parameter of a value, and calculates with others", async () => {
        await show();
        await thickness();
        fireEvent.click(screen.getByRole("button", { name: "Make it a parameter (sections.wall.t)" }));
        await sent();
        const change = api.saveFemModelDraft.mock.calls[0][2];
        expect(change.data.sections.wall.t).toBe("{{param.wall_t}}");
        expect(change.data.parameters).toEqual({ wall_t: { unit: "m", default: 0.01 } });
    });

    it("calculates with the values written", async () => {
        const parameters = { wind: { label: "Wind", unit: "m/s", default: 25, max: 60 } };
        server = model({ version: version(2, { summary: { nodes: 4, elements: 2, dim: 3, parameters } }) });
        api.listFemModelRuns.mockResolvedValue([
            { id: "fj_1", version: 2, state: "done", userName: "", slide: "", fem: "", warnings: [], results: "kept", createdAt: "2026-12-31T10:00:00Z", parameters: { wind: 40 }, source: "pipeline", nodeName: "Storm" },
        ]);
        await show();
        fireEvent.click(screen.getByRole("tab", { name: "Calculations" }));
        expect(await screen.findByText("Wind 40 m/s")).toBeTruthy();
        const form = screen.getByRole("form", { name: "Calculate" });
        fireEvent.change(within(form).getByLabelText("Wind (m/s)"), { target: { value: "99" } });
        expect(within(form).getByText(/greater than the maximum/)).toBeTruthy();
        fireEvent.change(within(form).getByLabelText("Wind (m/s)"), { target: { value: "20, 30" } });
        fireEvent.click(within(form).getByRole("button", { name: /Calculate version 2, 2 times/ }));
        await waitFor(() => expect(api.runFemModel).toHaveBeenCalled());
        expect(api.runFemModel.mock.calls[0][2]).toMatchObject({ version: 2, parameters: { wind: [20, 30] } });
    });
});

describe("a model made by the pipeline", () => {
    it("is calculated and duplicated, but not changed", async () => {
        server = model({ madeBy: "pipeline" });
        await show();
        expect(screen.getByText("Made by the pipeline")).toBeTruthy();
        expect(screen.getByText(/to change it here, duplicate it/i)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: /^Properties/ }));
        fireEvent.click(screen.getByRole("button", { name: /^Sections/ }));
        expect(screen.queryByRole("textbox", { name: /wall/ })).toBeNull();
        expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
        expect(screen.getByRole("button", { name: "Duplicate" })).toBeTruthy();
        fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
        fireEvent.click(await screen.findByRole("button", { name: "Show Version 1" }));
        expect(screen.queryByRole("button", { name: "Edit from this version" })).toBeNull();
        fireEvent.click(screen.getByRole("tab", { name: "Calculations" }));
        expect(await screen.findByRole("button", { name: /^Calculate/ })).toBeTruthy();
    });
});
