// The System metrics panel (systemMetrics.ts): one view of the platform's metrics (overview, hosts, containers,
// volumes, logs or the WAL archiver), its figures, tables and charts, with its own time range and filters; read
// again every 30 s while it is visible.
import { createContext, FC, ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { panelColors as c } from "../AssistantPanel/controls";
import EchartsView from "./charts/EchartsView";
import {
    DEFAULT_SYSTEM_METRICS_RANGE,
    formatBytes,
    formatMetric,
    formatPercentValue,
    formatSeconds,
    formatTime,
    LOG_LEVELS,
    MetricsSeries,
    MetricUnit,
    ofTotal,
    seriesChartOption,
    SYSTEM_CHART_HEIGHT,
    SYSTEM_METRICS_RANGES,
    SYSTEM_METRICS_REFRESH_MS,
    SYSTEM_METRICS_VIEW_LABELS,
    SystemMetricsData,
    SystemMetricsFilters,
    SystemMetricsLoader,
    SystemMetricsRange,
    SystemMetricsView,
} from "./systemMetrics";

const Box = styled.div`
    display: flex;
    flex-direction: column;
    gap: 10px;
    height: 100%;
    overflow: auto;
    padding: 8px 10px;
    color: ${c.text};
    font-size: 13px;

    .bar {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
    }
    .bar h3 {
        margin: 0 auto 0 0;
        font-size: 14px;
    }
    select,
    input {
        background: ${c.field};
        color: ${c.text};
        border: 1px solid ${c.border};
        border-radius: 4px;
        padding: 3px 6px;
    }
    .cards {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
    }
    .card {
        background: ${c.raised};
        border: 1px solid ${c.border};
        border-radius: 6px;
        padding: 8px 14px;
        min-width: 130px;
    }
    .card b {
        display: block;
        font-size: 22px;
    }
    .card span {
        color: ${c.textMuted};
    }
    /* one under another, over the same times: what each one says at an instant is on the same vertical */
    .charts {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 10px;
    }
    .chart {
        background: ${c.raised};
        border: 1px solid ${c.border};
        border-radius: 6px;
        padding: 6px;
    }
    .chart h4,
    section h4 {
        margin: 0 0 4px;
        font-size: 12px;
        color: ${c.textSecondary};
    }
    /* the chart is drawn over its whole box (position: absolute): the box holds it */
    .chart .plot {
        position: relative;
        height: ${SYSTEM_CHART_HEIGHT}px;
    }
    section {
        overflow-x: auto;
    }
    .levels {
        display: flex;
        gap: 4px;
    }
    .levels button {
        background: ${c.field};
        color: ${c.textSecondary};
        border: 1px solid ${c.border};
        border-radius: 12px;
        padding: 2px 10px;
        cursor: pointer;
        font-size: 12px;
    }
    .levels button[aria-pressed="true"] {
        background: ${c.raised};
        color: ${c.text};
        border-color: currentColor;
    }
    .levels button.level-error[aria-pressed="true"],
    .levels button.level-fatal[aria-pressed="true"] {
        color: ${c.danger};
    }
    .levels button.level-warn[aria-pressed="true"] {
        color: #f5c04a;
    }
    table {
        width: 100%;
        border-collapse: collapse;
    }
    th,
    td {
        text-align: left;
        padding: 3px 6px;
        border-bottom: 1px solid ${c.divider};
        white-space: nowrap;
    }
    td.message {
        white-space: pre-wrap;
        word-break: break-word;
    }
    th {
        color: ${c.textMuted};
        font-weight: 500;
    }
    .notice {
        color: ${c.textMuted};
    }
    .error {
        color: ${c.danger};
    }
    .level-error,
    .level-fatal {
        color: ${c.danger};
    }
    .level-warn {
        color: #f5c04a;
    }
`;

type Row = Record<string, unknown>;

interface Column {
    key: string;
    label: string;
    show?: (v: unknown, row: Row) => ReactNode;
}

const Table: FC<{ title: string; rows: Row[] | undefined; columns: Column[] }> = ({ title, rows, columns }) => (
    <section>
        <h4>{title}</h4>
        {!rows?.length ? (
            <p className="notice">No data</p>
        ) : (
            <table aria-label={title}>
                <thead>
                    <tr>
                        {columns.map((col) => (
                            <th key={col.key}>{col.label}</th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row, i) => (
                        <tr key={i}>
                            {columns.map((col) => (
                                <td key={col.key} className={col.key === "message" ? "message" : undefined}>
                                    {col.show ? col.show(row[col.key], row) : String(row[col.key] ?? "—")}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        )}
    </section>
);

// the charts of a panel share their pointer: on one of them, all show their values at that instant
const ChartsGroup = createContext<string | undefined>(undefined);

const Chart: FC<{ title: string; series: MetricsSeries[] | undefined; unit: MetricUnit; from: number; to: number }> = ({ title, series, unit, from, to }) => {
    const group = useContext(ChartsGroup);
    const width = useRef(800);
    const option = useMemo(() => (series?.length ? seriesChartOption(series, unit, from, to, () => width.current) : null), [series, unit, from, to]);
    return (
        <div className="chart">
            <h4>{title}</h4>
            {option ? (
                <div className="plot">
                    <EchartsView option={option} label={title} group={group} onSize={(w) => (width.current = w)} />
                </div>
            ) : (
                <p className="notice">No data in this range</p>
            )}
        </div>
    );
};

const Card: FC<{ label: string; value: string }> = ({ label, value }) => (
    <div className="card">
        <b>{value}</b>
        <span>{label}</span>
    </div>
);

const pct = (v: unknown) => formatPercentValue(v);
const bytes = (v: unknown) => formatBytes(v);
const rate = (v: unknown) => formatBytes(v, true);
const time = (v: unknown) => formatTime(v);

// the choices of a filter (all, or one of them)
const Pick: FC<{ label: string; options: string[] | undefined; value: string | undefined; onChange: (v: string | undefined) => void }> = ({
    label,
    options,
    value,
    onChange,
}) => (
    <select aria-label={label} value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">{label}: all</option>
        {(options ?? []).map((o) => (
            <option key={o} value={o}>
                {o}
            </option>
        ))}
    </select>
);

// the levels of the logs shown: none chosen, all of them
const LevelPicker: FC<{ value: string[] | undefined; onChange: (v: string[] | undefined) => void }> = ({ value, onChange }) => {
    const chosen = value ?? [];
    const toggle = (level: string) => {
        const next = chosen.includes(level) ? chosen.filter((l) => l !== level) : [...chosen, level];
        onChange(next.length ? LOG_LEVELS.filter((l) => next.includes(l)) : undefined);
    };
    return (
        <div className="levels" role="group" aria-label="Levels">
            <button type="button" aria-pressed={chosen.length === 0} onClick={() => onChange(undefined)}>
                all
            </button>
            {LOG_LEVELS.map((level) => (
                <button key={level} type="button" className={`level-${level}`} aria-pressed={chosen.includes(level)} onClick={() => toggle(level)}>
                    {level}
                </button>
            ))}
        </div>
    );
};

// The body of each view
const ViewBody: FC<{ data: SystemMetricsData; filters: SystemMetricsFilters; setFilters: (f: SystemMetricsFilters) => void }> = ({
    data,
    filters,
    setFilters,
}) => {
    const d = data as Record<string, any>;
    const { from, to } = data;
    const series = (d.series ?? {}) as Record<string, MetricsSeries[]>;
    const one = (key: "service" | "node" | "replica", v: string | undefined) => setFilters({ ...filters, [key]: v ? [v] : undefined });
    if (data.view === "overview") {
        return (
            <div className="cards">
                <Card label="Swarm nodes (active / total)" value={ofTotal(d.nodes?.active, d.nodes?.total)} />
                <Card label="Containers (running / total)" value={ofTotal(d.containers?.running, d.containers?.total)} />
                <Card label="Swarm volumes" value={String(Number(d.volumes?.total ?? 0))} />
            </div>
        );
    }
    if (data.view === "hosts") {
        return (
            <>
                <div className="cards">
                    <Card label="Platform nodes (active / total)" value={ofTotal(d.nodes?.active, d.nodes?.total)} />
                </div>
                <Table
                    title="Nodes"
                    rows={d.latest}
                    columns={[
                        { key: "node", label: "Node" },
                        { key: "cpuPercent", label: "CPU", show: pct },
                        { key: "memoryUsed", label: "Memory used", show: bytes },
                        { key: "memoryAvailable", label: "Available", show: bytes },
                        { key: "memoryTotal", label: "Total", show: bytes },
                        { key: "memoryPercent", label: "Memory", show: pct },
                        { key: "time", label: "Last update", show: time },
                    ]}
                />
                <div className="charts">
                    <Chart title="CPU" series={series.cpu} unit="percent" from={from} to={to} />
                    <Chart title="Memory" series={series.memory} unit="percent" from={from} to={to} />
                    <Chart title="Network received" series={series.received} unit="bytesPerSecond" from={from} to={to} />
                    <Chart title="Network transmitted" series={series.transmitted} unit="bytesPerSecond" from={from} to={to} />
                </div>
            </>
        );
    }
    if (data.view === "containers") {
        return (
            <>
                <div className="bar">
                    <Pick label="Service" options={d.options?.services} value={filters.service?.[0]} onChange={(v) => one("service", v)} />
                    <Pick label="Node" options={d.options?.nodes} value={filters.node?.[0]} onChange={(v) => one("node", v)} />
                    <Pick label="Replica" options={d.options?.replicas} value={filters.replica?.[0]} onChange={(v) => one("replica", v)} />
                </div>
                <div className="cards">
                    <Card label="Containers (running / total)" value={ofTotal(d.counts?.running, d.counts?.total)} />
                </div>
                <Table
                    title="Containers"
                    rows={d.latest}
                    columns={[
                        { key: "service", label: "Service" },
                        { key: "node", label: "Node" },
                        { key: "replica", label: "Replica" },
                        { key: "state", label: "State" },
                        { key: "cpuPercent", label: "CPU", show: pct },
                        { key: "memoryUsed", label: "Memory used", show: bytes },
                        { key: "memoryTotal", label: "Limit", show: bytes },
                        { key: "memoryPercent", label: "Memory", show: pct },
                        { key: "received", label: "Received", show: rate },
                        { key: "transmitted", label: "Transmitted", show: rate },
                        { key: "time", label: "Last update", show: time },
                    ]}
                />
                <div className="charts">
                    <Chart title="CPU" series={series.cpu} unit="percent" from={from} to={to} />
                    <Chart title="Memory" series={series.memory} unit="percent" from={from} to={to} />
                    <Chart title="Network received" series={series.received} unit="bytesPerSecond" from={from} to={to} />
                    <Chart title="Network transmitted" series={series.transmitted} unit="bytesPerSecond" from={from} to={to} />
                </div>
            </>
        );
    }
    if (data.view === "volumes") {
        return (
            <>
                <div className="bar">
                    <Pick label="Node" options={d.options?.nodes} value={filters.node?.[0]} onChange={(v) => one("node", v)} />
                    <Pick label="Service" options={d.options?.services} value={filters.service?.[0]} onChange={(v) => one("service", v)} />
                </div>
                <Table
                    title="Volumes"
                    rows={d.latest}
                    columns={[
                        { key: "service", label: "Service" },
                        { key: "node", label: "Node" },
                        { key: "volume", label: "Volume" },
                        { key: "driver", label: "Driver" },
                        { key: "used", label: "Used", show: bytes },
                        { key: "total", label: "Total", show: bytes },
                        { key: "time", label: "Last update", show: time },
                    ]}
                />
                <div className="charts">
                    <Chart title="Used" series={series.used} unit="bytes" from={from} to={to} />
                </div>
            </>
        );
    }
    if (data.view === "logs") {
        return (
            <>
                <div className="bar">
                    <LevelPicker value={filters.level} onChange={(level) => setFilters({ ...filters, level })} />
                    <Pick label="Service" options={d.options?.services} value={filters.service?.[0]} onChange={(v) => setFilters({ ...filters, service: v ? [v] : undefined, replica: undefined })} />
                    <Pick label="Replica" options={d.options?.replicas} value={filters.replica?.[0]} onChange={(v) => one("replica", v)} />
                    <SearchBox value={filters.text ?? ""} onChange={(text) => setFilters({ ...filters, text: text || undefined })} />
                </div>
                <Table
                    title={`The last ${Array.isArray(d.entries) ? d.entries.length : 0} entries`}
                    rows={d.entries}
                    columns={[
                        { key: "time", label: "Time", show: time },
                        { key: "level", label: "Level", show: (v) => <span className={`level-${String(v)}`}>{String(v)}</span> },
                        { key: "service", label: "Service" },
                        { key: "replica", label: "Replica" },
                        { key: "message", label: "Message" },
                    ]}
                />
            </>
        );
    }
    const failures = (d.failures15m ?? []) as Row[];
    const latest = (d.latest ?? []) as Row[];
    return (
        <>
            <div className="cards">
                {latest.map((r) => (
                    <Card
                        key={String(r.cluster)}
                        label={`${String(r.cluster)}: new failures (15 min) · waiting`}
                        value={`${Number(failures.find((f) => f.cluster === r.cluster)?.failures ?? 0)} · ${Number(r.waiting ?? 0)}`}
                    />
                ))}
            </div>
            <Table
                title="WAL archiver"
                rows={latest}
                columns={[
                    { key: "cluster", label: "Cluster" },
                    { key: "archiveMode", label: "Archive mode" },
                    { key: "failures", label: "Cumulative failures" },
                    { key: "lastFailedWal", label: "Last failed WAL" },
                    { key: "waiting", label: "Waiting" },
                    { key: "walBytes", label: "pg_wal size", show: bytes },
                    { key: "sinceLastArchive", label: "Since last archive", show: formatSeconds },
                    { key: "inactiveSlots", label: "Inactive slots" },
                    { key: "slotRetainedBytes", label: "Held by slots", show: bytes },
                    { key: "time", label: "Last update", show: time },
                ]}
            />
            <div className="charts">
                <Chart title="New archive failures" series={series.failures} unit="count" from={from} to={to} />
                <Chart title="Segments waiting to be archived" series={series.waiting} unit="count" from={from} to={to} />
                <Chart title="pg_wal size" series={series.walBytes} unit="bytes" from={from} to={to} />
                <Chart title="WAL held by replication slots" series={series.slotRetainedBytes} unit="bytes" from={from} to={to} />
                <Chart title="Time since the last archived segment" series={series.sinceLastArchive} unit="seconds" from={from} to={to} />
            </div>
        </>
    );
};

// the text searched in the messages: sent when Enter is pressed or the box is left
const SearchBox: FC<{ value: string; onChange: (v: string) => void }> = ({ value, onChange }) => {
    const [text, setText] = useState(value);
    useEffect(() => setText(value), [value]);
    return (
        <input
            aria-label="Search in the messages"
            placeholder="Search in the messages"
            value={text}
            maxLength={200}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => text !== value && onChange(text)}
            onKeyDown={(e) => e.key === "Enter" && onChange(text)}
        />
    );
};

export const SystemMetricsPanel: FC<{
    view: SystemMetricsView;
    groupId: number;
    digitalTwinId: number;
    load: SystemMetricsLoader | undefined;
    paused?: boolean;
}> = ({ view, groupId, digitalTwinId, load, paused = false }) => {
    const [range, setRange] = useState<SystemMetricsRange>(DEFAULT_SYSTEM_METRICS_RANGE);
    const [filters, setFilters] = useState<SystemMetricsFilters>({});
    const [data, setData] = useState<SystemMetricsData | null>(null);
    const [error, setError] = useState<string | null>(null);
    const chartsGroup = useId();
    const filtersKey = JSON.stringify(filters);
    useEffect(() => {
        if (paused || !load) return;
        let controller: AbortController | null = null;
        let cancelled = false;
        const ms = SYSTEM_METRICS_RANGES.find((r) => r.value === range)?.ms ?? 3600_000;
        const read = async () => {
            if (typeof document !== "undefined" && document.hidden) return;
            controller?.abort();
            controller = new AbortController();
            const to = Date.now();
            try {
                const result = await load(groupId, digitalTwinId, view, to - ms, to, JSON.parse(filtersKey), controller.signal);
                if (cancelled) return;
                setData(result);
                setError(null);
            } catch (err: any) {
                if (cancelled || err?.name === "CanceledError" || err?.name === "AbortError") return;
                setError(err?.response?.data?.message || err?.message || "The system metrics could not be read");
            }
        };
        void read();
        const timer = window.setInterval(read, SYSTEM_METRICS_REFRESH_MS);
        return () => {
            cancelled = true;
            controller?.abort();
            window.clearInterval(timer);
        };
    }, [load, groupId, digitalTwinId, view, range, filtersKey, paused]);

    return (
        <Box>
            <div className="bar">
                <h3>{SYSTEM_METRICS_VIEW_LABELS[view]}</h3>
                {view !== "overview" && (
                    <select aria-label="Time range" value={range} onChange={(e) => setRange(e.target.value as SystemMetricsRange)}>
                        {SYSTEM_METRICS_RANGES.map((r) => (
                            <option key={r.value} value={r.value}>
                                {r.label}
                            </option>
                        ))}
                    </select>
                )}
            </div>
            {error && (
                <p className="error" role="alert">
                    {error}
                </p>
            )}
            {data?.missing ? (
                <p className="notice">
                    {view === "wal" ? "The WAL archiver is not on in this platform." : "This platform does not keep these metrics yet."} ({data.missing})
                </p>
            ) : data && data.view === view ? (
                <ChartsGroup.Provider value={chartsGroup}>
                    <ViewBody data={data} filters={filters} setFilters={setFilters} />
                </ChartsGroup.Provider>
            ) : (
                !error && <p className="notice">Loading…</p>
            )}
        </Box>
    );
};

