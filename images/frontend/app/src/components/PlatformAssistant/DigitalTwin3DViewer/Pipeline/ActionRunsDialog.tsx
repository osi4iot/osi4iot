// What was launched in the pipeline of a digital twin: its Action nodes, who launched each one, with which values, how
// long it took and how it ended. From admin_api (GET /pipeline_action_run), which keeps it 90 days.
import { FC, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import styled from "styled-components";
import { RefreshCw, X } from "lucide-react";
import { axiosAuth } from "../../../../tools/tools";
import { getAxiosInstance } from "../../../../tools/axiosIntance";
import { scrollbarStyle } from "../../../Tools/FormTools";
import { DOMAIN_NAME, PROTOCOL } from "../Utils/constants";
import type { ApiAuth } from "../Workspace/viewerLayoutApi";
import { elapsed } from "../Workspace/ActionButton";

export interface ActionRun {
    time: string;
    runId: string;
    action: string;
    event: string;
    launchedBy: string;
    via: string;
    approvedBy?: string;
    parameters?: Record<string, unknown>;
    // what was asked in the chat, when its agent launched it
    question?: string;
    error?: string;
    startedAt: string;
    seconds?: number;
}

export const loadActionRuns = async (groupId: Id, digitalTwinId: Id, auth: ApiAuth): Promise<ActionRun[]> => {
    const url = `${PROTOCOL}://${DOMAIN_NAME}/admin_api/pipeline_action_run/${groupId}/${digitalTwinId}?limit=100`;
    const response = await getAxiosInstance(auth.refreshToken, auth.authDispatch).get(url, axiosAuth(auth.accessToken) as any);
    return response.data?.runs ?? [];
};

const STATES: Record<string, { text: string; color: string }> = {
    started: { text: "Running", color: "#6cb2d6" },
    done: { text: "Done", color: "#4caf7d" },
    failed: { text: "Failed", color: "#e5534b" },
    refused: { text: "Refused", color: "#e5534b" },
    skipped: { text: "Skipped", color: "#8d949e" },
    queued: { text: "Waiting", color: "#f2b84b" },
};

const Backdrop = styled.div`
    position: fixed;
    inset: 0;
    z-index: 2000;
    display: grid;
    place-items: center;
    padding: 16px;
    background: rgba(0, 0, 0, 0.55);
`;

const Dialog = styled.div`
    width: 720px;
    max-width: 100%;
    max-height: min(700px, calc(100vh - 32px));
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 18px;
    box-sizing: border-box;
    background: #16181c;
    border: 1px solid #2c3137;
    border-radius: 14px;
    color: #e6e8eb;
    font: 400 13px/1.45 Roboto, "Helvetica Neue", Arial, sans-serif;

    header {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    h2 {
        margin: 0 auto 0 0;
        font-size: 17px;
        font-weight: 600;
    }
    header button {
        display: grid;
        place-items: center;
        width: 32px;
        height: 32px;
        border: 1px solid #2c3137;
        border-radius: 8px;
        background: transparent;
        color: #c7cbd1;
        cursor: pointer;
    }
    svg {
        width: 15px;
        height: 15px;
    }
    ul {
        margin: 0;
        padding: 0;
        list-style: none;
        overflow-y: auto;
        ${scrollbarStyle}
    }
    li {
        padding: 9px 4px;
        border-top: 1px solid #23272d;
        overflow-wrap: anywhere;
    }
    .first {
        display: flex;
        flex-wrap: wrap;
        gap: 2px 12px;
        align-items: baseline;
    }
    .first strong {
        font-weight: 600;
    }
    .first time {
        margin-left: auto;
    }
    .muted,
    time {
        color: #9aa1aa;
        font-size: 12px;
    }
    .error {
        color: #ffb3bb;
    }
    p {
        margin: 0;
        color: #9aa1aa;
    }
`;

const valuesText = (values: Record<string, unknown> | undefined): string =>
    Object.entries(values ?? {})
        .map(([name, value]) => `${name} = ${typeof value === "string" ? value : JSON.stringify(value)}`)
        .join(", ");

interface Props {
    load: () => Promise<ActionRun[]>;
    onClose: () => void;
}

const ActionRunsDialog: FC<Props> = ({ load, onClose }) => {
    const [runs, setRuns] = useState<ActionRun[] | null>(null);
    const [error, setError] = useState("");
    const [asked, setAsked] = useState(0);
    const titleId = useId();
    useEffect(() => {
        let gone = false;
        load()
            .then((found) => {
                if (gone) return;
                setRuns(found);
                setError("");
            })
            .catch((e) => !gone && setError(e?.response?.data?.message || e?.message || "The actions could not be read"));
        return () => {
            gone = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [asked]);
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [onClose]);
    return createPortal(
        <Backdrop>
            <Dialog role="dialog" aria-modal="true" aria-labelledby={titleId}>
                <header>
                    <h2 id={titleId}>Actions launched</h2>
                    <button type="button" aria-label="Refresh" title="Refresh" onClick={() => setAsked((n) => n + 1)}>
                        <RefreshCw aria-hidden="true" />
                    </button>
                    <button type="button" aria-label="Close" autoFocus onClick={onClose}>
                        <X aria-hidden="true" />
                    </button>
                </header>
                {error ? (
                    <p role="alert" className="error">
                        {error}
                    </p>
                ) : !runs ? (
                    <p>Loading…</p>
                ) : runs.length === 0 ? (
                    <p>No action was launched in the last 90 days.</p>
                ) : (
                    <ul>
                        {runs.map((run, i) => {
                            const state = STATES[run.event] ?? { text: run.event, color: "#8d949e" };
                            const values = valuesText(run.parameters);
                            return (
                                <li key={`${run.runId}-${i}`}>
                                    <div className="first">
                                        <strong>{run.action}</strong>
                                        <span style={{ color: state.color }}>{state.text}</span>
                                        <span className="muted">
                                            {run.launchedBy ? `by ${run.launchedBy}, ` : ""}
                                            {run.via}
                                            {run.seconds ? ` · ${elapsed(run.seconds * 1000)}` : ""}
                                        </span>
                                        <time dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleString()}</time>
                                    </div>
                                    {values && <div className="muted">{values}</div>}
                                    {run.question && <div className="muted">{`Asked in the chat: “${run.question}”`}</div>}
                                    {run.error && <div className="error">{run.error}</div>}
                                </li>
                            );
                        })}
                    </ul>
                )}
            </Dialog>
        </Backdrop>,
        document.body,
    );
};

export default ActionRunsDialog;
