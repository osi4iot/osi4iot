// The FEM runner logs panel (docs/fem_runner.md, 9.5): the FEM calculations of the digital twin in fem_runner. Logs: the
// ones that wait or calculate, with the log of one as it is written (when none does, that of the last one). History:
// those that ended, each with its log. The group's editors cancel them. admin_api is asked every few seconds while one
// goes on (femJob.controller.ts).
import { FC, Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { Ban, Check, ChevronDown, ChevronRight, Copy } from "lucide-react";
import { toast } from "react-toastify";
import { scrollbarStyle } from "../../../Tools/FormTools";
import { TONE_COLORS } from "./historyPanels";
import type { ApiAuth } from "./viewerLayoutApi";
import {
    FEM_JOB_ACTIVE,
    FemJob,
    FemJobLogChunk,
    cancelFemJob,
    duration,
    femJobError,
    femJobLogText,
    femJobMemory,
    femJobStateText,
    femJobSummary,
    femJobTitle,
    listFemJobs,
    readFemJobLog,
} from "./femJobsApi";

// how often the jobs and the log are read: while one goes on, and to notice a new one
export const FEM_PANEL_ACTIVE_MS = 3000;
export const FEM_PANEL_IDLE_MS = 10000;
const LISTED = 100;

const Wrap = styled.div`
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 10px 10px;
    box-sizing: border-box;
    font:
        400 13px Roboto,
        "Helvetica Neue",
        Arial,
        sans-serif;
    color: #e6e8eb;

    p {
        margin: 0;
        font-size: 12px;
        color: #9aa1aa;
    }
    .error {
        color: ${TONE_COLORS.danger.fg};
        overflow-wrap: anywhere;
    }
    button {
        font: inherit;
        cursor: pointer;
    }
    button:focus-visible {
        outline: 2px solid #6ea8ff;
        outline-offset: 1px;
    }
    svg {
        width: 14px;
        height: 14px;
        flex: none;
    }
`;

const Tabs = styled.div`
    display: flex;
    gap: 4px;
    border-bottom: 1px solid #2c3137;

    button {
        background: none;
        border: 0;
        border-bottom: 2px solid transparent;
        color: #9aa1aa;
        padding: 4px 10px 6px;
        font-weight: 600;
    }
    button[aria-selected="true"] {
        color: #e6e8eb;
        border-bottom-color: #6ea8ff;
    }
`;

const Body = styled.div`
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow: auto;
    ${scrollbarStyle}
`;

export const Action = styled.button`
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: #22262b;
    border: 1px solid #343a41;
    border-radius: 6px;
    color: #c7d0d9;
    font-size: 12px !important;
    padding: 3px 8px;
    white-space: nowrap;

    &:hover:not(:disabled) {
        border-color: #56606b;
    }
    &:disabled {
        opacity: 0.5;
        cursor: default;
    }
`;

const JobRow = styled.div<{ $on: boolean }>`
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border: 1px solid ${({ $on }) => ($on ? "#4a6da8" : "#2c3137")};
    border-radius: 8px;
    background: ${({ $on }) => ($on ? "rgba(110, 168, 255, 0.08)" : "transparent")};

    .what {
        flex: 1;
        min-width: 0;
        background: none;
        border: 0;
        padding: 0;
        color: inherit;
        text-align: left;
        overflow-wrap: anywhere;
    }
    small {
        display: block;
        font-size: 12px;
        color: #9aa1aa;
    }
`;

const Log = styled.div<{ $fill: boolean }>`
    position: relative;
    display: flex;
    ${({ $fill }) => ($fill ? "flex: 1; min-height: 90px;" : "max-height: 240px;")}

    pre {
        flex: 1;
        min-width: 0;
        margin: 0;
        padding: 8px 10px;
        overflow: auto;
        box-sizing: border-box;
        background: #0e1013;
        border: 1px solid #22262b;
        border-radius: 8px;
        color: #c7d0d9;
        font:
            12px/1.5 "JetBrains Mono",
            "Roboto Mono",
            Menlo,
            Consolas,
            monospace;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        ${scrollbarStyle}
    }
    pre:focus-visible {
        outline: 2px solid #6ea8ff;
    }
    > button {
        position: absolute;
        top: 6px;
        right: 14px;
    }
`;

export const Table = styled.table`
    width: 100%;
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;

    th {
        position: sticky;
        top: 0;
        z-index: 1;
        background: #181b1f;
        color: #9aa1aa;
        font-size: 11px;
        font-weight: 600;
        text-align: left;
        padding: 6px 8px;
        border-bottom: 1px solid #2c3137;
        white-space: nowrap;
    }
    td {
        padding: 6px 8px;
        border-bottom: 1px solid #22262b;
        vertical-align: top;
    }
    tr.row:hover td {
        background: rgba(255, 255, 255, 0.03);
    }
    .nowrap {
        white-space: nowrap;
    }
    .open {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        background: none;
        border: 0;
        padding: 0;
        color: inherit;
        white-space: nowrap;
    }
    .detail p {
        margin-bottom: 6px;
    }
`;

const stateTone = (state: string) =>
    TONE_COLORS[state === "done" ? "ok" : state === "failed" || state === "timeout" ? "danger" : state === "running" ? "info" : "muted"];

export const State: FC<{ state: string }> = ({ state }) => <b style={{ color: stateTone(state).fg }}>{femJobStateText(state)}</b>;

interface Twin {
    groupId: Id;
    digitalTwinId: Id;
    auth: ApiAuth;
    paused: boolean;
}

const hidden = () => typeof document !== "undefined" && document.hidden;

const useFemJobs = ({ groupId, digitalTwinId, auth, paused }: Twin) => {
    const [jobs, setJobs] = useState<FemJob[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const active = (jobs ?? []).some((j) => FEM_JOB_ACTIVE.includes(j.state));
    useEffect(() => {
        if (paused) return;
        let stopped = false;
        const read = async () => {
            if (hidden()) return;
            try {
                const list = await listFemJobs({ groupId, digitalTwinId }, auth, LISTED);
                if (stopped) return;
                setJobs(list);
                setError(null);
            } catch (err) {
                if (!stopped) setError(femJobError(err));
            }
        };
        void read();
        const timer = setInterval(() => void read(), active ? FEM_PANEL_ACTIVE_MS : FEM_PANEL_IDLE_MS);
        return () => {
            stopped = true;
            clearInterval(timer);
        };
    }, [groupId, digitalTwinId, auth, paused, active]);
    const update = useCallback((job: FemJob) => setJobs((list) => (list ?? []).map((j) => (j.id === job.id ? job : j))), []);
    return { jobs, error, update };
};

// the log of a job, which follows its end while it is at the end. Mounted once per job (key).
export const FemJobLog: FC<{ job: FemJob; groupId: Id; auth: ApiAuth; paused?: boolean; fill?: boolean }> = ({
    job,
    groupId,
    auth,
    paused = false,
    fill = false,
}) => {
    const [chunks, setChunks] = useState<FemJobLogChunk[]>([]);
    const [read, setRead] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const last = useRef(0);
    const pre = useRef<HTMLPreElement>(null);
    const atEnd = useRef(true);
    const active = FEM_JOB_ACTIVE.includes(job.state);

    useEffect(() => {
        if (paused) return;
        let stopped = false;
        let busy = false;
        // when it ends, all of it again: a part saved by another replica of admin_api may have come late
        if (!active) last.current = 0;
        const next = async () => {
            if (busy || hidden()) return;
            busy = true;
            try {
                const after = last.current;
                const parts = await readFemJobLog(groupId, job.id, after, auth);
                if (stopped) return;
                if (parts.length > 0) {
                    last.current = parts[parts.length - 1].id;
                    setChunks((list) => (after === 0 ? parts : [...list, ...parts]));
                }
                setRead(true);
                setError(null);
            } catch (err) {
                if (!stopped) setError(femJobError(err));
            } finally {
                busy = false;
            }
        };
        void next();
        if (!active) return () => void (stopped = true);
        const timer = setInterval(() => void next(), FEM_PANEL_ACTIVE_MS);
        return () => {
            stopped = true;
            clearInterval(timer);
        };
    }, [groupId, job.id, auth, paused, active]);

    const text = useMemo(() => femJobLogText(chunks) || job.log || "", [chunks, job.log]);
    useLayoutEffect(() => {
        if (atEnd.current && pre.current) pre.current.scrollTop = pre.current.scrollHeight;
    }, [text]);

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            toast.error("The log could not be copied");
        }
    };

    if (error && !text) return <p className="error">{error}</p>;
    if (!text) {
        if (job.state === "queued") return <p>It waits for its turn: its log starts when a replica of fem_runner takes it.</p>;
        return <p>{!read ? "Reading the log…" : active ? "It has not written anything yet." : "Its log is not kept (30 days)."}</p>;
    }
    return (
        <Log $fill={fill}>
            <pre
                ref={pre}
                role="log"
                tabIndex={0}
                aria-label={`Log of the FEM job ${job.id}`}
                onScroll={(e) => {
                    const el = e.currentTarget;
                    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
                }}
            >
                {text}
            </pre>
            <Action type="button" onClick={() => void copy()} aria-label="Copy the log">
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                {copied ? "Copied" : "Copy"}
            </Action>
        </Log>
    );
};

export interface FemRunnerPanelProps {
    groupId: Id;
    digitalTwinId: Id;
    auth: ApiAuth;
    // an Editor of the group
    canCancel: boolean;
    paused?: boolean;
}

export const FemRunnerPanel: FC<FemRunnerPanelProps> = ({ groupId, digitalTwinId, auth, canCancel, paused = false }) => {
    const { jobs, error, update } = useFemJobs({ groupId, digitalTwinId, auth, paused });
    const [tab, setTab] = useState<"logs" | "history">("logs");
    const [picked, setPicked] = useState<string | null>(null);
    const [open, setOpen] = useState<string | null>(null);
    const [cancelling, setCancelling] = useState<string | null>(null);

    if (!jobs) return <Wrap>{error ? <p className="error">{error}</p> : <p>Reading the FEM calculations…</p>}</Wrap>;
    const active = jobs.filter((j) => FEM_JOB_ACTIVE.includes(j.state));
    const ended = jobs.filter((j) => !FEM_JOB_ACTIVE.includes(j.state));
    // the one chosen, or the one that calculates, or the next one, or the last that ended
    const shown = active.find((j) => j.id === picked) ?? active.find((j) => j.state === "running") ?? active[active.length - 1] ?? ended[0];

    const cancel = async (job: FemJob) => {
        setCancelling(job.id);
        try {
            update(await cancelFemJob(groupId, job.id, auth));
        } catch (err) {
            toast.error(`Not cancelled: ${femJobError(err)}`);
        } finally {
            setCancelling(null);
        }
    };
    const problems = (job: FemJob) => (
        <>
            {job.error && <p className="error">{job.error}</p>}
            {job.saveError && <p className="error">{job.saveError}</p>}
        </>
    );

    return (
        <Wrap>
            <Tabs role="tablist" aria-label="FEM calculations on the server">
                <button type="button" role="tab" aria-selected={tab === "logs"} onClick={() => setTab("logs")}>
                    Logs{active.length > 0 ? ` (${active.length})` : ""}
                </button>
                <button type="button" role="tab" aria-selected={tab === "history"} onClick={() => setTab("history")}>
                    History
                </button>
            </Tabs>
            {error && <p className="error">{error} (showing the last data read)</p>}
            {tab === "logs" ? (
                <Body role="tabpanel" aria-label="Logs">
                    {active.map((job) => (
                        <JobRow key={job.id} $on={job.id === shown?.id}>
                            <button type="button" className="what" aria-pressed={job.id === shown?.id} onClick={() => setPicked(job.id)}>
                                {femJobTitle(job)}
                                <small>
                                    {femJobSummary(job)}
                                    {job.userName ? ` · ${job.userName}` : ""}
                                </small>
                            </button>
                            {canCancel && (
                                <Action
                                    type="button"
                                    disabled={cancelling === job.id}
                                    aria-label={`Cancel the FEM job ${job.id}`}
                                    onClick={() => void cancel(job)}
                                >
                                    <Ban aria-hidden="true" />
                                    Cancel
                                </Action>
                            )}
                        </JobRow>
                    ))}
                    {!shown && <p>No FEM calculations on the server yet.</p>}
                    {shown && active.length === 0 && (
                        <>
                            <p>
                                Nothing is being calculated. The last one: {femJobTitle(shown)}, {new Date(shown.createdAt).toLocaleString()},{" "}
                                <State state={shown.state} />.
                            </p>
                            {problems(shown)}
                        </>
                    )}
                    {shown && <FemJobLog key={shown.id} job={shown} groupId={groupId} auth={auth} paused={paused} fill />}
                </Body>
            ) : (
                <Body role="tabpanel" aria-label="History">
                    {ended.length === 0 ? (
                        <p>No FEM calculation has ended yet.</p>
                    ) : (
                        <Table aria-label="FEM calculations that ended">
                            <thead>
                                <tr>
                                    <th>Sent</th>
                                    <th>State</th>
                                    <th>Calculation</th>
                                    <th>User</th>
                                    <th>CPU</th>
                                    <th>Time</th>
                                    <th>Memory</th>
                                </tr>
                            </thead>
                            <tbody>
                                {ended.map((job) => {
                                    const expanded = open === job.id;
                                    return (
                                        <Fragment key={job.id}>
                                            <tr className="row">
                                                <td>
                                                    <button
                                                        type="button"
                                                        className="open"
                                                        aria-expanded={expanded}
                                                        onClick={() => setOpen(expanded ? null : job.id)}
                                                        title="Show its log"
                                                    >
                                                        {expanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                                                        {new Date(job.createdAt).toLocaleString()}
                                                    </button>
                                                </td>
                                                <td className="nowrap">
                                                    <State state={job.state} />
                                                </td>
                                                <td>
                                                    {femJobTitle(job)}
                                                    {problems(job)}
                                                </td>
                                                <td>{job.userName || "—"}</td>
                                                <td className="nowrap">{duration(job.cpuSeconds)}</td>
                                                <td className="nowrap">{duration(job.wallSeconds)}</td>
                                                <td className="nowrap">{femJobMemory(job.peakMemoryMb)}</td>
                                            </tr>
                                            {expanded && (
                                                <tr>
                                                    <td className="detail" colSpan={7}>
                                                        <FemJobLog job={job} groupId={groupId} auth={auth} paused={paused} />
                                                    </td>
                                                </tr>
                                            )}
                                        </Fragment>
                                    );
                                })}
                            </tbody>
                        </Table>
                    )}
                </Body>
            )}
        </Wrap>
    );
};

export default FemRunnerPanel;
