// The System metrics panel (asset graph G4e, docs/grafo_assets.md §22.7): what the six Grafana dashboards of the asset
// "System monitoring" showed, in the Viewer of its digital twin, from admin_api
// GET system_metrics/:groupId/:digitalTwinId?view=… (admin_api systemMetrics.ts), for the members of the platform's
// group. Pure functions and types.
import { axiosAuth } from "../../../../tools/tools";
import { getAxiosInstance } from "../../../../tools/axiosIntance";
import { DOMAIN_NAME, PROTOCOL } from "../Utils/constants";
import { ApiAuth } from "./viewerLayoutApi";

export const SYSTEM_METRICS_VIEWS = ["overview", "hosts", "containers", "volumes", "logs", "wal"] as const;
export type SystemMetricsView = (typeof SYSTEM_METRICS_VIEWS)[number];
export const isSystemMetricsView = (v: unknown): v is SystemMetricsView => SYSTEM_METRICS_VIEWS.includes(v as SystemMetricsView);

export const SYSTEM_METRICS_VIEW_LABELS: Record<SystemMetricsView, string> = {
    overview: "Overview",
    hosts: "Hosts",
    containers: "Containers",
    volumes: "Volumes",
    logs: "Logs",
    wal: "WAL archiver",
};
export const SYSTEM_METRICS_VIEW_HINTS: Record<SystemMetricsView, string> = {
    overview: "Nodes, containers and volumes of the swarm",
    hosts: "CPU, memory and network of each node",
    containers: "CPU, memory and network of each service and replica",
    volumes: "The volumes and how full they are",
    logs: "What the services logged",
    wal: "The archiving of the WAL of both databases",
};

// the asset of the platform's group whose digital twin has these panels (as admin_api)
export const SYSTEM_MONITORING_ASSET = "System monitoring";
// reads again this often while the panel is visible (the data arrive every minute or less)
export const SYSTEM_METRICS_REFRESH_MS = 30_000;
export const SYSTEM_METRICS_RANGES = [
    { value: "15m", label: "Last 15 minutes", ms: 15 * 60_000 },
    { value: "1h", label: "Last hour", ms: 3600_000 },
    { value: "6h", label: "Last 6 hours", ms: 6 * 3600_000 },
    { value: "24h", label: "Last 24 hours", ms: 24 * 3600_000 },
    { value: "7d", label: "Last 7 days", ms: 7 * 24 * 3600_000 },
] as const;
export type SystemMetricsRange = (typeof SYSTEM_METRICS_RANGES)[number]["value"];
export const DEFAULT_SYSTEM_METRICS_RANGE: SystemMetricsRange = "1h";
export const LOG_LEVELS = ["debug", "info", "warn", "error", "fatal"];

export interface MetricsSeries {
    name: string;
    points: [number, number | null][];
}

export interface SystemMetricsFilters {
    service?: string[];
    node?: string[];
    replica?: string[];
    level?: string[];
    text?: string;
}

// what admin_api answers: the view's figures, tables (rows of its fields) and series; missing: a table the platform
// does not have (the WAL archiver off)
export interface SystemMetricsData {
    view: SystemMetricsView;
    from: number;
    to: number;
    bucketSeconds?: number;
    missing?: string;
    [key: string]: unknown;
}

export const systemMetricsUrl = (
    groupId: number,
    digitalTwinId: number,
    view: SystemMetricsView,
    from: number,
    to: number,
    filters: SystemMetricsFilters = {},
): string => {
    const params = new URLSearchParams({ view, from: String(Math.round(from)), to: String(Math.round(to)) });
    for (const key of ["service", "node", "replica"] as const) {
        const list = filters[key];
        if (list?.length) params.set(key, list.join(","));
    }
    if (filters.level?.length) params.set("level", filters.level.join(","));
    if (filters.text?.trim()) params.set("text", filters.text.trim());
    return `${PROTOCOL}://${DOMAIN_NAME}/admin_api/system_metrics/${groupId}/${digitalTwinId}?${params.toString()}`;
};

export type SystemMetricsLoader = (
    groupId: number,
    digitalTwinId: number,
    view: SystemMetricsView,
    from: number,
    to: number,
    filters: SystemMetricsFilters,
    signal?: AbortSignal,
) => Promise<SystemMetricsData>;

export const systemMetricsApi =
    (auth: ApiAuth): SystemMetricsLoader =>
    async (groupId, digitalTwinId, view, from, to, filters, signal) => {
        const config = { ...(axiosAuth(auth.accessToken) as object), signal };
        const response = await getAxiosInstance(auth.refreshToken, auth.authDispatch).get(
            systemMetricsUrl(groupId, digitalTwinId, view, from, to, filters),
            config as any,
        );
        return response.data as SystemMetricsData;
    };

// ---------------------------------------------------------------------------------------------------------
// How the values are shown

const toNumber = (v: unknown): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};
export const metricNumber = toNumber;

export const formatBytes = (v: unknown, perSecond = false): string => {
    const n = toNumber(v);
    if (n === null) return "—";
    const units = ["B", "kB", "MB", "GB", "TB", "PB"];
    let value = Math.abs(n);
    let i = 0;
    while (value >= 1000 && i < units.length - 1) {
        value /= 1000;
        i++;
    }
    const text = `${n < 0 ? "-" : ""}${value >= 100 || i === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
    return perSecond ? `${text}/s` : text;
};

export const formatPercentValue = (v: unknown): string => {
    const n = toNumber(v);
    return n === null ? "—" : `${n.toFixed(n >= 10 ? 0 : 1)}%`;
};

export const formatSeconds = (v: unknown): string => {
    const n = toNumber(v);
    if (n === null || n < 0) return "—";
    if (n < 120) return `${Math.round(n)} s`;
    if (n < 7200) return `${Math.round(n / 60)} min`;
    return `${(n / 3600).toFixed(1)} h`;
};

export const formatTime = (v: unknown): string => {
    if (v === null || v === undefined) return "—";
    const d = new Date(v as string);
    return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
};

export type MetricUnit = "percent" | "bytes" | "bytesPerSecond" | "seconds" | "count";
export const formatMetric = (v: unknown, unit: MetricUnit): string =>
    unit === "percent"
        ? formatPercentValue(v)
        : unit === "bytes"
          ? formatBytes(v)
          : unit === "bytesPerSecond"
            ? formatBytes(v, true)
            : unit === "seconds"
              ? formatSeconds(v)
              : toNumber(v) === null
                ? "—"
                : String(toNumber(v));

// "2 / 3": the active and the total of a figure
export const ofTotal = (part: unknown, total: unknown): string => `${toNumber(part) ?? 0} / ${toNumber(total) ?? 0}`;

// The ECharts options of the series of a chart (lines over time, a legend when there are several)
export const seriesChartOption = (series: MetricsSeries[], unit: MetricUnit, from: number, to: number): Record<string, unknown> => ({
    animation: false,
    grid: { left: 64, right: 16, top: series.length > 1 ? 36 : 16, bottom: 28 },
    legend: { show: series.length > 1, type: "scroll", top: 4, textStyle: { color: "#c3c9d1" } },
    // many series (the containers): the highest first, and inside the chart
    tooltip: {
        trigger: "axis",
        confine: true,
        order: "valueDesc",
        valueFormatter: (v: unknown) => formatMetric(v, unit),
    },
    xAxis: { type: "time", min: from, max: to, axisLabel: { color: "#9aa3ad" } },
    yAxis: {
        type: "value",
        min: unit === "percent" ? 0 : undefined,
        axisLabel: { color: "#9aa3ad", formatter: (v: number) => formatMetric(v, unit) },
        splitLine: { lineStyle: { color: "rgba(255,255,255,0.07)" } },
    },
    series: series.map((s) => ({ name: s.name, type: "line", showSymbol: false, connectNulls: false, data: s.points })),
});
