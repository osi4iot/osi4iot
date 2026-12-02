import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IDigitalTwinGltfData } from "../ViewerTools/ViewerUtils";
import { MODEL_SWAP_MAX_MS, heldModel, useModelSwap } from "./modelSwap";

const info = (name: string, date: string) => ({ gltfFileName: name, gltfFileDate: date, gltfFileSize: 1, femResults: 1 });
const twin = (slide: string, name: string, date: string, extra: Partial<IDigitalTwinGltfData> = {}): IDigitalTwinGltfData =>
    ({
        id: 1,
        slideId: slide,
        gltfFile: { name },
        digitalTwinGltfUrl: `blob:${name}`,
        gltfFileName: name,
        modelKey: `${slide}|${name}|${date}`,
        slideModels: { [slide]: info(name, date) },
        ...extra,
    }) as unknown as IDigitalTwinGltfData;

describe("heldModel", () => {
    const a = twin("s-1", "fem_a.glb", "1");
    const b = twin("s-1", "fem_b.glb", "2");

    it("keeps the last model of the slide, with its file and date, while the new one waits for its results", () => {
        const held = heldModel(b, a, a.modelKey, false)!;
        expect(held.gltfFile).toBe(a.gltfFile);
        expect(held.digitalTwinGltfUrl).toBe("blob:fem_a.glb");
        expect(held.gltfFileName).toBe("fem_a.glb");
        expect(held.modelKey).toBe(a.modelKey);
        expect(held.slideModels?.["s-1"]).toEqual(info("fem_a.glb", "1"));
    });
    it("shows the new one when its results are read, or the wait is over", () => {
        expect(heldModel(b, a, b.modelKey, false)).toBeNull();
        expect(heldModel(b, a, a.modelKey, true)).toBeNull();
    });
    it("does not wait for another slide, the first model, the same model or no model", () => {
        expect(heldModel(twin("s-2", "pump.glb", "1"), a, undefined, false)).toBeNull();
        expect(heldModel(b, null, undefined, false)).toBeNull();
        expect(heldModel(a, a, undefined, false)).toBeNull();
        expect(heldModel({ ...b, gltfFile: null, modelKey: undefined }, a, undefined, false)).toBeNull();
    });
});

describe("useModelSwap", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("changes the model and its results together", () => {
        const a = twin("s-1", "fem_a.glb", "1");
        const b = twin("s-1", "fem_b.glb", "2");
        const { result, rerender } = renderHook(({ data, ready }) => useModelSwap(data, ready), {
            initialProps: { data: a, ready: a.modelKey as string | undefined },
        });
        expect(result.current).toBe(a);
        rerender({ data: b, ready: a.modelKey });
        expect(result.current.modelKey).toBe(a.modelKey);
        const held = result.current;
        // the same data while it waits: what depends on it is not drawn again
        rerender({ data: b, ready: a.modelKey });
        expect(result.current).toBe(held);
        rerender({ data: b, ready: b.modelKey });
        expect(result.current).toBe(b);
    });
    it("shows the new model when its results do not come", () => {
        const a = twin("s-1", "fem_a.glb", "1");
        const b = twin("s-1", "fem_b.glb", "2");
        const { result, rerender } = renderHook(({ data, ready }) => useModelSwap(data, ready), {
            initialProps: { data: a, ready: undefined as string | undefined },
        });
        rerender({ data: b, ready: undefined });
        expect(result.current.modelKey).toBe(a.modelKey);
        act(() => {
            vi.advanceTimersByTime(MODEL_SWAP_MAX_MS);
        });
        expect(result.current).toBe(b);
    });
});
