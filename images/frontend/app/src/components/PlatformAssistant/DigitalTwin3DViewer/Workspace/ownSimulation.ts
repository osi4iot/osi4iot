// The simulation that each person makes for itself (docs/pestanas_pipeline.md §6.1). Its messages go on the user's own copy
// of the sim2dtm topic, so pipelines knows who simulates, and the answers come to its inbox: nobody else sees them. They
// carry two headers, which the answers give back: the window (the same user can simulate in two) and the number of the
// message, so that an answer that arrives after that of a later message is not shown.
// With "Everyone" nothing of this is used: the messages go on the topic of the group, and the answers to everybody.
import { headers, type MsgHdrs, type NatsConnection } from "@nats-io/nats-core";
import { newUid } from "../../../../tools/newUid";
import { natsUserChatSubject } from "../../../../tools/natsInbox";
import { StringCodec } from "../../../../tools/natsCodec";
import { SLIDE_FIELD } from "./liveValues";

const WINDOW_HEADER = "Sim-Window";
const SEQ_HEADER = "Sim-Seq";
const sc = StringCodec();

export type OwnMessageListener = (natsSubject: string, text: string) => void;

export const createOwnSimulation = (window = newUid()) => {
    let running = false;
    // it launched an action of the pipeline: its answers are shown too, without a simulation
    let acting = false;
    let seq = 0;
    const sent = new Set<OwnMessageListener>();
    const ended = new Set<() => void>();
    const listen =
        <T>(set: Set<T>) =>
        (listener: T) => {
            set.add(listener);
            return () => void set.delete(listener);
        };
    return {
        window,
        isRunning: () => running,
        isListening: () => running || acting,
        act: () => {
            acting = true;
        },
        start: () => {
            running = true;
        },
        // the page goes back to what everybody sees
        stop: () => {
            if (!running && !acting) return;
            running = false;
            acting = false;
            ended.forEach((listener) => listener());
        },
        // nobody else receives it, so those who listen to sim2dtm in this page are told here
        send: (natsClient: Pick<NatsConnection, "publish">, userName: string, natsSubject: string, text: string) => {
            const h = headers();
            h.set("Content-Type", "application/json");
            h.set("Json-Structure", "object");
            h.set(WINDOW_HEADER, window);
            h.set(SEQ_HEADER, String(++seq));
            natsClient.publish(natsUserChatSubject(userName, natsSubject), sc.encode(text), { headers: h });
            sent.forEach((listener) => listener(natsSubject, text));
        },
        onSent: listen(sent),
        onEnd: listen(ended),
    };
};

export type OwnSimulation = ReturnType<typeof createOwnSimulation>;

// the one of this page
export const ownSimulation = createOwnSimulation();

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

// Which messages of the simulation a page shows. One for each subscription.
//   "show"    it is shown
//   "common"  not now: it is of the simulation that everybody sees, and this page shows its own
//   "drop"    it is of another window, of a simulation that ended, or older than what is shown
export const createSimulationFilter = (simulation: OwnSimulation = ownSimulation) => {
    // the last number shown, for each slide and fields: a long calculation ends after the later messages of a slider, and
    // its answer, with other fields, is not an old one
    const last = new Map<string, number>();
    return (topicRef: string, fromInbox: boolean, msgHeaders: MsgHdrs | undefined, payload: unknown): "show" | "common" | "drop" => {
        if (topicRef !== "dtm2sim" && topicRef !== "sim2dtm") return "show";
        if (!fromInbox) {
            const ofSimulation = topicRef === "sim2dtm" || (isRecord(payload) && payload.eventTriggerTopicType === "sim2dtm");
            return ofSimulation && simulation.isRunning() ? "common" : "show";
        }
        if (!simulation.isListening() || msgHeaders?.get(WINDOW_HEADER) !== simulation.window) return "drop";
        const seq = Number(msgHeaders.get(SEQ_HEADER));
        if (!isRecord(payload) || !(seq > 0)) return "show";
        const key = JSON.stringify([payload[SLIDE_FIELD] ?? "", Object.keys(payload).sort()]);
        if (seq < (last.get(key) ?? 0)) return "drop";
        if (last.size > 200) last.clear();
        last.set(key, seq);
        return "show";
    };
};
