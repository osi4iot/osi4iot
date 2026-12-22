import { describe, expect, it } from "vitest";
import { floodAsField, newMapLayer, sanitizeMap, MapFloodLayer } from "./mapPanel";
import { drawnValues } from "./geoLayers";

describe("flood layer", () => {
    it("is sanitized, with its defaults", () => {
        const map = sanitizeMap({
            theme: "light",
            view: { center: [0, 40], zoom: 10, bearing: 0, pitch: 0 },
            layers: [
                { id: "f1", type: "flood", set: "flood", show: "arrival", opacity: 0.6, minDepth: 0.1, max: 3, contours: true },
                { id: "f2", type: "flood", set: "riada", show: "nonsense", opacity: 7, minDepth: -1, max: 0 },
                { id: "f3", type: "flood", set: "bad name!" },
            ],
        });
        expect(map?.layers).toEqual([
            { id: "f1", type: "flood", set: "flood", show: "arrival", opacity: 0.6, minDepth: 0.1, max: 3, contours: true },
            { id: "f2", type: "flood", set: "riada", show: "max_depth", opacity: 0.8, minDepth: 0.05 },
        ]);
        expect(newMapLayer("flood", [], "dtm2sim", { set: "flood", variable: "depth" })).toEqual({
            id: "flood-1",
            type: "flood",
            set: "flood",
            show: "max_depth",
            opacity: 0.8,
            minDepth: 0.05,
        });
    });

    it("draws the depth of its set, or the peaks of its _max", () => {
        const layer: MapFloodLayer = { id: "f", type: "flood", set: "flood", show: "depth", opacity: 0.7, minDepth: 0.1, max: 2, contours: true };
        expect(floodAsField(layer)).toMatchObject({ type: "field", set: "flood", variable: "depth", colormap: "blues", min: 0, max: 2, below: 0.1, units: "m", contours: true });
        const peaks = floodAsField({ ...layer, show: "max_depth", max: undefined });
        expect(peaks).toMatchObject({ set: "flood_max", variable: "max_depth", below: 0.1 });
        expect(peaks.min).toBeUndefined();
        const arrival = floodAsField({ ...layer, show: "arrival" });
        expect(arrival).toMatchObject({ set: "flood_max", variable: "arrival", colormap: "magma", units: "h" });
        expect(arrival.below).toBeUndefined();
    });

    it("does not draw the shallow water", () => {
        const field = floodAsField({ id: "f", type: "flood", set: "flood", show: "depth", opacity: 1, minDepth: 0.05 });
        const drawn = drawnValues([Float32Array.from([0, 0.01, 0.05, 1.2, NaN])], field);
        expect(Number.isNaN(drawn[0]) && Number.isNaN(drawn[1]) && Number.isNaN(drawn[4])).toBe(true);
        expect(drawn[2]).toBeCloseTo(0.05);
        expect(drawn[3]).toBeCloseTo(1.2);
        // a field without a threshold draws what it has; a vector, its magnitude
        expect(Array.from(drawnValues([Float32Array.from([3]), Float32Array.from([4])], { ...field, below: undefined }))).toEqual([5]);
    });
});
