import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createSavedModelWait } from "./femUpdate";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const start = () => {
    const page = { other: true, applied: [] as string[] };
    // (as onFemModelUpdate: true only when it takes away another model)
    const show = () => {
        const was = page.other;
        page.other = false;
        return was;
    };
    return { page, wait: createSavedModelWait<string>(show, (m) => page.applied.push(m), 250) };
};

test("the values wait for the saved model, only the last ones", () => {
    const { page, wait } = start();
    expect(wait.hold("a")).toBe(true);
    vi.advanceTimersByTime(100);
    expect(wait.hold("b")).toBe(true);
    expect(page.applied).toEqual([]);
    vi.advanceTimersByTime(150);
    expect(page.applied).toEqual(["b"]);
    // the saved model is shown: nothing waits
    expect(wait.hold("c")).toBe(false);
});

test("values that wait are not of a model that comes later", () => {
    const { page, wait } = start();
    wait.hold("a");
    wait.drop();
    vi.advanceTimersByTime(1000);
    expect(page.applied).toEqual([]);
});
