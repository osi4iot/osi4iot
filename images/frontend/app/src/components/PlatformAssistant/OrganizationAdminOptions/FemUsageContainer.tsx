// "FEM usage" section of the organization admin: what the FEM jobs of fem_runner consumed (docs/fem_runner.md, 6.2) in a
// month, by day and broken down by group, asset, digital twin, user, kind, source and pool, with the limits of the
// organization: its CPU quota of the month, the jobs it and each group may run at once and its pool. The platform
// administrator changes them; the organization's administrator sees them.
import { FC, useCallback, useEffect, useMemo, useState } from "react";
import { AxiosError, AxiosResponse } from "axios";
import { toast } from "react-toastify";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";

import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import axiosErrorHandler from "../../../tools/axiosErrorHandler";
import { useIsPlatformAdmin, usePersistentState } from "../../../state";
import { IOrgManaged } from "../TableColumns/organizationsManagedColumns";
import { panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import {
    Card,
    ChartBox,
    currentMonth,
    Empty,
    Field,
    formatInt,
    IconButton,
    LimitRow,
    monthLabel,
    MonthNav,
    monthRange,
    niceMax,
    Note,
    Page,
    PrimaryButton,
    Progress,
    Select,
    shiftMonth,
    TabButton,
    Table,
    TableWrap,
    Tabs,
    Tile,
    Tiles,
    Toolbar,
} from "./LlmUsageContainer";

// ---------------------------------------------------------------- data

export interface FemUsageTotals {
    jobs: number;
    done: number;
    cpuSeconds: number;
    wallSeconds: number;
    peakMemoryMb: number;
    resultBytes: number;
}

export interface FemUsageSummary {
    from: string;
    to: string;
    totals: FemUsageTotals;
    byGroup: (FemUsageTotals & { groupId: number; groupName: string })[];
    byAsset: (FemUsageTotals & { assetId: number; assetName: string; groupName: string })[];
    byDigitalTwin: (FemUsageTotals & { digitalTwinId: number; digitalTwinName: string; groupName: string })[];
    byUser: (FemUsageTotals & { userName: string })[];
    byKind: (FemUsageTotals & { kind: string })[];
    bySource: (FemUsageTotals & { source: string })[];
    byPool: (FemUsageTotals & { pool: string })[];
    daily: (FemUsageTotals & { day: string })[];
}

export interface FemRunnerSettings {
    monthlyCpuSeconds: number; // 0: no limit
    maxRunningOrg: number; // 0: that of its pool
    maxRunningGroup: number;
    pool: string; // "": the shared pool
    monthCpuSeconds: number; // this month, the jobs running included
    jobsRunning: number;
    jobsWaiting: number;
}

const emptyTotals: FemUsageTotals = { jobs: 0, done: 0, cpuSeconds: 0, wallSeconds: 0, peakMemoryMb: 0, resultBytes: 0 };

// A duration as people read it: seconds, minutes or hours
export const formatDuration = (seconds: number) => {
    if (!seconds || seconds < 90) return `${Math.round(seconds || 0)} s`;
    if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
    return `${(seconds / 3600).toFixed(seconds < 36000 ? 1 : 0)} h`;
};

export const formatBytes = (bytes: number) => {
    if (bytes < 1 << 20) return `${Math.round(bytes / 1024)} KB`;
    if (bytes < 1 << 30) return `${(bytes / (1 << 20)).toFixed(1)} MB`;
    return `${(bytes / (1 << 30)).toFixed(2)} GB`;
};

// Every day of the month, with zeros where nothing ended
export const fillFemDays = (month: string, daily: FemUsageSummary["daily"]) => {
    const { days } = monthRange(month);
    const byDay = new Map(daily.map((d) => [d.day, d]));
    return Array.from({ length: days }, (_, i) => {
        const day = `${month}-${String(i + 1).padStart(2, "0")}`;
        return byDay.get(day) ?? { ...emptyTotals, day };
    });
};

const KIND_LABEL: Record<string, string> = {
    viewer: "FEM model",
    solve: "FEM model (solve)",
    parametric: "Parametric study",
    reduced: "Reduced order model",
};
const SOURCE_LABEL: Record<string, string> = {
    pipeline: "FEM Runner node",
    agent: "AI agent",
    frontend: "Viewer",
};

export type FemBreakdownKey = "groups" | "assets" | "twins" | "users" | "kinds" | "sources" | "pools";

export const femBreakdownRows = (
    summary: FemUsageSummary,
    key: FemBreakdownKey,
): { key: string; name: string; secondary?: string; totals: FemUsageTotals }[] => {
    switch (key) {
        case "groups":
            return summary.byGroup.map((g) => ({ key: `g${g.groupId}`, name: g.groupName || `Group ${g.groupId}`, totals: g }));
        case "assets":
            return summary.byAsset.map((a) => ({
                key: `a${a.assetId}`,
                name: a.assetName || `Asset ${a.assetId}`,
                secondary: a.groupName,
                totals: a,
            }));
        case "twins":
            return summary.byDigitalTwin.map((d) => ({
                key: `d${d.digitalTwinId}`,
                name: d.digitalTwinName || `Digital twin ${d.digitalTwinId}`,
                secondary: d.groupName,
                totals: d,
            }));
        case "users":
            return summary.byUser.map((u) => ({ key: `u${u.userName}`, name: u.userName, totals: u }));
        case "kinds":
            return summary.byKind.map((k) => ({ key: `k${k.kind}`, name: KIND_LABEL[k.kind] ?? k.kind, totals: k }));
        case "sources":
            return summary.bySource.map((s) => ({
                key: `s${s.source}`,
                name: SOURCE_LABEL[s.source] ?? (s.source || "Other"),
                totals: s,
            }));
        case "pools":
            return summary.byPool.map((p) => ({ key: `p${p.pool}`, name: p.pool || "shared", totals: p }));
    }
};

// ---------------------------------------------------------------- daily chart

const CHART_W = 1000;
const CHART_H = 200;
const PAD = { top: 12, right: 8, bottom: 26, left: 48 };

const DailyCpuChart: FC<{ month: string; daily: FemUsageSummary["daily"] }> = ({ month, daily }) => {
    const days = useMemo(() => fillFemDays(month, daily), [month, daily]);
    const [hover, setHover] = useState<number | null>(null);
    const hours = days.map((d) => d.cpuSeconds / 3600);
    const max = niceMax(Math.max(...hours, 0));
    const innerW = CHART_W - PAD.left - PAD.right;
    const innerH = CHART_H - PAD.top - PAD.bottom;
    const slot = innerW / days.length;
    const barW = Math.max(2, slot * 0.7);
    const hovered = hover === null ? null : days[hover];
    return (
        <ChartBox>
            <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} role="img" aria-label="CPU hours per day">
                {[0, 0.5, 1].map((f) => {
                    const y = PAD.top + innerH * (1 - f);
                    return (
                        <g key={f}>
                            <line x1={PAD.left} x2={CHART_W - PAD.right} y1={y} y2={y} stroke={c.divider} />
                            <text x={PAD.left - 8} y={y + 4} textAnchor="end" fontSize="11" fill={c.textMuted}>
                                {(max * f).toFixed(max * f < 10 ? 1 : 0)} h
                            </text>
                        </g>
                    );
                })}
                {days.map((d, i) => {
                    const h = (hours[i] / max) * innerH;
                    const x = PAD.left + i * slot + (slot - barW) / 2;
                    return (
                        <g key={d.day} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                            <rect x={PAD.left + i * slot} y={PAD.top} width={slot} height={innerH} fill="transparent" />
                            <rect
                                x={x}
                                y={PAD.top + innerH - h}
                                width={barW}
                                height={h}
                                rx={2}
                                fill={hover === i ? c.accentText : c.accent}
                            />
                            {(i === 0 || (i + 1) % 5 === 0) && (
                                <text x={x + barW / 2} y={CHART_H - 8} textAnchor="middle" fontSize="11" fill={c.textMuted}>
                                    {i + 1}
                                </text>
                            )}
                        </g>
                    );
                })}
            </svg>
            {hovered && hover !== null && (
                <div className="tooltip" style={{ left: `${((PAD.left + (hover + 0.5) * slot) / CHART_W) * 100}%` }}>
                    <b>{hovered.day}</b>
                    <br />
                    CPU {formatDuration(hovered.cpuSeconds)} · {formatInt(hovered.jobs)} jobs
                </div>
            )}
        </ChartBox>
    );
};

// ---------------------------------------------------------------- breakdown

const TABS: { key: FemBreakdownKey; label: string }[] = [
    { key: "groups", label: "Groups" },
    { key: "assets", label: "Assets" },
    { key: "twins", label: "Digital twins" },
    { key: "users", label: "Users" },
    { key: "kinds", label: "Kind" },
    { key: "sources", label: "Sent from" },
    { key: "pools", label: "Pool" },
];

const FemBreakdown: FC<{ summary: FemUsageSummary }> = ({ summary }) => {
    const [tab, setTab] = useState<FemBreakdownKey>("groups");
    const rows = femBreakdownRows(summary, tab);
    const total = summary.totals.cpuSeconds || 1;
    return (
        <Card aria-labelledby="fem-usage-breakdown">
            <h2 id="fem-usage-breakdown">Breakdown</h2>
            <Tabs role="tablist">
                {TABS.map((t) => (
                    <TabButton
                        key={t.key}
                        type="button"
                        role="tab"
                        aria-selected={tab === t.key}
                        $selected={tab === t.key}
                        onClick={() => setTab(t.key)}
                    >
                        {t.label}
                    </TabButton>
                ))}
            </Tabs>
            {rows.length === 0 ? (
                <Empty>Nothing this month.</Empty>
            ) : (
                <TableWrap>
                    <Table>
                        <thead>
                            <tr>
                                <th scope="col">{TABS.find((t) => t.key === tab)?.label}</th>
                                <th scope="col">Jobs</th>
                                <th scope="col">Done</th>
                                <th scope="col">CPU</th>
                                <th scope="col">Time</th>
                                <th scope="col">Results</th>
                                <th scope="col">Share of the CPU</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r) => {
                                const share = r.totals.cpuSeconds / total;
                                return (
                                    <tr key={r.key}>
                                        <td>
                                            {r.name}
                                            {r.secondary && <span className="secondary">{r.secondary}</span>}
                                        </td>
                                        <td>{formatInt(r.totals.jobs)}</td>
                                        <td>{formatInt(r.totals.done)}</td>
                                        <td>{formatDuration(r.totals.cpuSeconds)}</td>
                                        <td>{formatDuration(r.totals.wallSeconds)}</td>
                                        <td>{formatBytes(r.totals.resultBytes)}</td>
                                        <td>
                                            <div className="share">
                                                {Math.round(share * 100)} %
                                                <div className="shareBar">
                                                    <div className="shareFill" style={{ width: `${share * 100}%` }} />
                                                </div>
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </Table>
                </TableWrap>
            )}
        </Card>
    );
};

// ---------------------------------------------------------------- limits

const LimitsCard: FC<{
    settings: FemRunnerSettings;
    editable: boolean;
    saving: boolean;
    onSave: (s: { monthlyCpuSeconds: number; maxRunningOrg: number; maxRunningGroup: number; pool: string }) => void;
}> = ({ settings, editable, saving, onSave }) => {
    const [hours, setHours] = useState(String(settings.monthlyCpuSeconds / 3600));
    const [org, setOrg] = useState(String(settings.maxRunningOrg));
    const [group, setGroup] = useState(String(settings.maxRunningGroup));
    const [pool, setPool] = useState(settings.pool);
    useEffect(() => {
        setHours(String(settings.monthlyCpuSeconds / 3600));
        setOrg(String(settings.maxRunningOrg));
        setGroup(String(settings.maxRunningGroup));
        setPool(settings.pool);
    }, [settings]);

    const limit = settings.monthlyCpuSeconds;
    const used = settings.monthCpuSeconds;
    const fraction = limit > 0 ? Math.min(1, used / limit) : 0;
    const hoursNumber = Number(hours);
    const orgNumber = Number(org);
    const groupNumber = Number(group);
    const valid =
        Number.isFinite(hoursNumber) &&
        hoursNumber >= 0 &&
        Number.isInteger(orgNumber) &&
        orgNumber >= 0 &&
        orgNumber <= 1000 &&
        Number.isInteger(groupNumber) &&
        groupNumber >= 0 &&
        groupNumber <= 1000 &&
        /^([a-z0-9_-]{1,40})?$/.test(pool) &&
        pool !== "shared" &&
        pool !== "cfd";
    return (
        <Card aria-labelledby="fem-usage-limits">
            <h2 id="fem-usage-limits">Limits</h2>
            <LimitRow>
                <Progress>
                    <div className="text">
                        <span>CPU this month: {formatDuration(used)}</span>
                        <span>{limit > 0 ? `of ${formatDuration(limit)}` : "no limit"}</span>
                    </div>
                    <div className="bar">
                        <div
                            className="fill"
                            style={{ width: `${fraction * 100}%`, background: fraction >= 1 ? c.danger : c.accent }}
                        />
                    </div>
                </Progress>
                <span style={{ color: c.textSecondary, fontSize: 13 }}>
                    {formatInt(settings.jobsRunning)} running · {formatInt(settings.jobsWaiting)} waiting
                </span>
            </LimitRow>
            {editable ? (
                <LimitRow style={{ marginTop: 16 }}>
                    <Field>
                        CPU hours a month (0: no limit)
                        <input type="number" min={0} step="any" value={hours} onChange={(e) => setHours(e.target.value)} />
                    </Field>
                    <Field>
                        Jobs at once (0: the pool's)
                        <input
                            className="short"
                            type="number"
                            min={0}
                            max={1000}
                            value={org}
                            onChange={(e) => setOrg(e.target.value)}
                        />
                    </Field>
                    <Field>
                        Per group (0: the pool's)
                        <input
                            className="short"
                            type="number"
                            min={0}
                            max={1000}
                            value={group}
                            onChange={(e) => setGroup(e.target.value)}
                        />
                    </Field>
                    <Field>
                        Exclusive pool (empty: shared)
                        <input value={pool} onChange={(e) => setPool(e.target.value.trim())} placeholder="shared" />
                    </Field>
                    <PrimaryButton
                        type="button"
                        disabled={!valid || saving}
                        onClick={() =>
                            onSave({
                                monthlyCpuSeconds: Math.round(hoursNumber * 3600),
                                maxRunningOrg: orgNumber,
                                maxRunningGroup: groupNumber,
                                pool,
                            })
                        }
                    >
                        Save
                    </PrimaryButton>
                </LimitRow>
            ) : (
                <Note>
                    Jobs at once: {settings.maxRunningOrg || "those of the pool"} for the organization,{" "}
                    {settings.maxRunningGroup || "those of the pool"} for each group · Pool: {settings.pool || "shared"}.
                    The platform administrator changes them.
                </Note>
            )}
            <Note>
                A job is refused once the CPU of the month reaches the limit; one running ends anyway. An exclusive pool
                must exist on the platform ('osi4iot service fem_pool').
            </Note>
        </Card>
    );
};

// ---------------------------------------------------------------- container

interface FemUsageContainerProps {
    orgsManaged: IOrgManaged[];
}

const FemUsageContainer: FC<FemUsageContainerProps> = ({ orgsManaged }) => {
    const { accessToken, refreshToken } = useAuthState();
    const isPlatformAdmin = useIsPlatformAdmin();
    const authDispatch = useAuthDispatch();
    const [orgId, setOrgId] = usePersistentState<number | null>("org.femUsage.orgId", null);
    const [month, setMonth] = usePersistentState<string>("org.femUsage.month", currentMonth());
    const [summary, setSummary] = useState<FemUsageSummary | null>(null);
    const [settings, setSettings] = useState<FemRunnerSettings | null>(null);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);

    const selectedOrg = orgsManaged.find((o) => o.id === orgId) ?? orgsManaged[0];
    const selectedOrgId = selectedOrg?.id;
    const baseUrl = `${getProtocol()}://${getDomainName()}/admin_api`;

    const load = useCallback(() => {
        if (!selectedOrgId) return;
        const { from, to } = monthRange(month);
        const axios = getAxiosInstance(refreshToken, authDispatch);
        setLoading(true);
        Promise.all([
            axios
                .get(`${baseUrl}/fem_runner_usage/${selectedOrgId}?from=${from}&to=${to}`, axiosAuth(accessToken))
                .then((response: AxiosResponse<FemUsageSummary>) => setSummary(response.data)),
            axios
                .get(`${baseUrl}/fem_runner_settings/${selectedOrgId}`, axiosAuth(accessToken))
                .then((response: AxiosResponse<FemRunnerSettings>) => setSettings(response.data)),
        ])
            .catch((error: AxiosError) => {
                setSummary(null);
                axiosErrorHandler(error, authDispatch);
            })
            .finally(() => setLoading(false));
    }, [selectedOrgId, month, baseUrl, accessToken, refreshToken, authDispatch]);

    useEffect(() => {
        load();
    }, [load]);

    const saveSettings = (s: { monthlyCpuSeconds: number; maxRunningOrg: number; maxRunningGroup: number; pool: string }) => {
        if (!selectedOrgId) return;
        setSaving(true);
        getAxiosInstance(refreshToken, authDispatch)
            .put(
                `${baseUrl}/fem_runner_settings/${selectedOrgId}`,
                {
                    femMonthlyCpuSeconds: s.monthlyCpuSeconds,
                    femMaxRunningOrg: s.maxRunningOrg,
                    femMaxRunningGroup: s.maxRunningGroup,
                    femPool: s.pool,
                },
                axiosAuth(accessToken),
            )
            .then(() => {
                toast.success("Limits of the FEM jobs saved");
                load();
            })
            .catch((error: AxiosError) => axiosErrorHandler(error, authDispatch))
            .finally(() => setSaving(false));
    };

    const isCurrentMonth = month === currentMonth();
    const totals = summary?.totals;

    return (
        <Page>
            <Toolbar>
                <h1>FEM usage</h1>
                {orgsManaged.length > 1 && (
                    <Select aria-label="Organization" value={selectedOrgId ?? ""} onChange={(e) => setOrgId(Number(e.target.value))}>
                        {orgsManaged.map((o) => (
                            <option key={o.id} value={o.id}>
                                {o.name}
                            </option>
                        ))}
                    </Select>
                )}
                <MonthNav>
                    <IconButton type="button" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}>
                        <ChevronLeft aria-hidden="true" />
                    </IconButton>
                    <span aria-live="polite">{monthLabel(month)}</span>
                    <IconButton
                        type="button"
                        aria-label="Next month"
                        disabled={isCurrentMonth}
                        onClick={() => setMonth(shiftMonth(month, 1))}
                    >
                        <ChevronRight aria-hidden="true" />
                    </IconButton>
                </MonthNav>
                <IconButton type="button" aria-label="Refresh" title="Refresh" onClick={load} disabled={loading}>
                    <RefreshCw aria-hidden="true" />
                </IconButton>
            </Toolbar>

            {!selectedOrg && <Empty>You do not manage any organization.</Empty>}

            {settings && (
                <LimitsCard settings={settings} editable={isPlatformAdmin} saving={saving} onSave={saveSettings} />
            )}

            {summary && totals && (
                <>
                    <Tiles>
                        <Tile>
                            <div className="label">CPU</div>
                            <div className="value">{formatDuration(totals.cpuSeconds)}</div>
                            <div className="sub">of the jobs that ended</div>
                        </Tile>
                        <Tile>
                            <div className="label">Jobs</div>
                            <div className="value">{formatInt(totals.jobs)}</div>
                            <div className="sub">
                                {formatInt(totals.done)} done · {formatInt(totals.jobs - totals.done)} failed, cancelled or
                                stopped
                            </div>
                        </Tile>
                        <Tile>
                            <div className="label">Time</div>
                            <div className="value">{formatDuration(totals.wallSeconds)}</div>
                            <div className="sub">largest memory of a job: {formatInt(totals.peakMemoryMb)} MB</div>
                        </Tile>
                        <Tile>
                            <div className="label">Results</div>
                            <div className="value">{formatBytes(totals.resultBytes)}</div>
                            <div className="sub">written to the bucket</div>
                        </Tile>
                    </Tiles>

                    <Card aria-labelledby="fem-usage-daily">
                        <h2 id="fem-usage-daily">CPU per day (UTC, by the day the job ended)</h2>
                        <DailyCpuChart month={month} daily={summary.daily} />
                    </Card>

                    <FemBreakdown summary={summary} />
                </>
            )}
            {loading && !summary && <Empty>Loading…</Empty>}
        </Page>
    );
};

export default FemUsageContainer;
