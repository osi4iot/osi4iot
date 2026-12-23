import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useGeoTime } from "./geoLayers";
import { LayerMenu, TimeBar } from "./GeoControls";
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
