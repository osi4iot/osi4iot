import { headers } from "@nats-io/nats-core";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createLiveValueStore, useLiveValues } from "./liveValues";
import { createOwnSimulation, createSimulationFilter, ownSimulation } from "./ownSimulation";

const answer = (window: string, seq?: number) => {
    const h = headers();
    h.set("Sim-Window", window);
    if (seq) h.set("Sim-Seq", String(seq));
    return h;
};

describe("The simulation of each person", () => {
    it("goes on the user's copy of the topic, with its window and number", () => {
        const publish = vi.fn();
        const simulation = createOwnSimulation("w1");
        const echo = vi.fn();
        simulation.onSent(echo);
        simulation.send({ publish }, "ana.b", "sim2dtm.Group_g.Topic_t", '{"x":1}');
        simulation.send({ publish }, "ana.b", "sim2dtm.Group_g.Topic_t", '{"x":2}');
        const [subject, data, options] = publish.mock.calls[1];
        expect(subject).toBe("user.ana_2eb.sim2dtm.Group_g.Topic_t");
        expect(new TextDecoder().decode(data)).toBe('{"x":2}');
        expect([options.headers.get("Sim-Window"), options.headers.get("Sim-Seq")]).toEqual(["w1", "2"]);
        expect(echo).toHaveBeenLastCalledWith("sim2dtm.Group_g.Topic_t", '{"x":2}');
    });

    it("shows only the answers to this window, and not one older than what is shown", () => {
        const simulation = createOwnSimulation("w1");
        const filter = createSimulationFilter(simulation);
        const mine = (seq: number | undefined, payload: object = { x: 1 }) => filter("dtm2sim", true, answer("w1", seq), payload);
        expect(mine(1)).toBe("drop"); // it does not simulate
        simulation.start();
        expect(mine(3)).toBe("show");
        expect(mine(2)).toBe("drop");
        expect(mine(3)).toBe("show"); // (two answers to one message)
        expect(mine(2, { x: 1, $slide: "s2" })).toBe("show");
        expect(mine(2, { stress: 5 })).toBe("show"); // a long calculation, with other fields
        expect(mine(undefined)).toBe("show"); // a Delay
        expect(filter("dtm2sim", true, answer("w2", 9), { x: 1 })).toBe("drop");
    });

    it("keeps apart the simulation that everybody sees, and not the sensors", () => {
        const simulation = createOwnSimulation("w1");
        const filter = createSimulationFilter(simulation);
        const shared = { x: 1, eventTriggerTopicType: "sim2dtm" };
        expect(filter("dtm2sim", false, undefined, shared)).toBe("show");
        simulation.start();
        expect(filter("dtm2sim", false, undefined, shared)).toBe("common");
        expect(filter("sim2dtm", false, undefined, { x: 1 })).toBe("common");
        expect(filter("dtm2sim", false, undefined, { x: 1, eventTriggerTopicType: "dev2pdb" })).toBe("show");
        expect(filter("llm2sim", true, undefined, { message: "hi" })).toBe("show");
        const ended = vi.fn();
        simulation.onEnd(ended);
        simulation.stop();
        simulation.stop();
        expect(ended).toHaveBeenCalledTimes(1);
    });

    it("gives the panels back what everybody sees when it ends", async () => {
        const topics = [
            { topicRef: "dtm2sim", topicId: "1", natsSubject: "dtm2sim.Group_g.Topic_a" },
            { topicRef: "sim2dtm", topicId: "2", natsSubject: "sim2dtm.Group_g.Topic_b" },
        ] as any[];
        const push: Record<string, (payload: object, h?: any) => void> = {};
        const client = {
            publish: () => undefined,
            subscribe: (subject: string) => {
                const queue: any[] = [];
                let wake = () => undefined as void;
                push[subject] = (payload, h) => {
                    queue.push({ subject, headers: h, data: new TextEncoder().encode(JSON.stringify(payload)) });
                    wake();
                };
                return {
                    unsubscribe: () => undefined,
                    async *[Symbol.asyncIterator]() {
                        for (;;) {
                            while (queue.length) yield queue.shift();
                            await new Promise<void>((resolve) => (wake = resolve));
                        }
                    },
                };
            },
        } as any;
        const store = createLiveValueStore();
        renderHook(() => useLiveValues(client, topics, ["dtm2sim"], store, "ana"));
        const value = async () => {
            await act(async () => new Promise((r) => setTimeout(r, 5)));
            return store.get("dtm2sim")?.payload;
        };
        const everybody = push["dtm2sim.Group_g.Topic_a"];
        const inbox = push["_INBOX_U_ana.dtm2sim.Group_g.Topic_a"];
        everybody({ rpm: 1 });
        expect(await value()).toMatchObject({ rpm: 1 });
        ownSimulation.start();
        inbox({ rpm: 7, only: 1 }, answer(ownSimulation.window, 1));
        inbox({ rpm: 8 }, answer("another window", 5));
        everybody({ rpm: 2, eventTriggerTopicType: "sim2dtm" });
        expect(await value()).toEqual({ rpm: 7, only: 1 });
        ownSimulation.stop();
        expect(await value()).toEqual({ rpm: 2, eventTriggerTopicType: "sim2dtm" });
        everybody({ rpm: 3 });
        expect(await value()).toMatchObject({ rpm: 3 });
    });
});
