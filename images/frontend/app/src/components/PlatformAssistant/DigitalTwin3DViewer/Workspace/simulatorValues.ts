// The values of the simulator in use. Each scope of the Viewer (a slide, a frame of its canvas) can have its own
// simulator, with its own format: when another one is in use, its values come back (or start from the first ones).
// The format reaches the scene a render later than the scope (DigitalTwin3DViewer gives it with the twin's data), and
// meanwhile nothing is sent: the values of a simulator never go with the scope ("$slide") of another.
// A slider being dragged changes its value at each step: at most one message each SEND_INTERVAL_MS is sent, and the last
// value always goes, at the end of the interval. The pipeline handles the messages of a node one after another, and
// drops the new ones when ten are waiting: without it, the steps of a drag would queue calculations that nobody looks
// at, and the value where the slider was left could be the one dropped.
import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from "react";

export const SEND_INTERVAL_MS = 200;
import { SLIDE_FIELD } from "./liveValues";

// (a parameter of a list has texts: its options, and its value is one of them)
export type SimulatorFormat = Record<string, { defaultValue?: number | string; type?: string; options?: string[] }>;
export type SimulatorValues = Record<string, number | string>;

export const formatKey = (format: SimulatorFormat | null | undefined): string => JSON.stringify(format ?? {});

// The initial values of the parameters (their defaults, or the last measurements), and the format they are of
export interface InitialValues {
    values: SimulatorValues;
    formatKey: string | null;
}

// the values a simulator has when it is shown: those it was left with, else the initial ones of its format, else the
// defaults. Only the parameters of its format
export const firstValues = (format: SimulatorFormat, kept: SimulatorValues | undefined, initial: InitialValues): SimulatorValues => {
    const own = initial.formatKey === formatKey(format) ? initial.values : {};
    const out: SimulatorValues = {};
    for (const [name, parameter] of Object.entries(format)) {
        // a button is 0 but in the message of its press
        if (parameter.type === "button") {
            out[name] = 0;
            continue;
        }
        const value = kept?.[name] ?? own[name] ?? parameter.defaultValue;
        // a list keeps only one of its texts (another format with the same name could have left a number)
        out[name] = (parameter.type === "list" && parameter.options && !parameter.options.includes(String(value)) ? parameter.defaultValue : value) ?? 0;
    }
    return out;
};

// the message of a simulator: the parameters of its format, and its scope; null when some value is missing
export const simulatorMessage = (format: SimulatorFormat, values: SimulatorValues | undefined, scope: string | null): string | null => {
    const names = Object.keys(format);
    if (names.length === 0 || !values || names.some((name) => values[name] === undefined)) return null;
    const own: Record<string, number | string> = {};
    for (const name of names) own[name] = values[name];
    if (scope) own[SLIDE_FIELD] = scope;
    return JSON.stringify(own);
};

interface SimulatorValuesParams {
    scope: string;
    // the format of the simulator of the scope, and the one the scene has (that of the scope left, for a render)
    format: SimulatorFormat;
    sceneFormat: SimulatorFormat;
    values: SimulatorValues | undefined;
    setValues: (values: SimulatorValues) => void;
    initial: SimulatorValues;
    initialFormatKey: MutableRefObject<string | null>;
    // sends a message; null: nothing is sent (no simulation started, no connection)
    send: ((message: string) => void) | null;
    lastSent: string;
    setLastSent: (message: string) => void;
    // stops the simulation: another scope is shown while it runs (its simulator is another one; it is started again)
    stop?: () => void;
}

export const useSimulatorValues = (params: SimulatorValuesParams) => {
    const { scope, format, sceneFormat, values, setValues, initial, initialFormatKey, lastSent, setLastSent } = params;
    // the values of each scope left, and the last message it sent: coming back to it, it sends nothing new
    const memory = useRef(new Map<string, { values: SimulatorValues; sent: string }>());
    // the scope the values are of
    const scopeRef = useRef<string | null>(null);
    const initialOf = (): InitialValues => ({ values: initial, formatKey: initialFormatKey.current });
    const key = formatKey(format);
    const sceneKey = formatKey(sceneFormat);

    // when the last message was sent (0: none yet in this scope, so the next one goes at once), and the one waiting for
    // the end of the interval
    const sentAt = useRef(0);
    const waiting = useRef<{ message: string; send: (message: string) => void; timer: ReturnType<typeof setTimeout> } | null>(null);
    const sendNow = (send: (message: string) => void, message: string) => {
        send(message);
        setLastSent(message);
        sentAt.current = Date.now();
    };
    const cancelWaiting = () => {
        if (waiting.current) clearTimeout(waiting.current.timer);
        waiting.current = null;
    };
    // the message waiting goes now (another scope is shown: it is that of the one left)
    const flushWaiting = () => {
        const w = waiting.current;
        cancelWaiting();
        if (w) sendNow(w.send, w.message);
    };
    useEffect(() => cancelWaiting, []);

    // before the effect of the scope: in the render that changes it, the values are still those of the one left
    const canSend = params.send !== null;
    useLayoutEffect(() => {
        // the simulation stopped: what was waiting is not sent
        if (!params.send) return cancelWaiting();
        if (scopeRef.current !== scope || key !== sceneKey) return;
        const message = simulatorMessage(format, values, scope);
        if (message === null) return;
        // back to the values sent last: nothing to send
        if (message === lastSent) return cancelWaiting();
        const wait = sentAt.current + SEND_INTERVAL_MS - Date.now();
        if (wait <= 0) {
            cancelWaiting();
            sendNow(params.send, message);
        } else if (waiting.current) {
            waiting.current.message = message;
            waiting.current.send = params.send;
        } else {
            const send = params.send;
            waiting.current = { message, send, timer: setTimeout(flushWaiting, wait) };
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [canSend, values, scope, key, sceneKey, lastSent]);

    useLayoutEffect(() => {
        const left = scopeRef.current;
        if (left === scope) return;
        // the last values of the one left go before anything of this one; this one's first message goes at once
        const leftSent = waiting.current?.message ?? lastSent;
        flushWaiting();
        sentAt.current = 0;
        if (left && values) memory.current.set(left, { values, sent: leftSent });
        scopeRef.current = scope;
        if (!left) return;
        if (params.send) params.stop?.();
        const kept = memory.current.get(scope);
        if (kept) setLastSent(kept.sent);
        setValues(firstValues(format, kept?.values, initialOf()));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scope]);

    // a button pressed: one message with it at 1 and the other values as they are, which are not changed (the next
    // message has it at 0 again). Only with the simulation started, and when the values are those of this scope
    const press = (name: string) => {
        if (!params.send || scopeRef.current !== scope || key !== sceneKey || format[name]?.type !== "button") return;
        const message = simulatorMessage(format, { ...firstValues(format, values, initialOf()), ...values, [name]: 1 }, scope);
        if (message === null) return;
        // at once, with the values of the slider being dragged (what was waiting is in it)
        const waited = waiting.current?.message;
        cancelWaiting();
        params.send(message);
        sentAt.current = Date.now();
        if (waited) setLastSent(waited);
    };

    // the format of the scene, or the initial values, changed. By what they hold: the scene gives them again, as new
    // objects, each time its 3D model is loaded again (a model saved by the pipeline), and that is no change; else
    // the values set meanwhile (from the chat, by hand) went back to the initial ones, and were sent so
    const initialKey = JSON.stringify(initial ?? {});
    useEffect(() => {
        if (Object.keys(sceneFormat).length === 0 || key !== sceneKey) return;
        const kept = scopeRef.current ? memory.current.get(scopeRef.current)?.values : undefined;
        setValues(firstValues(sceneFormat, kept, initialOf()));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [initialKey, sceneKey, setValues]);

    return { press };
};
