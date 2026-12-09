// @vitest-environment jsdom
import { useCallback, useEffect, useRef, useState } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { firstValues, formatKey, SEND_INTERVAL_MS, simulatorMessage, useSimulatorValues, type SimulatorFormat, type SimulatorValues } from "./simulatorValues";

const formatOf = (values: Record<string, number>): SimulatorFormat =>
    Object.fromEntries(Object.entries(values).map(([name, defaultValue]) => [name, { defaultValue }]));
const beam = formatOf({ L: 4, F: 10 });
const frame = formatOf({ L: 5, H: 3 });
const modes = formatOf({ E: 69, F: 5 });
const short = formatOf({ L: 9 });
const twin = formatOf({ speed: 1 });
const saving: SimulatorFormat = { L: { defaultValue: 4 }, save: { type: "button" } };
const SLIDES: Record<string, SimulatorFormat | null> = { beam, frame, modes, short, saving, "canvas:a": beam, "canvas:b": beam, plain: null };

let sent: any[] = [];
let setValue: (change: SimulatorValues) => void;
let setInitial: (values: SimulatorValues, of: SimulatorFormat) => void;
let current: SimulatorValues;
let press: (name: string) => void;

const Scene = ({ scope, slideFormat, sceneFormat, on, onFormat, stop }: any) => {
    const [values, setValues] = useState<SimulatorValues>({});
    const [initial, setInitialState] = useState<SimulatorValues>({});
    const initialFormatKey = useRef<string | null>(null);
    const [lastSent, setLastSent] = useState("");
    const set = useCallback((v: SimulatorValues) => setValues(v), []);
    current = values;
    setValue = (change) => setValues({ ...values, ...change });
    setInitial = (v, of) => {
        initialFormatKey.current = formatKey(of);
        setInitialState(v);
    };
    ({ press } = useSimulatorValues({
        scope,
        format: slideFormat ?? twin,
        sceneFormat,
        values,
        setValues: set,
        initial,
        initialFormatKey,
        send: on ? (message) => sent.push(JSON.parse(message)) : null,
        lastSent,
        setLastSent,
        stop,
    }));
    useEffect(() => onFormat(slideFormat), [onFormat, slideFormat]);
    return null;
};
// as DigitalTwin3DViewer: the format of the slide goes up in an effect and comes back with the twin's data
const Viewer = ({ scope, on = true }: { scope: string; on?: boolean }) => {
    const [format, setFormat] = useState<SimulatorFormat | null>(null);
    return <Scene scope={scope} slideFormat={SLIDES[scope]} sceneFormat={format ?? twin} on={on} onFormat={setFormat} />;
};

// as DigitalTwin3DViewer: another scope stops the simulation (the Stop button)
const Stopping = ({ scope }: { scope: string }) => {
    const [format, setFormat] = useState<SimulatorFormat | null>(null);
    const [on, setOn] = useState(true);
    return <Scene scope={scope} slideFormat={SLIDES[scope]} sceneFormat={format ?? twin} on={on} onFormat={setFormat} stop={() => setOn(false)} />;
};

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    sent = [];
});
// the end of the interval of the messages of a slider being dragged
const later = (ms = SEND_INTERVAL_MS) => act(() => vi.advanceTimersByTime(ms));

// every message has the fields of the format of its slide, and no other
const expectOwnFields = () => {
    for (const { $slide, ...values } of sent) expect(Object.keys(values).sort()).toEqual(Object.keys(SLIDES[$slide] ?? twin).sort());
};

describe("the simulator of each slide", () => {
    it("a button sends one message with it at 1, and is 0 in the others", () => {
        render(<Viewer scope="saving" />);
        expect(sent).toEqual([{ L: 4, save: 0, $slide: "saving" }]);
        act(() => press("save"));
        expect(sent.slice(1)).toEqual([{ L: 4, save: 1, $slide: "saving" }]);
        act(() => setValue({ L: 6 }));
        later();
        expect(sent.slice(2)).toEqual([{ L: 6, save: 0, $slide: "saving" }]);
        act(() => press("L"));
        expect(sent).toHaveLength(3);
    });

    it("a button sends nothing without the simulation started", () => {
        render(<Viewer scope="saving" on={false} />);
        act(() => press("save"));
        expect(sent).toEqual([]);
    });

    it("stops when another slide or frame is shown, and sends nothing for it", () => {
        const { rerender } = render(<Stopping scope="beam" />);
        expect(sent).toEqual([{ L: 4, F: 10, $slide: "beam" }]);
        rerender(<Stopping scope="frame" />);
        rerender(<Stopping scope="canvas:a" />);
        act(() => setValue({ L: 7 }));
        expect(sent).toHaveLength(1);
    });

    it("sends only its own values when the slide is shown for the first time", () => {
        const { rerender } = render(<Viewer scope="beam" />);
        expect(sent).toEqual([{ L: 4, F: 10, $slide: "beam" }]);
        rerender(<Viewer scope="modes" />);
        rerender(<Viewer scope="frame" />);
        expect(sent.slice(1)).toEqual([
            { E: 69, F: 5, $slide: "modes" },
            { L: 5, H: 3, $slide: "frame" },
        ]);
    });

    it("does not send those of the one left when the parameters have the same names", () => {
        const { rerender } = render(<Viewer scope="beam" />);
        rerender(<Viewer scope="short" />);
        expect(sent.slice(1)).toEqual([{ L: 9, $slide: "short" }]);
    });

    it("has its values again when it comes back, and sends nothing new", () => {
        const { rerender } = render(<Viewer scope="beam" />);
        act(() => setValue({ F: 20 }));
        rerender(<Viewer scope="modes" />);
        const count = sent.length;
        rerender(<Viewer scope="beam" />);
        expect(current).toEqual({ L: 4, F: 20 });
        expect(sent).toHaveLength(count);
        act(() => setValue({ F: 30 }));
        expect(sent[count]).toEqual({ L: 4, F: 30, $slide: "beam" });
        expectOwnFields();
    });

    it("is apart from that of another frame with the same format", () => {
        const { rerender } = render(<Viewer scope="canvas:a" />);
        act(() => setValue({ F: 20 }));
        rerender(<Viewer scope="canvas:b" />);
        expect(sent[sent.length - 1]).toEqual({ L: 4, F: 10, $slide: "canvas:b" });
        expect(sent.filter((m) => m.$slide === "canvas:b")).toHaveLength(1);
        rerender(<Viewer scope="canvas:a" />);
        expect(current).toEqual({ L: 4, F: 20 });
    });

    it("is the twin's in a slide without its own", () => {
        const { rerender } = render(<Viewer scope="beam" />);
        rerender(<Viewer scope="plain" />);
        expect(sent[sent.length - 1]).toEqual({ speed: 1, $slide: "plain" });
        rerender(<Viewer scope="frame" />);
        expectOwnFields();
    });

    it("does not start from the initial values of another format", () => {
        const { rerender } = render(<Viewer scope="beam" />);
        act(() => setInitial({ L: 7, F: 8 }, beam));
        expect(current).toEqual({ L: 7, F: 8 });
        rerender(<Viewer scope="frame" />);
        expect(current).toEqual({ L: 5, H: 3 });
    });

    it("keeps the values set when the scene gives the same initial values and format again (its model loaded again)", () => {
        let reload: () => void = () => {};
        const Reloading = () => {
            const [n, setN] = useState(0);
            reload = () => setN((k) => k + 1);
            // a new object with the same format, in each load
            return <Scene scope="beam" slideFormat={beam} sceneFormat={formatOf({ L: 4, F: 10 + 0 * n })} on onFormat={() => {}} />;
        };
        render(<Reloading />);
        act(() => setInitial({ L: 4, F: 10 }, beam));
        act(() => setValue({ F: 20 }));
        later();
        act(() => setInitial({ L: 4, F: 10 }, beam));
        act(() => reload());
        expect(current).toEqual({ L: 4, F: 20 });
        expect(sent[sent.length - 1]).toEqual({ L: 4, F: 20, $slide: "beam" });
        // other initial values (the last measurements) do come
        act(() => setInitial({ L: 6, F: 10 }, beam));
        expect(current).toEqual({ L: 6, F: 10 });
    });

    it("a slider being dragged sends at most one message each interval, and always the value where it is left", () => {
        render(<Viewer scope="beam" />);
        expect(sent).toEqual([{ L: 4, F: 10, $slide: "beam" }]);
        // the steps of a drag, one each 20 ms
        for (let F = 11; F <= 30; F++) {
            act(() => setValue({ F }));
            later(20);
        }
        later();
        const Fs = sent.slice(1).map((m) => m.F);
        expect(Fs.length).toBeLessThanOrEqual(Math.ceil((20 * 20) / SEND_INTERVAL_MS) + 1);
        expect(Fs[Fs.length - 1]).toBe(30);
        // after a quiet interval the next one goes at once
        later(1000);
        act(() => setValue({ F: 31 }));
        expect(sent[sent.length - 1]).toEqual({ L: 4, F: 31, $slide: "beam" });
    });

    it("a button goes at once, with the values of the drag; the stop of the simulation drops what was waiting", () => {
        const { rerender } = render(<Viewer scope="saving" />);
        act(() => setValue({ L: 5 }));
        act(() => setValue({ L: 6 }));
        act(() => press("save"));
        expect(sent.slice(1)).toEqual([{ L: 6, save: 1, $slide: "saving" }]);
        later();
        expect(sent).toHaveLength(2);
        // L = 7 goes at once (the interval is over); L = 8 waits, and the simulation is stopped meanwhile
        act(() => setValue({ L: 7 }));
        act(() => setValue({ L: 8 }));
        rerender(<Viewer scope="saving" on={false} />);
        later();
        expect(sent.slice(2)).toEqual([{ L: 7, save: 0, $slide: "saving" }]);
    });

    it("the values waiting of a slide left go before the first message of the new one", () => {
        const { rerender } = render(<Viewer scope="beam" />);
        act(() => setValue({ F: 20 }));
        rerender(<Viewer scope="modes" />);
        expect(sent).toEqual([
            { L: 4, F: 10, $slide: "beam" },
            { L: 4, F: 20, $slide: "beam" },
            { E: 69, F: 5, $slide: "modes" },
        ]);
    });

    it("sends nothing until the simulation starts", () => {
        const { rerender } = render(<Viewer scope="beam" on={false} />);
        rerender(<Viewer scope="frame" on={false} />);
        expect(sent).toEqual([]);
        rerender(<Viewer scope="frame" />);
        expect(sent).toEqual([{ L: 5, H: 3, $slide: "frame" }]);
    });

    it("sends nothing without a format or without some value", () => {
        expect(simulatorMessage({}, { L: 1 }, "s")).toBeNull();
        expect(simulatorMessage(beam, { L: 1 }, "s")).toBeNull();
        expect(simulatorMessage(beam, { F: 2, L: 1, other: 3 }, "s")).toBe('{"L":1,"F":2,"$slide":"s"}');
        expect(firstValues(beam, { F: 0, other: 1 }, { values: { L: 9 }, formatKey: formatKey(frame) })).toEqual({ L: 4, F: 0 });
    });
});
