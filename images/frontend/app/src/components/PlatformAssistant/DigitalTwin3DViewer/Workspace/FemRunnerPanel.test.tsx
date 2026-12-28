import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listFemJobs: vi.fn(), cancelFemJob: vi.fn(), readFemJobLog: vi.fn() }));
vi.mock("./femJobsApi", async (importOriginal) => ({ ...(await importOriginal<typeof import("./femJobsApi")>()), ...api }));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { FEM_PANEL_ACTIVE_MS, FemRunnerPanel } from "./FemRunnerPanel";
import { FemJob, femJobLogText, femJobMemory } from "./femJobsApi";

const job = (over: Partial<FemJob>): FemJob => ({
    id: "fj_running1",
    kind: "viewer",
    state: "running",
    attempt: 1,
    source: "pipeline",
    userName: "ana",
    slide: "solvers",
    fem: "fem",
    cpuSeconds: 52,
    wallSeconds: 19,
    peakMemoryMb: 5321,
    error: "",
    pointsDone: 0,
    pointsTotal: 0,
    savedToSlide: false,
    saveError: "",
    createdAt: "2026-12-18T05:49:57Z",
    startedAt: null,
    finishedAt: null,
    ...over,
});
const failed = job({ id: "fj_failed01", state: "failed", error: "the model needs about 10219 MB" });
const auth = { accessToken: "t", refreshToken: "r", authDispatch: () => {} };
const panel = (canCancel = true) => <FemRunnerPanel groupId="3" digitalTwinId="7" auth={auth} canCancel={canCancel} />;
const flush = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe("the log of a FEM job", () => {
    it("joins its parts in order, with its attempts and what is missing", () => {
        expect(
            femJobLogText([
                { id: 3, attempt: 2, from: 0, lines: ["again"] },
                { id: 2, attempt: 1, from: 2, lines: ["c"] },
                { id: 1, attempt: 1, from: 0, lines: ["a", "b"] },
                { id: 4, attempt: 2, from: 5, lines: ["end"] },
            ]),
        ).toBe("a\nb\nc\n--- attempt 2 ---\nagain\n…\nend");
        expect([femJobMemory(0), femJobMemory(900), femJobMemory(5321)]).toEqual(["—", "900 MB", "5.2 GB"]);
    });
});

describe("FemRunnerPanel", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        Object.values(api).forEach((f) => f.mockReset());
    });
    afterEach(() => vi.useRealTimers());

    it("follows the log of the job going on, and reads it whole when it ends", async () => {
        api.listFemJobs.mockResolvedValue([job({}), failed]);
        api.readFemJobLog.mockResolvedValueOnce([{ id: 11, attempt: 1, from: 0, lines: ["254016 equations"] }]).mockResolvedValue([]);
        render(panel());
        await flush();
        await flush();
        expect(screen.getByRole("log").textContent).toBe("254016 equations");
        expect(screen.getByText(/calculating · CPU 52 s/)).toBeTruthy();

        api.readFemJobLog.mockResolvedValueOnce([{ id: 12, attempt: 1, from: 1, lines: ["MUMPS needs about 3307 MB"] }]);
        await flush(FEM_PANEL_ACTIVE_MS);
        expect(api.readFemJobLog).toHaveBeenLastCalledWith("3", "fj_running1", 11, auth);
        expect(screen.getByRole("log").textContent).toBe("254016 equations\nMUMPS needs about 3307 MB");

        api.listFemJobs.mockResolvedValue([job({ state: "done" }), failed]);
        api.readFemJobLog.mockResolvedValue([{ id: 13, attempt: 1, from: 0, lines: ["all"] }]);
        await flush(FEM_PANEL_ACTIVE_MS);
        await flush();
        expect(api.readFemJobLog).toHaveBeenLastCalledWith("3", "fj_running1", 0, auth);
        expect(screen.getByRole("log").textContent).toBe("all");
        expect(screen.getByText(/Nothing is being calculated/)).toBeTruthy();
    });

    it("cancels a job, only for the editors", async () => {
        api.listFemJobs.mockResolvedValue([job({})]);
        api.readFemJobLog.mockResolvedValue([]);
        api.cancelFemJob.mockResolvedValue(job({ state: "cancelled" }));
        const { unmount } = render(panel(false));
        await flush();
        expect(screen.queryByRole("button", { name: /Cancel/ })).toBeNull();
        unmount();
        render(panel());
        await flush();
        api.listFemJobs.mockResolvedValue([job({ state: "cancelled" })]);
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel the FEM job fj_running1" })));
        expect(api.cancelFemJob).toHaveBeenCalledWith("3", "fj_running1", auth);
        expect(screen.queryByRole("button", { name: /Cancel/ })).toBeNull();
    });

    it("lists those that ended, with the log of one", async () => {
        vi.useRealTimers();
        api.listFemJobs.mockResolvedValue([job({}), failed]);
        api.readFemJobLog.mockImplementation(async (_g: number, id: string) => [{ id: 1, attempt: 1, from: 0, lines: [`log of ${id}`] }]);
        render(panel());
        fireEvent.click(await screen.findByRole("tab", { name: "History" }));
        expect(screen.getByText("the model needs about 10219 MB")).toBeTruthy();
        expect(screen.getAllByTitle("Show its log")).toHaveLength(1);
        fireEvent.click(screen.getByTitle("Show its log"));
        await waitFor(() => expect(screen.getByRole("log").textContent).toBe("log of fj_failed01"));
    });
});
