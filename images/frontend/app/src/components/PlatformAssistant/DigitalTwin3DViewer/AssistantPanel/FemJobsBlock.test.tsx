import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
    listFemJobs: vi.fn(),
    submitFemJob: vi.fn(),
    cancelFemJob: vi.fn(),
}));
vi.mock("../Workspace/femJobsApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../Workspace/femJobsApi")>()),
    ...api,
}));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { FemJobsBlock } from "./FemJobsBlock";
import { FemJob, femJobSummary, readFemJobInput } from "../Workspace/femJobsApi";

const job = (over: Partial<FemJob>): FemJob => ({
    id: "fj_abcdefgh",
    kind: "parametric",
    state: "running",
    attempt: 1,
    source: "frontend",
    userName: "ana",
    slide: "s1",
    fem: "fem",
    cpuSeconds: 125,
    wallSeconds: 40,
    error: "",
    pointsDone: 4,
    pointsTotal: 16,
    savedToSlide: false,
    saveError: "",
    createdAt: "2026-12-17T10:00:00Z",
    startedAt: null,
    finishedAt: null,
    ...over,
});

describe("FEM jobs input", () => {
    it("reads a model, a study or a reduced model", () => {
        expect(readFemJobInput('{"problem":"structural","mesh":{}}')).toMatchObject({ kind: "viewer", body: { model: { problem: "structural" } } });
        expect(readFemJobInput('{"model":{"problem":"structural"}}')).toMatchObject({ kind: "viewer", body: { model: { problem: "structural" } } });
        expect(readFemJobInput('{"study":{},"points":[{}]}')).toMatchObject({ kind: "parametric" });
        expect(readFemJobInput('{"cases":[{},{}]}')).toMatchObject({ kind: "reduced" });
        expect(readFemJobInput('{"cases":[{}]}')).toHaveProperty("error");
        expect(readFemJobInput('{"a":1}')).toHaveProperty("error");
        expect(readFemJobInput("{")).toHaveProperty("error");
    });

    it("sums up a job", () => {
        expect(femJobSummary(job({}))).toBe("calculating · 4 of 16 points · CPU 2 min · time 40 s");
        expect(femJobSummary(job({ state: "queued", pointsTotal: 0, cpuSeconds: 0, wallSeconds: 0 }))).toBe("waiting");
    });
});

describe("FemJobsBlock", () => {
    const slide = { groupId: "3", digitalTwinId: "7", slideId: "s1" };
    const auth = { accessToken: "t", refreshToken: "r", authDispatch: () => {} };
    beforeEach(() => {
        Object.values(api).forEach((f) => f.mockReset());
    });

    it("lists the jobs that go on, cancels one and sends a file", async () => {
        api.listFemJobs.mockResolvedValue([job({}), job({ id: "fj_done1234", state: "failed", error: "singular matrix" })]);
        api.cancelFemJob.mockResolvedValue(job({ state: "cancelled" }));
        api.submitFemJob.mockResolvedValue(job({ id: "fj_new12345", state: "queued", kind: "viewer" }));
        render(<FemJobsBlock slide={slide} auth={auth} />);
        await screen.findByText(/calculating/);
        expect(screen.queryByText("singular matrix")).toBeNull(); // the ended ones are in the FEM runner logs panel
        expect(screen.getAllByRole("button", { name: /Cancel the FEM job/ })).toHaveLength(1);
        api.listFemJobs.mockResolvedValue([job({ state: "cancelled" }), job({ id: "fj_done1234", state: "failed", error: "singular matrix" })]);
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel the FEM job fj_abcdefgh" })));
        expect(api.cancelFemJob).toHaveBeenCalledWith("3", "fj_abcdefgh", auth);
        await waitFor(() => expect(screen.queryAllByRole("button", { name: /Cancel the FEM job/ })).toHaveLength(0));

        fireEvent.change(screen.getByLabelText("FEM model that takes the results"), { target: { value: "beam" } });
        const file = new File(['{"problem":"structural","mesh":{}}'], "beam.json", { type: "application/json" });
        await act(async () => fireEvent.change(screen.getByTestId("fem-job-file"), { target: { files: [file] } }));
        await waitFor(() => expect(api.submitFemJob).toHaveBeenCalled());
        expect(api.submitFemJob.mock.calls[0][0]).toEqual({ ...slide, fem: "beam" });
        expect(api.submitFemJob.mock.calls[0][1]).toMatchObject({ kind: "viewer" });
    });
});
