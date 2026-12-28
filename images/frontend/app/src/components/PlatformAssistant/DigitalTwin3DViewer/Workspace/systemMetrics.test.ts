import { describe, expect, it } from "vitest";
import { formatBytes, formatPercentValue, formatSeconds, ofTotal, seriesChartOption, seriesTooltip, systemMetricsUrl } from "./systemMetrics";
import { addPanel, defaultWorkspaceLayout, sanitizeWorkspaceLayout } from "./workspaceLayout";

describe("System metrics panel", () => {
    it("asks admin_api for a view, its range and its filters", () => {
        const url = systemMetricsUrl("3", "9", "containers", 1000.4, 5000, { service: ["admin_api"], node: [], text: " x " });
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

    it("says the values at an instant in columns no taller than the chart", () => {
        const params = Array.from({ length: 30 }, (_, i) => ({ seriesName: `s${i}.1`, color: "#123456", axisValueLabel: "15:49:30", value: [1, i] }));
        const rowsOf = (html: string) => Number(/repeat\((\d+),/.exec(html)?.[1]);
        const wide = seriesTooltip(params, "percent", 1700);
        // the header, the rows and the padding fit in the 260 px
        expect(16 + 20 + rowsOf(wide) * 17).toBeLessThanOrEqual(260);
        expect(wide.match(/border-radius/g)).toHaveLength(30);
        expect(wide.indexOf("s29.1")).toBeLessThan(wide.indexOf("s28.1"));
        // each line says its colour: the page paints every div white (index.css)
        for (const [div] of wide.matchAll(/<div style="[^"]*height:(17|20)px[^"]*">/g)) if (!/line-height|grid/.test(div)) expect(div).toMatch(/;color:#/);
        // a narrow chart: the highest ones, and how many more
        const narrow = seriesTooltip(params, "percent", 300);
        expect(narrow.match(/border-radius/g)).toHaveLength(rowsOf(narrow) - 1);
        expect(narrow).toContain(`and ${30 - rowsOf(narrow) + 1} more`);
        // few series: as many rows; without values, nothing; names as text
        expect(rowsOf(seriesTooltip(params.slice(0, 3), "percent", 1700))).toBe(3);
        expect(seriesTooltip([{ seriesName: "a", value: [1, null] }], "percent", 1700)).toBe("");
        expect(seriesTooltip([{ seriesName: "<img>", value: [1, 2] }], "percent", 1700)).not.toContain("<img>");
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
