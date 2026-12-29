import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useGeoTime } from "./geoLayers";
import { LayerMenu, TimeBar, fromNow } from "./GeoControls";
import { coversTime } from "./geoSets";
import { colourStep, particleColours, particleScale } from "./particles";
import { MapLayer, defaultMap, withShown } from "./mapPanel";
import type { GeoSetAccess } from "./geoSets";

const access = (times: string[]) => ({ access: { manifest: { times } } as unknown as GeoSetAccess });
const hours = (n: number) => Array.from({ length: n }, (_, k) => `2020-01-01T${String(k).padStart(2, "0")}:00:00Z`);

describe("the time bar of a Map panel", () => {
    it("plays to the last time and stops there, or goes round with the loop", () => {
        vi.useFakeTimers();
        const layers = [access(hours(3))];
        const { result } = renderHook(() => useGeoTime(layers, "bar"));
        expect(result.current.loop).toBe(false);
        act(() => result.current.setIndex(0));
        act(() => result.current.setPlaying(true));
        act(() => vi.advanceTimersByTime(700 * 5));
        expect(result.current.index).toBe(2);
        expect(result.current.playing).toBe(false);
        // played again at the end: from the start
        act(() => result.current.setPlaying(true));
        expect(result.current.index).toBe(0);
        act(() => result.current.setPlaying(false));
        act(() => result.current.setLoop(true));
        act(() => result.current.setIndex(2));
        act(() => result.current.setPlaying(true));
        act(() => vi.advanceTimersByTime(700));
        expect(result.current.index).toBe(0);
        expect(result.current.playing).toBe(true);
        vi.useRealTimers();
    });

    it("has a button for the loop", () => {
        const onLoop = vi.fn();
        render(
            <TimeBar timeline={[0, 1]} index={0} follow="bar" playing={false} loop={false} onIndex={() => {}} onFollow={() => {}} onPlaying={() => {}} onLoop={onLoop} />,
        );
        const button = screen.getByRole("button", { name: "Loop" });
        expect(button.getAttribute("aria-pressed")).toBe("false");
        fireEvent.click(button);
        expect(onLoop).toHaveBeenCalledWith(true);
    });
});

describe("the layers menu of a Map panel", () => {
    const layers: MapLayer[] = [
        { id: "flood", type: "flood", title: "Flood", set: "flood", show: "depth", opacity: 0.8, minDepth: 0.1 },
        { id: "wind", type: "field", title: "Local wind", set: "local_wind", variable: "wind_10m", colormap: "turbo", opacity: 0.5, hidden: true },
        { id: "assets", type: "assets", scope: "twin", color: "#e8590c" },
    ];

    it("shows and hides layers over those of the panel", () => {
        const options = { ...defaultMap(), layers };
        expect(withShown(options, {})).toBe(options);
        expect(withShown(options, { flood: true })).toBe(options);
        const shown = withShown(options, { wind: true, flood: false });
        expect(shown.layers.map((l) => !!l.hidden)).toEqual([true, false, false]);
    });

    it("lists the layers, the top first, with their titles", () => {
        const onShow = vi.fn();
        render(<LayerMenu layers={layers} onShow={onShow} />);
        fireEvent.click(screen.getByRole("button", { name: /Layers/ }));
        const boxes = screen.getAllByRole("checkbox");
        expect(boxes.map((b) => b.parentElement!.textContent)).toEqual(["Assets", "Local wind", "Flood"]);
        expect(boxes.map((b) => (b as HTMLInputElement).checked)).toEqual([true, false, true]);
        fireEvent.click(boxes[1]);
        expect(onShow).toHaveBeenCalledWith("wind", true);
    });

    it("is not there for a single layer", () => {
        const { container } = render(<LayerMenu layers={layers.slice(0, 1)} onShow={() => {}} />);
        expect(container.textContent).toBe("");
    });
});

describe("the times of the sets", () => {
    const manifest = (times: string[]) => ({ times }) as never;
    it("a set has values within its times and a step of them; one of a single time, always", () => {
        const hourly = manifest(hours(3)); // 00:00 to 02:00
        const at = (h: number) => Date.parse("2020-01-01T00:00:00Z") + h * 3600_000;
        expect(coversTime(hourly, at(1.5))).toBe(true);
        expect(coversTime(hourly, at(2.9))).toBe(true);
        expect(coversTime(hourly, at(3.5))).toBe(false);
        expect(coversTime(hourly, at(-1.5))).toBe(false);
        expect(coversTime(manifest(hours(1)), at(40))).toBe(true);
    });

    it("tells how far a time is from now", () => {
        const now = Date.parse("2026-12-23T10:00:00Z");
        const h = 3600_000;
        expect(fromNow(now + 10 * 60_000, now)).toBe("now");
        expect(fromNow(now + 45 * 60_000, now)).toBe("in 45 min");
        expect(fromNow(now + 46 * h, now)).toBe("in 46 h");
        expect(fromNow(now - 3 * h, now)).toBe("3 h ago");
        expect(fromNow(now + 52 * h, now)).toBe("in 2 d 4 h");
    });
});

describe("the particles of a vectors layer", () => {
    it("move the fastest some 1.5 pixels a frame, whatever the size of the cells, and at most a cell", () => {
        // a local wind of 8 m/s on cells of 2 pixels: 0.75 cells a frame at 8 m/s
        expect(particleScale(8, 2, 1) * 8).toBeCloseTo(0.75);
        // a forecast on cells of 500 pixels: 0.003 cells a frame
        expect(particleScale(8, 500, 1) * 8).toBeCloseTo(0.003);
        expect(particleScale(8, 0.5, 1) * 8).toBe(1);
        expect(particleScale(0, 2, 1)).toBe(0);
    });

    it("have the colour of their speed in the scale, or one colour without it", () => {
        const style = { color: "#ffffff", opacity: 1, count: 100, speed: 1 };
        expect(particleColours(style)).toEqual(["#ffffff"]);
        const colours = particleColours({ ...style, colormap: "turbo", range: [0, 12] });
        const at = (speed: number) => colours[colourStep(speed, [0, 12])].match(/\d+/g)!.map(Number);
        const [r0, , b0] = at(1.5);
        const [r1, , b1] = at(10.5);
        expect(b0).toBeGreaterThan(r0);
        expect(r1).toBeGreaterThan(b1);
        expect(colourStep(-1, [0, 12])).toBe(0);
        expect(colourStep(50, [0, 12])).toBe(colours.length - 1);
    });
});
