import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SystemMetricsPanel } from "./SystemMetricsPanel";

vi.mock("./charts/EchartsView", () => ({ default: ({ label }: { label: string }) => <div data-testid="chart">{label}</div> }));

const now = Date.now();
const hosts = {
    view: "hosts",
    from: now - 3600_000,
    to: now,
    nodes: { total: "2", active: "1" },
    latest: [{ node: "node1", cpuPercent: 53.2, memoryUsed: "8000000000", memoryAvailable: "8000000000", memoryTotal: "16000000000", memoryPercent: 50, time: new Date(now).toISOString() }],
    series: { cpu: [{ name: "node1", points: [[now, 53.2]] }], memory: [], received: [], transmitted: [] },
};

describe("System metrics panel", () => {
    it("shows the figures, the table and the charts of a view", async () => {
        const load = vi.fn().mockResolvedValue(hosts);
        render(<SystemMetricsPanel view="hosts" groupId="1" digitalTwinId="2" load={load} />);
        expect(await screen.findByText("1 / 2")).toBeInTheDocument();
        expect(screen.getByRole("table", { name: "Nodes" })).toHaveTextContent("8.0 GB");
        expect(screen.getByTestId("chart")).toHaveTextContent("CPU");
        expect(load).toHaveBeenCalledWith("1", "2", "hosts", expect.any(Number), expect.any(Number), {}, expect.anything());
    });

    it("reads the logs again with the level chosen", async () => {
        const logs = { view: "logs", from: 0, to: 1, options: { services: ["admin_api"], replicas: ["1"] }, entries: [{ time: new Date().toISOString(), level: "error", service: "admin_api", replica: 1, message: "boom" }] };
        const load = vi.fn().mockResolvedValue(logs);
        render(<SystemMetricsPanel view="logs" groupId="1" digitalTwinId="2" load={load} />);
        expect(await screen.findByText("boom")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "error" }));
        await waitFor(() => expect(load).toHaveBeenLastCalledWith("1", "2", "logs", expect.any(Number), expect.any(Number), { level: ["error"] }, expect.anything()));
        fireEvent.click(screen.getByRole("button", { name: "warn" }));
        await waitFor(() => expect(load).toHaveBeenLastCalledWith("1", "2", "logs", expect.any(Number), expect.any(Number), { level: ["warn", "error"] }, expect.anything()));
        fireEvent.click(screen.getByRole("button", { name: "all" }));
        await waitFor(() => expect(load).toHaveBeenLastCalledWith("1", "2", "logs", expect.any(Number), expect.any(Number), {}, expect.anything()));
    });

    it("says when the platform has not the WAL archiver", async () => {
        const load = vi.fn().mockResolvedValue({ view: "wal", from: 0, to: 1, missing: 'relation "observability.wal_archiver_metrics" does not exist' });
        render(<SystemMetricsPanel view="wal" groupId="1" digitalTwinId="2" load={load} />);
        expect(await screen.findByText(/The WAL archiver is not on/)).toBeInTheDocument();
    });

    it("says what admin_api refused", async () => {
        const load = vi.fn().mockRejectedValue({ response: { data: { message: "The system metrics are only for the platform's group" } } });
        render(<SystemMetricsPanel view="overview" groupId="1" digitalTwinId="2" load={load} />);
        expect(await screen.findByRole("alert")).toHaveTextContent("only for the platform's group");
    });
});
