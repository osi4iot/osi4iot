// A button that launches an action of the pipeline (an Action node), in a simulator or a Text panel: it says whether the
// action is running, since when and by whom, how it ended, and asks for a confirmation when the action wants it.
import { createContext, FC, useContext, useEffect, useId, useReducer, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "react-toastify";
import styled, { keyframes } from "styled-components";
import { CircleAlert, CircleCheck, LoaderCircle, Play } from "lucide-react";
import { focusRing, panelColors as c } from "../AssistantPanel/controls";
import type { ActionClient, ActionValues } from "./actionRequests";

export interface ActionContextValue {
    client: ActionClient | null;
    // the slide or frame its results go to ("$slide")
    slide?: string;
    // called before launching: the window of who launches it, when only it sees the results; undefined: everybody does
    prepare?: () => string | undefined;
    // "View as…": why the role looked through cannot launch the action ("": it can)
    refusal?: (action: string, minRole: string) => string;
}
export const ActionContext = createContext<ActionContextValue>({ client: null });

const spin = keyframes`
    to { transform: rotate(360deg); }
`;

const Wrap = styled.div`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
    font-family: Roboto, "Helvetica Neue", Arial, sans-serif;
`;

const Launch = styled.button<{ $running: boolean }>`
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 32px;
    padding: 5px 13px;
    border: 1px solid transparent;
    border-radius: 8px;
    background-color: ${c.accentStrong};
    color: #ffffff;
    font:
        500 13px Roboto,
        "Helvetica Neue",
        Arial,
        sans-serif;
    text-align: left;
    cursor: pointer;
    ${focusRing}

    &:hover:not(:disabled) {
        background-color: ${c.accentHover};
    }
    &:disabled {
        opacity: 0.5;
        cursor: default;
    }
    svg {
        flex: none;
        width: 14px;
        height: 14px;
        animation: ${({ $running }) => ($running ? spin : "none")} 1.2s linear infinite;
    }
    @media (prefers-reduced-motion: reduce) {
        svg {
            animation: none;
        }
    }
`;

const Said = styled.span<{ $kind?: "ok" | "error" }>`
    display: inline-flex;
    align-items: flex-start;
    gap: 5px;
    min-width: 0;
    font-size: 12px;
    line-height: 1.4;
    color: ${({ $kind }) => ($kind === "ok" ? c.okText : $kind === "error" ? "#ffb3bb" : c.textMuted)};
    overflow-wrap: anywhere;

    svg {
        flex: none;
        width: 14px;
        height: 14px;
        margin-top: 1px;
    }
`;

const Backdrop = styled.div`
    position: fixed;
    inset: 0;
    z-index: 2100;
    display: grid;
    place-items: center;
    padding: 16px;
    background: rgba(0, 0, 0, 0.55);
`;

const Dialog = styled.div`
    width: 420px;
    max-width: 100%;
    max-height: calc(100vh - 32px);
    overflow-y: auto;
    box-sizing: border-box;
    padding: 18px;
    background: #16181c;
    border: 1px solid #2c3137;
    border-radius: 14px;
    color: ${c.text};
    font: 400 14px/1.45 Roboto, "Helvetica Neue", Arial, sans-serif;

    h2 {
        margin: 0 0 8px;
        font-size: 16px;
        font-weight: 600;
    }
    p {
        margin: 0 0 10px;
        color: ${c.textSecondary};
    }
    dl {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 4px 14px;
        margin: 0 0 14px;
    }
    dt {
        color: ${c.textMuted};
    }
    dd {
        margin: 0;
        overflow-wrap: anywhere;
    }
    footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
    }
    footer button {
        height: 34px;
        padding: 0 14px;
        border-radius: 8px;
        border: 1px solid #2c3137;
        background: #1b1e22;
        color: #d5d9de;
        font: 500 13px Roboto, "Helvetica Neue", Arial, sans-serif;
        cursor: pointer;
        ${focusRing}
    }
    footer button:last-child {
        background: ${c.accentStrong};
        border-color: transparent;
        color: #ffffff;
    }
`;

export const elapsed = (ms: number): string => {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return `${s} s`;
    if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
    return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
};

export const EFFECTS: Record<string, string> = { costly: "It is costly", changes: "It changes data", sends: "It sends something outside" };

export interface ActionButtonProps {
    action: string;
    label: string;
    // the values that it sends: those that are parameters of the action are taken
    values?: ActionValues;
    id?: string;
}

const ActionButton: FC<ActionButtonProps> = ({ action, label, values = {}, id }) => {
    const { client, slide, prepare, refusal } = useContext(ActionContext);
    const [, changed] = useReducer((n: number) => n + 1, 0);
    const [busy, setBusy] = useState(false);
    const [asking, setAsking] = useState(false);
    const titleId = useId();
    useEffect(() => client?.watch(action, changed), [client, action]);
    const state = client?.get(action);
    const running = !!state?.running;
    // the seconds go on
    useEffect(() => {
        if (!running) return;
        const timer = setInterval(changed, 1000);
        return () => clearInterval(timer);
    }, [running]);

    const launch = async (confirmed: boolean) => {
        if (!client || busy) return;
        if (!confirmed && state?.info?.confirm === "always") return setAsking(true);
        setAsking(false);
        setBusy(true);
        try {
            const result = await client.launch(action, { values, slide, confirmed, window: prepare?.() });
            if (result === "confirm") setAsking(true);
            else if (result === "skipped") toast.info(`${label}: it is already running.`);
            else if (result === "queued") toast.info(`${label}: it is running; yours starts when it ends.`);
        } catch (error) {
            toast.error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            setBusy(false);
        }
    };

    const refused =
        refusal?.(action, state?.info?.minRole ?? "Editor") ||
        (state?.allowed === false
            ? state.refusal || `Only the members of the group with the role ${state.info?.minRole ?? "Editor"}, or a higher one, can launch it`
            : "");
    const info = state?.info;
    const title = refused || state?.unknown || [info?.description, info?.estimatedTime && `It takes ${info.estimatedTime}`].filter(Boolean).join(". ") || label;
    const sent = info ? info.parameters.map((p) => ({ p, value: values[p.name] ?? p.default })).filter(({ value }) => value !== undefined) : [];
    return (
        <Wrap>
            <Launch type="button" id={id} $running={running || busy} disabled={!client || !!refused || busy} title={title} onClick={() => void launch(false)}>
                {running || busy ? <LoaderCircle aria-hidden="true" /> : <Play aria-hidden="true" />}
                {label}
            </Launch>
            {running ? (
                <Said role="status">
                    {`Running${state?.started ? ` for ${elapsed(Date.now() - state.started)}` : ""}${state?.by ? `, by ${state.by}` : ""}${state?.queued ? " · one waits" : ""}`}
                </Said>
            ) : state?.ended ? (
                <Said role="status" $kind={state.ended.ok ? "ok" : "error"}>
                    {state.ended.ok ? <CircleCheck aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
                    {state.ended.ok ? "Done" : state.ended.error || "It failed"}
                </Said>
            ) : refused ? (
                <Said>{info?.minRole === "Viewer" ? "Not for your role" : `For ${info?.minRole ?? "Editor"}s`}</Said>
            ) : state?.unknown ? (
                <Said>{`Not available: ${state.unknown}`}</Said>
            ) : null}
            {asking &&
                createPortal(
                    <Backdrop>
                        <Dialog
                            role="alertdialog"
                            aria-modal="true"
                            aria-labelledby={titleId}
                            onKeyDown={(e) => {
                                if (e.key === "Escape") setAsking(false);
                            }}
                        >
                            <h2 id={titleId}>{label}</h2>
                            {info?.description && <p>{info.description}</p>}
                            {(info?.effects?.length || info?.estimatedTime) && (
                                <p>{[...(info.effects ?? []).map((e) => EFFECTS[e] ?? e), ...(info.estimatedTime ? [`It takes ${info.estimatedTime}`] : [])].join(". ")}.</p>
                            )}
                            {sent.length > 0 && (
                                <dl>
                                    {sent.map(({ p, value }) => (
                                        <div key={p.name} style={{ display: "contents" }}>
                                            <dt>{p.name}</dt>
                                            <dd>{`${String(value)}${p.unit ? ` ${p.unit}` : ""}`}</dd>
                                        </div>
                                    ))}
                                </dl>
                            )}
                            <footer>
                                <button type="button" autoFocus onClick={() => setAsking(false)}>
                                    Cancel
                                </button>
                                <button type="button" onClick={() => void launch(true)}>
                                    Launch
                                </button>
                            </footer>
                        </Dialog>
                    </Backdrop>,
                    document.body,
                )}
        </Wrap>
    );
};

export default ActionButton;
