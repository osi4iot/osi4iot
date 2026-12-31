import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listFemTasks: vi.fn(), cancelFemJob: vi.fn(), readFemJobLog: vi.fn() }));
vi.mock("../DigitalTwin3DViewer/Workspace/femJobsApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../DigitalTwin3DViewer/Workspace/femJobsApi")>()),
    ...api,
}));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const auth = vi.hoisted(() => ({ state: { accessToken: "t", refreshToken: "r" }, dispatch: () => {} }));
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => auth.state, useAuthDispatch: () => auth.dispatch }));

import TasksContainer, { taskPercent, taskSecondsLeft } from "./TasksContainer";
import type { FemTask } from "../DigitalTwin3DViewer/Workspace/femJobsApi";
import type { IGroupManaged } from "../TableColumns/groupsManagedColumns";

const NOW = new Date("2026-12-31T12:00:00Z");
const task = (over: Partial<FemTask>): FemTask => ({
    id: "fj_running1",
    groupId: "g1",
    kind: "cfd_wind",
    state: "running",
    attempt: 1,
    source: "pipeline",
    userName: "",
    nodeName: "The wind around the buildings",
    slide: "buildings",
    fem: "",
    cpuSeconds: 21600,
    wallSeconds: 7200,
    memoryMb: 8192,
    peakMemoryMb: 9216,
    percent: 25,
    error: "",
    pointsDone: 3,
    pointsTotal: 12,
    savedToSlide: false,
    saveError: "",
    createdAt: "2026-12-31T09:59:00Z",
    startedAt: "2026-12-31T10:00:00Z",
    finishedAt: null,
    assetName: "Riverside estate",
    digitalTwinName: "An estate",
    ...over,
});
const ended = task({
    id: "fj_failed01",
    groupId: "g2",
    kind: "viewer",
    nodeName: "",
    state: "failed",
    error: "singular matrix",
    percent: null,
    pointsDone: 0,
    pointsTotal: 0,
    createdAt: "2026-12-31T11:00:00Z",
    startedAt: "2026-12-31T11:00:01Z",
    finishedAt: "2026-12-31T11:02:01Z",
    assetName: "Bridge",
});
const groups = [
    { id: "g1", name: "Group one" },
    { id: "g2", name: "Group two" },
] as unknown as IGroupManaged[];
const flush = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const rowOf = (text: string) => screen.getByText(text).closest("tr") as HTMLElement;

describe("the progress of a task", () => {
    it("is what it tells, the points done, or not known", () => {
        expect(taskPercent(task({}))).toBe(25);
        expect(taskPercent(task({ percent: null }))).toBe(25);
        expect(taskPercent(task({ percent: null, pointsTotal: 0 }))).toBeNull();
        expect(taskPercent(task({ percent: null, pointsTotal: 0, state: "done" }))).toBe(100);
    });

    it("tells the time left, when it can", () => {
        expect(taskSecondsLeft(task({}), NOW.getTime())).toBe(3 * 7200);
        expect(taskSecondsLeft(task({ percent: 1 }), NOW.getTime())).toBeNull();
        expect(taskSecondsLeft(task({ attempt: 2 }), NOW.getTime())).toBeNull();
        expect(taskSecondsLeft(task({ state: "queued" }), NOW.getTime())).toBeNull();
    });
});

describe("TasksContainer", () => {
    beforeEach(() => {
        vi.useFakeTimers({ now: NOW });
        Object.values(api).forEach((f) => f.mockReset());
        api.listFemTasks.mockImplementation(async (id: string) => (id === "g1" ? [task({})] : [ended]));
        api.readFemJobLog.mockResolvedValue([{ id: 1, attempt: 1, from: 0, lines: ["direction 0°: 50 %"] }]);
    });
    afterEach(() => vi.useRealTimers());

    it("shows the tasks of all the groups, those going on first", async () => {
        render(<TasksContainer groupsManaged={groups} />);
        await flush();
        expect(screen.getByText(/1 running, 0 waiting/)).toBeTruthy();
        const rows = screen.getAllByRole("row").slice(1);
        expect(rows).toHaveLength(2);
        for (const text of ["Riverside estate", "Group one", "The wind around the buildings", "25 % (3 of 12)", "about 6.0 h left", "6.0 h", "3.0 cores on average", "8.0 GB", "at most 9.0 GB", "2.0 h"])
            expect(within(rows[0]).getByText(text)).toBeTruthy();
        for (const text of ["Bridge", "failed", "singular matrix"]) expect(within(rows[1]).getByText(text)).toBeTruthy();
        expect(within(rows[1]).queryByText("Cancel")).toBeNull();
    });

    it("filters by group, asset and state", async () => {
        render(<TasksContainer groupsManaged={groups} />);
        await flush();
        fireEvent.change(screen.getByLabelText("Show"), { target: { value: "ended" } });
        expect(screen.queryByText("The wind around the buildings")).toBeNull();
        fireEvent.change(screen.getByLabelText("Show"), { target: { value: "all" } });
        fireEvent.change(screen.getByLabelText("Asset"), { target: { value: "Riverside estate" } });
        expect(screen.getAllByRole("row")).toHaveLength(2);
        fireEvent.change(screen.getByLabelText("Group"), { target: { value: "g2" } });
        await flush();
        expect(rowOf("singular matrix")).toBeTruthy();
        expect(screen.queryByText("The wind around the buildings")).toBeNull();
    });

    it("opens the log of a task", async () => {
        render(<TasksContainer groupsManaged={groups} />);
        await flush();
        fireEvent.click(screen.getByRole("button", { name: "Riverside estate" }));
        await flush();
        expect(api.readFemJobLog).toHaveBeenCalledWith("g1", "fj_running1", 0, expect.anything());
        expect(screen.getByRole("log").textContent).toContain("direction 0°: 50 %");
    });

    it("cancels a task once it is confirmed, and keeps its names", async () => {
        const { assetName: _a, digitalTwinName: _d, ...job } = task({ state: "cancelled" });
        api.cancelFemJob.mockImplementation(async () => {
            api.listFemTasks.mockReturnValue(new Promise(() => {})); // what the list says next does not matter
            return job;
        });
        render(<TasksContainer groupsManaged={groups} />);
        await flush();
        fireEvent.click(screen.getByRole("button", { name: "Cancel The wind around the buildings" }));
        expect(api.cancelFemJob).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Yes" }));
        await flush();
        expect(api.cancelFemJob).toHaveBeenCalledWith("g1", "fj_running1", expect.anything());
        expect(within(rowOf("The wind around the buildings")).getByText("Riverside estate")).toBeTruthy();
        expect(screen.getByText("cancelled")).toBeTruthy();
    });

    it("keeps the tasks of the other groups when one cannot be read", async () => {
        api.listFemTasks.mockImplementation(async (id: string) => {
            if (id === "g2") throw new Error("no answer");
            return [task({})];
        });
        render(<TasksContainer groupsManaged={groups} />);
        await flush();
        expect(screen.getByText("no answer")).toBeTruthy();
        expect(screen.getByText("Riverside estate", { selector: "button" })).toBeTruthy();
    });
});
