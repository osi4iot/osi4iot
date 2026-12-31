// Group admin → Tasks: the calculations that fem_runner does for the digital twins of the groups the user administers or
// edits (docs/fem_runner.md, 9.6): those that wait or calculate and the last that ended, with their progress, CPU, memory
// and times, their log, and a button to cancel them. They are here whatever panels each digital twin has; the FEM runner
// logs panel (FemRunnerPanel.tsx) shows those of one of them. admin_api is asked every few seconds while one goes on.
import { FC, Fragment, useCallback, useEffect, useMemo, useState } from "react";
import styled from "styled-components";
import { Ban, ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "react-toastify";
import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { focusRing, panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { Action, FEM_PANEL_ACTIVE_MS, FEM_PANEL_IDLE_MS, FemJobLog, State, Table } from "../DigitalTwin3DViewer/Workspace/FemRunnerPanel";
import {
    FEM_JOB_ACTIVE,
    FemTask,
    cancelFemJob,
    duration,
    femJobError,
    femJobKindText,
    femJobMemory,
    listFemTasks,
} from "../DigitalTwin3DViewer/Workspace/femJobsApi";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";

const Page = styled.div`
    width: 100%;
    box-sizing: border-box;
    padding: 20px 24px 40px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    color: ${c.text};
    font:
        400 13px Roboto,
        "Helvetica Neue",
        Arial,
        sans-serif;

    h1 {
        margin: 0;
        font-size: 18px;
        font-weight: 600;
    }
    p {
        margin: 0;
        color: ${c.textMuted};
    }
    .error {
        color: ${c.danger};
        overflow-wrap: anywhere;
    }
    .scroll {
        overflow-x: auto;
    }
    small {
        display: block;
        font-size: 12px;
        color: ${c.textMuted};
    }
    button {
        font: inherit;
        cursor: pointer;
        ${focusRing}
    }
    svg {
        width: 14px;
        height: 14px;
        flex: none;
    }
    th {
        position: static;
        background: none;
    }
`;

const Filters = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 12px;

    label {
        display: flex;
        align-items: center;
        gap: 6px;
        color: ${c.textSecondary};
    }
    select {
        height: 32px;
        max-width: 260px;
        padding: 0 8px;
        border-radius: 8px;
        border: 1px solid ${c.border};
        background: ${c.field};
        color: ${c.text};
        font: inherit;
        ${focusRing}
    }
`;

const Bar = styled.div`
    width: 110px;
    height: 6px;
    margin-top: 5px;
    border-radius: 3px;
    background: ${c.track};
    overflow: hidden;

    div {
        height: 100%;
        background: ${c.accent};
    }
`;

const Details = styled.dl`
    display: flex;
    flex-wrap: wrap;
    gap: 4px 20px;
    margin: 0 0 8px;

    div {
        display: flex;
        gap: 6px;
    }
    dt {
        color: ${c.textMuted};
    }
    dd {
        margin: 0;
    }
`;

const isActive = (task: Pick<FemTask, "state">) => FEM_JOB_ACTIVE.includes(task.state);
const seconds = (from: string | null, to: string | number | null): number =>
    from === null || to === null ? 0 : Math.max(0, (new Date(to).getTime() - new Date(from).getTime()) / 1000);

// the share done, in %; null when it is not known (a model that is solved at once tells none)
export const taskPercent = (task: FemTask): number | null => {
    if (task.state === "done") return 100;
    if (typeof task.percent === "number") return task.percent;
    return task.pointsTotal > 0 ? Math.floor((100 * task.pointsDone) / task.pointsTotal) : null;
};

// from its start to its end, or to now
export const taskSeconds = (task: FemTask, now: number): number => seconds(task.startedAt, isActive(task) ? now : task.finishedAt);

// about how long it still takes; null when it cannot be told yet, or an earlier attempt counts in its time
export const taskSecondsLeft = (task: FemTask, now: number): number | null => {
    const percent = taskPercent(task);
    if (task.state !== "running" || task.attempt > 1 || percent === null || percent < 3 || percent >= 100) return null;
    return (taskSeconds(task, now) * (100 - percent)) / percent;
};

const time = (date: string | null) => (date ? new Date(date).toLocaleString() : "—");

const SOURCES: Record<string, string> = { pipeline: "its pipeline", agent: "the chat", frontend: "the viewer" };

const TaskDetails: FC<{ task: FemTask; now: number }> = ({ task, now }) => (
    <>
        <Details>
            {[
                ["Type", femJobKindText(task.kind)],
                ["Slide", task.slide ? `${task.slide}${task.fem ? ` / ${task.fem}` : ""}` : ""],
                ["Sent", time(task.createdAt)],
                ["Waited", duration(seconds(task.createdAt, task.startedAt ?? (isActive(task) ? now : task.finishedAt)))],
                ["Sent by", [SOURCES[task.source] ?? task.source, task.userName].filter(Boolean).join(", ")],
                ["Attempt", task.attempt > 1 ? String(task.attempt) : ""],
                ["Id", task.id],
            ]
                .filter(([, value]) => value)
                .map(([name, value]) => (
                    <div key={name}>
                        <dt>{name}</dt>
                        <dd>{value}</dd>
                    </div>
                ))}
        </Details>
        {(task.warnings ?? []).map((w, k) => (
            <p key={k}>⚠️ {w}</p>
        ))}
    </>
);

const TasksContainer: FC<{ groupsManaged: IGroupManaged[] }> = ({ groupsManaged }) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const auth = useMemo(() => ({ accessToken, refreshToken, authDispatch }), [accessToken, refreshToken, authDispatch]);
    const [tasks, setTasks] = useState<FemTask[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const [group, setGroup] = useState("");
    const [asset, setAsset] = useState("");
    const [show, setShow] = useState<"all" | "active" | "ended">("all");
    const [open, setOpen] = useState<string | null>(null);
    const [asked, setAsked] = useState<string | null>(null); // the one whose cancellation is being confirmed
    const [cancelling, setCancelling] = useState<string | null>(null);
    const groupIds = groupsManaged.map((g) => g.id).join(",");
    const active = (tasks ?? []).some(isActive);

    const read = useCallback(async () => {
        const ids = (group || groupIds).split(",").filter(Boolean) as Id[];
        const lists = await Promise.allSettled(ids.map((id) => listFemTasks(id, auth)));
        const failed = lists.find((l) => l.status === "rejected");
        return {
            // null: none could be read, those shown stay
            list: ids.length > 0 && lists.every((l) => l.status === "rejected") ? null : lists.flatMap((l) => (l.status === "fulfilled" ? l.value : [])),
            error: failed ? femJobError((failed as PromiseRejectedResult).reason) : null,
        };
    }, [group, groupIds, auth]);

    useEffect(() => {
        let stopped = false;
        let busy = false;
        const next = async () => {
            if (busy || document.hidden) return;
            busy = true;
            const result = await read();
            busy = false;
            if (stopped) return;
            if (result.list) setTasks(result.list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
            setError(result.error);
            setNow(Date.now());
        };
        void next();
        const timer = setInterval(() => void next(), active ? FEM_PANEL_ACTIVE_MS : FEM_PANEL_IDLE_MS);
        return () => {
            stopped = true;
            clearInterval(timer);
        };
    }, [read, active]);

    const cancel = async (task: FemTask) => {
        setAsked(null);
        setCancelling(task.id);
        try {
            const job = await cancelFemJob(task.groupId, task.id, auth);
            // (without the names, which the list has)
            setTasks((list) => (list ?? []).map((t) => (t.id === job.id ? { ...t, ...job } : t)));
        } catch (err) {
            toast.error(`Not cancelled: ${femJobError(err)}`);
        } finally {
            setCancelling(null);
        }
    };

    const assets = [...new Set((tasks ?? []).map((t) => t.assetName).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const listed = (tasks ?? []).filter((t) => (!asset || t.assetName === asset) && (show === "all" || isActive(t) === (show === "active")));
    // those that wait or calculate go first
    const rows = [...listed.filter(isActive), ...listed.filter((t) => !isActive(t))];
    const groupName = (id: Id) => groupsManaged.find((g) => g.id === id)?.name ?? "";
    const running = (tasks ?? []).filter((t) => t.state === "running").length;
    const waiting = (tasks ?? []).filter((t) => t.state === "queued").length;

    return (
        <Page>
            <h1>Tasks</h1>
            <p>
                The calculations of the digital twins on the server (FEM, floods and wind).
                {tasks && ` ${running} running, ${waiting} waiting.`}
            </p>
            <Filters>
                {groupsManaged.length > 1 && (
                    <label>
                        Group
                        <select
                            value={group}
                            onChange={(e) => {
                                setGroup(e.target.value);
                                setAsset("");
                            }}
                        >
                            <option value="">All groups</option>
                            {groupsManaged.map((g) => (
                                <option key={g.id} value={g.id}>
                                    {g.name}
                                </option>
                            ))}
                        </select>
                    </label>
                )}
                <label>
                    Asset
                    <select value={asset} onChange={(e) => setAsset(e.target.value)}>
                        <option value="">All assets</option>
                        {assets.map((name) => (
                            <option key={name} value={name}>
                                {name}
                            </option>
                        ))}
                    </select>
                </label>
                <label>
                    Show
                    <select value={show} onChange={(e) => setShow(e.target.value as typeof show)}>
                        <option value="all">All</option>
                        <option value="active">Waiting or running</option>
                        <option value="ended">Ended</option>
                    </select>
                </label>
            </Filters>
            {error && <p className="error">{error}</p>}
            {!tasks ? (
                !error && <p>Reading the tasks…</p>
            ) : rows.length === 0 ? (
                <p>{tasks.length === 0 ? "No calculations on the server yet." : "No calculation is like that."}</p>
            ) : (
                <div className="scroll">
                    <Table aria-label="Tasks">
                        <thead>
                            <tr>
                                <th>Asset</th>
                                <th>Calculation</th>
                                <th>State</th>
                                <th>Progress</th>
                                <th>CPU</th>
                                <th>Memory</th>
                                <th>Started</th>
                                <th>Ended</th>
                                <th>Total time</th>
                                <th aria-label="Actions" />
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((task) => {
                                const expanded = open === task.id;
                                const percent = taskPercent(task);
                                const left = taskSecondsLeft(task, now);
                                const elapsed = taskSeconds(task, now);
                                const name = task.nodeName || femJobKindText(task.kind);
                                return (
                                    <Fragment key={task.id}>
                                        <tr className="row">
                                            <td>
                                                <button
                                                    type="button"
                                                    className="open"
                                                    aria-expanded={expanded}
                                                    title="Show its log"
                                                    onClick={() => setOpen(expanded ? null : task.id)}
                                                >
                                                    {expanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                                                    {task.assetName || task.digitalTwinName || "—"}
                                                </button>
                                                {groupsManaged.length > 1 && !group && <small>{groupName(task.groupId)}</small>}
                                            </td>
                                            <td>
                                                {name}
                                                {task.nodeName && <small>{femJobKindText(task.kind)}</small>}
                                                {task.error && <p className="error">{task.error}</p>}
                                                {task.saveError && <p className="error">{task.saveError}</p>}
                                            </td>
                                            <td className="nowrap">
                                                <State state={task.state} />
                                            </td>
                                            <td className="nowrap">
                                                {percent === null ? "—" : `${percent} %`}
                                                {task.pointsTotal > 0 && ` (${task.pointsDone} of ${task.pointsTotal})`}
                                                {percent !== null && isActive(task) && (
                                                    <Bar
                                                        role="progressbar"
                                                        aria-label={`Progress of ${name}`}
                                                        aria-valuemin={0}
                                                        aria-valuemax={100}
                                                        aria-valuenow={percent}
                                                    >
                                                        <div style={{ width: `${percent}%` }} />
                                                    </Bar>
                                                )}
                                                {left !== null && <small>about {duration(left)} left</small>}
                                            </td>
                                            <td className="nowrap">
                                                {task.cpuSeconds > 0 ? duration(task.cpuSeconds) : "—"}
                                                {task.cpuSeconds > 0 && elapsed >= 10 && <small>{(task.cpuSeconds / elapsed).toFixed(1)} cores on average</small>}
                                            </td>
                                            <td className="nowrap">
                                                {task.state === "running" && task.memoryMb ? femJobMemory(task.memoryMb) : femJobMemory(task.peakMemoryMb)}
                                                {!!task.peakMemoryMb && <small>{task.state === "running" ? `at most ${femJobMemory(task.peakMemoryMb)}` : "at most"}</small>}
                                            </td>
                                            <td className="nowrap">{time(task.startedAt)}</td>
                                            <td className="nowrap">{time(task.finishedAt)}</td>
                                            <td className="nowrap">{task.startedAt ? duration(elapsed) : "—"}</td>
                                            <td className="nowrap">
                                                {isActive(task) &&
                                                    (asked === task.id ? (
                                                        <span role="group" aria-label={`Cancel ${name}?`}>
                                                            Cancel it?{" "}
                                                            <Action type="button" onClick={() => void cancel(task)}>
                                                                Yes
                                                            </Action>{" "}
                                                            <Action type="button" onClick={() => setAsked(null)}>
                                                                No
                                                            </Action>
                                                        </span>
                                                    ) : (
                                                        <Action
                                                            type="button"
                                                            disabled={cancelling === task.id}
                                                            aria-label={`Cancel ${name}`}
                                                            onClick={() => setAsked(task.id)}
                                                        >
                                                            <Ban aria-hidden="true" />
                                                            Cancel
                                                        </Action>
                                                    ))}
                                            </td>
                                        </tr>
                                        {expanded && (
                                            <tr>
                                                <td className="detail" colSpan={10}>
                                                    <TaskDetails task={task} now={now} />
                                                    <FemJobLog job={task} groupId={task.groupId} auth={auth} />
                                                </td>
                                            </tr>
                                        )}
                                    </Fragment>
                                );
                            })}
                        </tbody>
                    </Table>
                </div>
            )}
            <p>The last 100 of each group. A log is kept 30 days.</p>
        </Page>
    );
};

export default TasksContainer;
