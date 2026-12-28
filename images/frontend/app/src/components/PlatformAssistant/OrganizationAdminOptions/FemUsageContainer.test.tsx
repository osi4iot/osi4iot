import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const put = vi.fn();
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => ({ get, put }) }));
vi.mock("../../../contexts/authContext", () => ({
    useAuthState: () => ({ accessToken: "a", refreshToken: "r" }),
    useAuthDispatch: () => vi.fn(),
}));

import { useSessionStore } from "../../../state";
import FemUsageContainer, { femBreakdownRows, fillFemDays, formatDuration, FemUsageSummary } from "./FemUsageContainer";

const t = (jobs: number, cpuSeconds: number, extra = {}) => ({
    jobs,
    done: jobs,
    cpuSeconds,
    wallSeconds: cpuSeconds / 4,
    peakMemoryMb: 900,
    resultBytes: 5 << 20,
    ...extra,
});

const summary: FemUsageSummary = {
    from: "",
    to: "",
    totals: t(3, 7200, { done: 2 }),
    byGroup: [{ ...t(3, 7200), groupId: "4", groupName: "Lab" }],
    byAsset: [{ ...t(2, 5000), assetId: "9", assetName: "", groupName: "Lab" }],
    byDigitalTwin: [{ ...t(3, 7200), digitalTwinId: "7", digitalTwinName: "Bridge", groupName: "Lab" }],
    byUser: [{ ...t(1, 100), userName: "ana" }],
    byKind: [{ ...t(2, 7000), kind: "parametric" }],
    bySource: [{ ...t(2, 7000), source: "frontend" }],
    byPool: [{ ...t(3, 7200), pool: "shared" }],
    daily: [{ ...t(3, 7200), day: "2026-12-03" }],
};

const settings = {
    monthlyCpuSeconds: 36000,
    maxRunningOrg: 0,
    maxRunningGroup: 0,
    pool: "",
    monthCpuSeconds: 9000,
    jobsRunning: 1,
    jobsWaiting: 2,
};

const org = { id: 1, name: "Org", acronym: "ORG" } as never;

beforeEach(() => {
    get.mockReset();
    put.mockReset();
    get.mockImplementation((url: string) =>
        Promise.resolve({ data: url.includes("fem_runner_usage") ? summary : settings }),
    );
    put.mockResolvedValue({ data: {} });
});

describe("FEM usage", () => {
    it("formats durations and fills the days", () => {
        expect(formatDuration(30)).toBe("30 s");
        expect(formatDuration(600)).toBe("10 min");
        expect(formatDuration(7200)).toBe("2.0 h");
        const days = fillFemDays("2026-02", summary.daily);
        expect(days).toHaveLength(28);
        expect(days[0]).toMatchObject({ day: "2026-02-01", jobs: 0 });
    });

    it("names what has no name and the kinds", () => {
        expect(femBreakdownRows(summary, "assets")[0].name).toBe("Asset 9");
        expect(femBreakdownRows(summary, "kinds")[0].name).toBe("Parametric study");
        expect(femBreakdownRows(summary, "sources")[0].name).toBe("Viewer");
    });

    it("shows the usage and the limits read-only to the organization's administrator", async () => {
        useSessionStore.getState().setUserRole({ userRole: "OrgAdmin" });
        render(<FemUsageContainer orgsManaged={[org]} />);
        expect(await screen.findByText("1 running · 2 waiting")).toBeTruthy();
        expect(screen.getByText("CPU this month: 2.5 h")).toBeTruthy();
        expect(screen.getByText("Lab")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
        expect(get).toHaveBeenCalledWith(expect.stringMatching(/fem_runner_usage\/1\?from=\d{4}-\d{2}-01&to=/), expect.anything());
    });

    it("lets the platform administrator change the limits", async () => {
        useSessionStore.getState().setUserRole({ userRole: "PlatformAdmin" });
        render(<FemUsageContainer orgsManaged={[org]} />);
        const save = await screen.findByRole("button", { name: "Save" });
        fireEvent.change(screen.getByLabelText("CPU hours a month (0: no limit)"), { target: { value: "20" } });
        fireEvent.change(screen.getByLabelText("Exclusive pool (empty: shared)"), { target: { value: "acme" } });
        fireEvent.click(save);
        await waitFor(() =>
            expect(put).toHaveBeenCalledWith(
                expect.stringContaining("fem_runner_settings/1"),
                { femMonthlyCpuSeconds: 72000, femMaxRunningOrg: 0, femMaxRunningGroup: 0, femPool: "acme" },
                expect.anything(),
            ),
        );
    });
});
