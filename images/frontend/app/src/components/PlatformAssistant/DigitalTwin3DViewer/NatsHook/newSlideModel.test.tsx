import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import useNatsSubscription from "./useNatsSubcription";
import { setAnimationStatus, subscribeAnimationCommands } from "../Utils/viewerCommands";

const v = "0123456789abcdef";
const topics = [
    { topicRef: "dtm2sim", topicId: "1", natsSubject: "dtm2sim.Group_g.Topic_a" },
    { topicRef: "sim2dtm", topicId: "2", natsSubject: "sim2dtm.Group_g.Topic_b" },
    { topicRef: "dev2sim", topicId: "3", natsSubject: "dev2sim.Group_g.Topic_c" },
] as any[];

// the messages that the twin's subjects bring, to a Viewer that shows the slide "s"
const listen = async (messages: [string, unknown][]) => {
    const sent = messages.map(([subject, m]) => ({ subject, data: new TextEncoder().encode(JSON.stringify(m)) }));
    const client = {
        subscribe: (subject: string) => ({
            unsubscribe: () => undefined,
            async *[Symbol.asyncIterator]() {
                for (const m of sent) if (m.subject === subject) yield m;
            },
        }),
    };
    const onNewSlideModel = vi.fn();
    const none = () => undefined;
    const props: any[] = [client, topics.map((t) => t.natsSubject), topics, {}, {}, {}, {}, [], false, [], [], [], [], none, none, none, none, null];
    props.push(none, false, none, none, none, none, none, none, none, "", { current: "s" }, { current: null }, onNewSlideModel);
    renderHook(() => (useNatsSubscription as any)(...props));
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    return onNewSlideModel.mock.calls.map((c) => c[0]);
};

describe("a model saved by the pipeline", () => {
    it("is told by a dtm2sim message, of any slide", async () => {
        const notice = (slide: string) => ({ newSlideModel: { slide, version: v } });
        expect(await listen([[topics[0].natsSubject, notice("s")], [topics[0].natsSubject, notice("other:f")]])).toEqual([
            { slide: "s", version: v, fem: "fem" },
            { slide: "other:f", version: v, fem: "fem" },
        ]);
    });

    it("by no other topic, nor another message", async () => {
        expect(
            await listen([
                [topics[1].natsSubject, { newSlideModel: { slide: "s", version: v } }],
                [topics[0].natsSubject, { newSlideModel: { slide: "s" } }],
                [topics[0].natsSubject, { newFemResFile: 1 }],
            ]),
        ).toEqual([]);
    });
});

describe("the animation of the FEM results", () => {
    it("is moved by a dtm2sim message of the slide shown, and by no other", async () => {
        const commands: unknown[] = [];
        const end = subscribeAnimationCommands((c) => commands.push(c));
        setAnimationStatus({ kind: "transient", playing: false, instant: "", time: 0, start: 0, end: 1, speed: 1, loop: false });
        await listen([
            [topics[0].natsSubject, { $slide: "s", femAnimation: { action: "pause", time: 0.4 } }],
            [topics[0].natsSubject, { $slide: "other", femAnimation: { action: "pause", time: 0.7 } }],
            [topics[0].natsSubject, { $slide: "s", femAnimation: { time: "x" } }],
            [topics[1].natsSubject, { $slide: "s", femAnimation: { action: "play" } }],
        ]);
        end();
        setAnimationStatus(null);
        expect(commands).toEqual([{ action: "pause", time: 0.4 }]);
    });
});
