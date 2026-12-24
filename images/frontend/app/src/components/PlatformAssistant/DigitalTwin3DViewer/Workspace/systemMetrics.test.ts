import { describe, expect, it } from "vitest";
import { formatBytes, formatPercentValue, formatSeconds, ofTotal, seriesChartOption, systemMetricsUrl } from "./systemMetrics";
import { addPanel, defaultWorkspaceLayout, sanitizeWorkspaceLayout } from "./workspaceLayout";

describe("System metrics panel", () => {
    it("asks admin_api for a view, its range and its filters", () => {
        const url = systemMetricsUrl(3, 9, "containers", 1000.4, 5000, { service: ["admin_api"], node: [], text: " x " });
        expect(url).toMatch(/\/admin_api\/system_metrics\/3\/9\?/);
        const params = new URL(url).searchParams;
        expect(params.get("view")).toBe("containers");
        expect(params.get("from")).toBe("1000");
        expect(params.get("service")).toBe("admin_api");
        expect(params.has("node")).toBe(false);
        expect(params.get("text")).toBe("x");
    });

    it("shows bytes, rates, percentages and times", () => {
        expect(formatBytes("8000000000")).toBe("8.0 GB");
        expect(formatBytes(512, true)).toBe("512 B/s");
        expect(formatBytes(null)).toBe("—");
        expect(formatPercentValue(53.18)).toBe("53%");
        expect(formatPercentValue(3.14)).toBe("3.1%");
        expect(formatSeconds(90)).toBe("90 s");
        expect(formatSeconds(-1)).toBe("—");
        expect(ofTotal("2", "3")).toBe("2 / 3");
    });

    it("draws a line for each series, with a legend when there are several", () => {
        const option = seriesChartOption(
            [
                { name: "node1", points: [[1, 2]] },
                { name: "node2", points: [[1, 3]] },
            ],
            "percent",
            0,
            10,
        ) as any;
        expect(option.series).toHaveLength(2);
        expect(option.legend.show).toBe(true);
        expect(option.yAxis.min).toBe(0);
    });

    it("gives the twin of System monitoring a slide for each view", () => {
        const layout = defaultWorkspaceLayout({ hasModel: false, hasCamera: false, systemMonitoring: true });
        expect(layout.slides.map((s) => s.title)).toEqual(["Overview", "Hosts", "Containers", "Volumes", "Logs", "WAL archiver"]);
        expect(layout.slides[1].panels[0]).toMatchObject({ type: "systemMetrics", view: "hosts" });
        // saved and read again: the view stays; a wrong one is the overview
        const again = sanitizeWorkspaceLayout(JSON.parse(JSON.stringify(layout)), { hasModel: false });
        expect(again?.slides[4].panels[0].view).toBe("logs");
        const wrong = JSON.parse(JSON.stringify(layout));
        wrong.slides[0].panels[0].view = "nope";
        expect(sanitizeWorkspaceLayout(wrong, { hasModel: false })?.slides[0].panels[0].view).toBe("overview");
    });

    it("adds a System metrics panel with its view", () => {
        const page = { panels: [] };
        const out = addPanel(page as any, { type: "systemMetrics", view: "wal" });
        expect(out.panels[0]).toMatchObject({ type: "systemMetrics", view: "wal" });
    });
});
