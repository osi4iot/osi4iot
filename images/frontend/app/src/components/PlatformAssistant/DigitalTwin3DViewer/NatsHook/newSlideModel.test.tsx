import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import useNatsSubscription from "./useNatsSubcription";

const v = "0123456789abcdef";
const topics = [
    { topicRef: "dtm2sim", topicId: 1, natsSubject: "dtm2sim.Group_g.Topic_a" },
    { topicRef: "sim2dtm", topicId: 2, natsSubject: "sim2dtm.Group_g.Topic_b" },
    { topicRef: "dev2sim", topicId: 3, natsSubject: "dev2sim.Group_g.Topic_c" },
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
