// The cards of what the AI agent wants to launch (pipelines' nodes/aiAgentConfirm.go, docs/pestanas_pipeline.md §10): an action
// of the pipeline or a FEM calculation, with its values and two buttons. The platform writes them, not the model, and nothing
// is launched until the user presses: the answer goes on the user's own copy of the sim2llm topic.
import { FC, useEffect, useReducer, useState } from "react";
import styled from "styled-components";
import { CircleAlert, CircleCheck, Clock, LoaderCircle, Play } from "lucide-react";
import { focusRing, panelColors as c } from "../AssistantPanel/controls";
import { EFFECTS, elapsed } from "../Workspace/ActionButton";
import type { ActionClient } from "../Workspace/actionRequests";

export interface ChatConfirmation {
    id: string;
    kind: "action" | "fem_job";
    action?: string;
    title: string;
    description?: string;
    effects?: string[];
    estimatedTime?: string;
    values?: { name: string; value: string; unit?: string }[];
    slide?: string;
    expires: number;
}

export interface ConfirmationAnswer {
    ok: boolean;
    error?: string;
    // it was answered before, here or in another window
    used?: boolean;
    rejected?: boolean;
    skipped?: boolean;
    queued?: boolean;
    jobId?: string;
}

export interface ConfirmationService {
    answer: (card: ChatConfirmation, accept: boolean) => Promise<ConfirmationAnswer>;
    // how the actions go
    actions: ActionClient | null;
    slideTitle: (slide: string) => string;
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

// The cards of a message of the pipeline: those that are well formed
export const sanitizeConfirmations = (value: unknown): ChatConfirmation[] | undefined => {
    if (!Array.isArray(value)) return undefined;
    const cards = value
        .filter((v) => v && typeof v === "object" && text(v.id) && text(v.title) && typeof v.expires === "number")
        .slice(0, 5)
        .map(
            (v): ChatConfirmation => ({
                id: v.id,
                kind: v.kind === "action" ? "action" : "fem_job",
                action: text(v.action) || undefined,
                title: v.title,
                description: text(v.description),
                effects: Array.isArray(v.effects) ? v.effects.filter((e: unknown) => typeof e === "string") : [],
                estimatedTime: text(v.estimatedTime),
                values: Array.isArray(v.values)
                    ? v.values.filter((x: any) => x && text(x.name)).map((x: any) => ({ name: x.name, value: text(x.value), unit: text(x.unit) }))
                    : [],
                slide: text(v.slide),
                expires: v.expires,
            }),
        );
    return cards.length > 0 ? cards : undefined;
};

const Card = styled.section`
    display: grid;
    gap: 8px;
    margin-top: 10px;
    padding: 12px;
    border: 1px solid ${c.accentStrong};
    border-radius: 10px;
    background: #16181c;
    color: ${c.text};
    font: 400 13px/1.45 Roboto, "Helvetica Neue", Arial, sans-serif;

    h3 {
        margin: 0;
        font-size: 14px;
        font-weight: 600;
        overflow-wrap: anywhere;
    }
    p {
        margin: 0;
        color: ${c.textSecondary};
        overflow-wrap: anywhere;
    }
    dl {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 2px 14px;
        margin: 0;
    }
    dt {
        color: ${c.textMuted};
    }
    dd {
        margin: 0;
        overflow-wrap: anywhere;
    }
`;

const Buttons = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 8px;

    button {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        min-height: 32px;
        padding: 5px 13px;
        border: 1px solid #2c3137;
        border-radius: 8px;
        background: #1b1e22;
        color: #d5d9de;
        font: 500 13px Roboto, "Helvetica Neue", Arial, sans-serif;
        cursor: pointer;
        ${focusRing}
    }
    button:first-child {
        border-color: transparent;
        background: ${c.accentStrong};
        color: #ffffff;
    }
    button:disabled {
        opacity: 0.5;
        cursor: default;
    }
    svg {
        width: 14px;
        height: 14px;
    }
`;

const State = styled.p<{ $kind?: "ok" | "error" }>`
    && {
        display: flex;
        align-items: flex-start;
        gap: 6px;
        color: ${({ $kind }) => ($kind === "ok" ? c.okText : $kind === "error" ? "#ffb3bb" : c.textMuted)};
    }
    svg {
        flex: none;
        width: 14px;
        height: 14px;
        margin-top: 2px;
    }
`;

// what was answered, while the page is open: a card drawn again keeps it
type Answered = { state: "sending" } | { state: "answered"; answer: ConfirmationAnswer; at: number } | { state: "error"; error: string };
const answered = new Map<string, Answered>();

const Confirmation: FC<{ card: ChatConfirmation; service: ConfirmationService | null }> = ({ card, service }) => {
    const [, changed] = useReducer((n: number) => n + 1, 0);
    const [expired, setExpired] = useState(() => Date.now() >= card.expires);
    useEffect(() => {
        const left = card.expires - Date.now();
        if (left <= 0) return setExpired(true);
        const timer = setTimeout(() => setExpired(true), left);
        return () => clearTimeout(timer);
    }, [card.expires]);
    const now = answered.get(card.id);
    const launched = now?.state === "answered" && now.answer.ok && !now.answer.rejected;
    const actions = launched && card.action ? service?.actions : null;
    useEffect(() => (card.action ? actions?.watch(card.action, changed) : undefined), [actions, card.action]);
    const run = actions && card.action ? actions.get(card.action) : undefined;

    const answer = async (accept: boolean) => {
        if (!service || answered.get(card.id)?.state === "sending") return;
        answered.set(card.id, { state: "sending" });
        changed();
        try {
            const reply = await service.answer(card, accept);
            answered.set(card.id, { state: "answered", answer: reply, at: Date.now() });
        } catch (error) {
            // it is not known to have arrived: it can be pressed again, as it is launched only once
            answered.set(card.id, { state: "error", error: error instanceof Error ? error.message : String(error) });
        }
        changed();
    };

    const facts = [...(card.effects ?? []).map((e) => EFFECTS[e] ?? e), ...(card.estimatedTime ? [`It takes ${card.estimatedTime}`] : [])];
    const said = ((): { kind?: "ok" | "error"; text: string } | null => {
        if (now?.state === "answered") {
            const a = now.answer;
            if (a.used) return { text: "It was already answered." };
            if (!a.ok) return { kind: "error", text: `Not launched: ${a.error || "the pipeline refused it"}` };
            if (a.rejected) return { text: "Cancelled: nothing was launched." };
            if (a.skipped) return { text: "Not launched: it is already running." };
            if (a.queued) return { text: "It is running: yours starts when it ends." };
            if (a.jobId) return { kind: "ok", text: card.slide ? "Sent. Its results will appear in the slide." : "Sent to the calculation server." };
            if (run?.ended && run.ended.at >= now.at) return run.ended.ok ? { kind: "ok", text: "Done" } : { kind: "error", text: run.ended.error || "It failed" };
            if (run?.running) return { kind: "ok", text: `Running${run.started ? ` for ${elapsed(Date.now() - run.started)}` : ""}` };
            return { kind: "ok", text: "Launched" };
        }
        if (expired) return { text: "It expired: ask for it again." };
        return now?.state === "error" ? { kind: "error", text: now.error } : null;
    })();
    const open = now?.state !== "answered" && !expired;
    return (
        <Card aria-label={`Confirm: ${card.title}`}>
            <h3>{card.title}</h3>
            {card.description && <p>{card.description}</p>}
            {(!!card.values?.length || card.slide) && (
                <dl>
                    {card.values?.map((v) => (
                        <div key={v.name} style={{ display: "contents" }}>
                            <dt>{v.name}</dt>
                            <dd>{`${v.value}${v.unit ? ` ${v.unit}` : ""}`}</dd>
                        </div>
                    ))}
                    {card.slide && (
                        <div style={{ display: "contents" }}>
                            <dt>Slide</dt>
                            <dd>{service?.slideTitle(card.slide) || card.slide}</dd>
                        </div>
                    )}
                </dl>
            )}
            {facts.length > 0 && <p>{facts.join(". ")}.</p>}
            {open && (
                <Buttons>
                    <button type="button" disabled={!service || now?.state === "sending"} onClick={() => void answer(true)}>
                        {now?.state === "sending" ? <LoaderCircle aria-hidden="true" /> : <Play aria-hidden="true" />}
                        {card.kind === "action" ? "Launch" : "Calculate"}
                    </button>
                    <button type="button" disabled={!service || now?.state === "sending"} onClick={() => void answer(false)}>
                        Cancel
                    </button>
                </Buttons>
            )}
            {said && (
                <State role="status" $kind={said.kind}>
                    {said.kind === "ok" ? <CircleCheck aria-hidden="true" /> : said.kind === "error" ? <CircleAlert aria-hidden="true" /> : <Clock aria-hidden="true" />}
                    {said.text}
                </State>
            )}
        </Card>
    );
};

const ChatConfirmations: FC<{ cards?: ChatConfirmation[]; service: ConfirmationService | null }> = ({ cards, service }) => (
    <>{cards?.map((card) => <Confirmation key={card.id} card={card} service={service} />)}</>
);

export default ChatConfirmations;
