// The viewer's side of the Action nodes (pipelines' nodes/actionNode.go, docs/pestanas_pipeline.md §6): a button launches
// an action by its name, as a NATS request on the user's own copy of the digital twin's "action" topic, so pipelines knows
// who launches it. How the actions go is told on the topic itself, to everybody: a button shows that somebody else
// launched it.
import { headers, type NatsConnection } from "@nats-io/nats-core";
import { natsUserChatSubject } from "../../../../tools/natsInbox";
import { StringCodec } from "../../../../tools/natsCodec";
import { mqttTopicToNatsSubject } from "../NatsHook/tools";

const sc = StringCodec();

export const ACTION_TOPIC_REF = "action";
const ANSWER_TIMEOUT_MS = 15000;

export type ActionValues = Record<string, string | number | boolean>;

export interface ActionParameterInfo {
    name: string;
    type: string;
    description?: string;
    unit?: string;
    min?: number;
    max?: number;
    default?: string | number | boolean;
    enum?: string[];
    required?: boolean;
}

export interface ActionInfo {
    name: string;
    description: string;
    parameters: ActionParameterInfo[];
    effects: string[] | null;
    estimatedTime: string;
    minRole: string;
    confirm: "never" | "agent" | "always";
}

export interface ActionState {
    // undefined: not known yet
    info?: ActionInfo;
    allowed?: boolean;
    // why it is not allowed
    refusal?: string;
    // why nothing is known of it: the pipeline is stopped, or has no such action
    unknown?: string;
    running: boolean;
    started?: number;
    by?: string;
    queued?: boolean;
    // how its last execution ended, while this page was open
    ended?: { ok: boolean; error?: string; at: number };
}

interface Answer {
    ok: boolean;
    error?: string;
    confirm?: boolean;
    skipped?: boolean;
    queued?: boolean;
    runId?: string;
    action?: ActionInfo;
    allowed?: boolean;
    refusal?: string;
    state?: { running: boolean; started?: number; by?: string; queued?: boolean };
}

export type LaunchResult = "launched" | "queued" | "skipped" | "confirm";

export interface ActionClient {
    get: (name: string) => ActionState;
    // somebody shows this action: it is asked about, and told when it changes
    watch: (name: string, listener: () => void) => () => void;
    launch: (name: string, request: { values?: ActionValues; slide?: string; confirmed?: boolean; window?: string }) => Promise<LaunchResult>;
    close: () => void;
}

export const failureText = (error: unknown): string => {
    const text = error instanceof Error ? error.message : String(error);
    if (/no responders|503/i.test(text)) return "the pipeline is not running";
    if (/timeout/i.test(text)) return "the pipeline does not answer: it is stopped, or it has not this action";
    return text;
};

const IDLE: ActionState = { running: false };

export const createActionClient = (natsClient: NatsConnection, userName: string, topic: string): ActionClient => {
    const subject = mqttTopicToNatsSubject(topic);
    const states = new Map<string, ActionState>();
    const listeners = new Map<string, Set<() => void>>();
    const set = (name: string, change: Partial<ActionState>) => {
        states.set(name, { ...(states.get(name) ?? IDLE), ...change });
        listeners.get(name)?.forEach((listener) => listener());
    };
    const ask = async (body: Record<string, unknown>, window?: string): Promise<Answer> => {
        const h = headers();
        h.set("Content-Type", "application/json");
        if (window) h.set("Sim-Window", window);
        const reply = await natsClient.request(natsUserChatSubject(userName, subject), sc.encode(JSON.stringify(body)), { timeout: ANSWER_TIMEOUT_MS, headers: h });
        return JSON.parse(sc.decode(reply.data)) as Answer;
    };
    const running = (state: Answer["state"]): Partial<ActionState> => ({ running: !!state?.running, started: state?.started, by: state?.by, queued: !!state?.queued });
    const refresh = async (name: string) => {
        try {
            const answer = await ask({ do: "status", name });
            if (answer.ok) set(name, { info: answer.action, allowed: answer.allowed, refusal: answer.refusal, unknown: undefined, ...running(answer.state) });
            else set(name, { unknown: answer.error });
        } catch (error) {
            set(name, { unknown: failureText(error) });
        }
    };
    const sub = natsClient.subscribe(subject);
    (async () => {
        for await (const msg of sub) {
            try {
                const event = JSON.parse(sc.decode(msg.data));
                const name = String(event.action ?? "");
                if (!listeners.has(name)) continue;
                if (event.event === "started") set(name, { running: true, started: event.started, by: event.by, queued: false, ended: undefined });
                else if (event.event === "queued") set(name, { queued: true });
                else if (event.event === "done" || event.event === "failed") {
                    set(name, { running: false, queued: false, ended: { ok: event.event === "done", error: event.error, at: Date.now() } });
                }
                // the pipeline answers again
                if (states.get(name)?.unknown) void refresh(name);
            } catch {
                // not an event
            }
        }
    })().catch(() => undefined);
    return {
        get: (name) => states.get(name) ?? IDLE,
        watch: (name, listener) => {
            const first = !listeners.has(name);
            if (first) listeners.set(name, new Set());
            listeners.get(name)!.add(listener);
            if (first) void refresh(name);
            return () => void listeners.get(name)?.delete(listener);
        },
        launch: async (name, { values = {}, slide, confirmed = false, window }) => {
            let answer: Answer;
            try {
                answer = await ask({ name, values, slide, confirmed }, window);
            } catch (error) {
                throw new Error(failureText(error));
            }
            if (answer.confirm) return "confirm";
            if (!answer.ok) throw new Error(answer.error || "the action could not be launched");
            if (answer.state) set(name, { unknown: undefined, ...running(answer.state) });
            return answer.queued ? "queued" : answer.skipped ? "skipped" : "launched";
        },
        close: () => sub.unsubscribe(),
    };
};
