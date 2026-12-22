import { describe, expect, it } from "vitest";
import { RADAR_MAX_ZOOM, radarFrameAt, radarFramesOf, radarTileUrl } from "./radar";
import { overlayStyle } from "./mapOverlays";
import { defaultMap, newMapLayer, sanitizeMap } from "./mapPanel";

const answer = {
    version: "2.0",
    generated: 1797975327,
    host: "https://tilecache.rainviewer.com",
    radar: {
        past: [
            { time: 1797974400, path: "/v2/radar/507df1780d20" },
            { time: 1797973800, path: "/v2/radar/18101ed02387" },
            { time: 1797975000, path: "/v2/radar/650f43f79035" },
            { time: 1797975600, path: "/../../evil" },
        ],
        nowcast: [],
    },
    satellite: { infrared: [] },
};

describe("the radar of RainViewer", () => {
    it("reads its frames, in order, and only its own paths", () => {
        const frames = radarFramesOf(answer)!;
        expect(frames.host).toBe("https://tilecache.rainviewer.com");
        expect(frames.frames.map((f) => f.path)).toEqual(["/v2/radar/18101ed02387", "/v2/radar/507df1780d20", "/v2/radar/650f43f79035"]);
        expect(frames.frames[0].time).toBe(1797973800000);
        expect(radarFramesOf({ ...answer, host: "http://x" })).toBeNull();
        expect(radarFramesOf({ host: "https://x", radar: { past: [] } })).toBeNull();
        expect(radarFramesOf(null)).toBeNull();
    });

    it("shows the frame of the time of the bar, or the last one", () => {
        const { frames } = radarFramesOf(answer)!;
        expect(radarFrameAt(frames, undefined)?.path).toBe("/v2/radar/650f43f79035");
        expect(radarFrameAt(frames, 1797974500000)?.path).toBe("/v2/radar/507df1780d20");
        // a forecast hours ahead, or days back: the last
        expect(radarFrameAt(frames, 1797975000000 + 6 * 3600_000)?.path).toBe("/v2/radar/650f43f79035");
        expect(radarFrameAt(frames, 1797973800000 - 3600_000)?.path).toBe("/v2/radar/650f43f79035");
        expect(radarFrameAt([], 0)).toBeUndefined();
        expect(radarTileUrl("https://tilecache.rainviewer.com", frames[0], true, false)).toBe(
            "https://tilecache.rainviewer.com/v2/radar/18101ed02387/256/{z}/{x}/{y}/2/1_0.png",
        );
    });

    it("is a layer of the panel, drawn once its frames are read", () => {
        const layer = newMapLayer("radar", []);
        expect(layer).toMatchObject({ type: "radar", opacity: 0.7, smooth: true });
        const map = sanitizeMap({ ...defaultMap(), layers: [{ ...layer, opacity: 3, snow: "yes" }] })!;
        expect(map.layers[0]).toEqual({ id: layer.id, type: "radar", opacity: 0.7, smooth: true });
        const options = { ...defaultMap(), layers: [layer] };
        expect(overlayStyle(options, () => ({ type: "FeatureCollection", features: [] })).layers).toEqual([]);
        const { sources, layers } = overlayStyle(options, () => ({ type: "FeatureCollection", features: [] }), undefined, () => "https://t/{z}/{x}/{y}.png");
        expect(sources[`layer-${layer.id}`]).toMatchObject({ type: "raster", tiles: ["https://t/{z}/{x}/{y}.png"], maxzoom: RADAR_MAX_ZOOM });
        expect(layers[0]).toMatchObject({ type: "raster", paint: { "raster-opacity": 0.7 } });
    });
});
