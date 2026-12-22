import { describe, expect, it } from "vitest";
import { assetsData, initialData, overlayStyle, pointsData } from "./mapOverlays";
import { MapOptions, defaultMap } from "./mapPanel";

const assets = [
    { name: "Hangar", lon: -0.4, lat: 39.5, twin: true },
    { name: "Store", lon: -0.41, lat: 39.49, twin: false },
    { name: "Nowhere", lon: 0, lat: 0, twin: false },
];

describe("the layers of a Map panel in MapLibre", () => {
    it("places the assets: the twin's alone, or the group's", () => {
        expect(assetsData(assets, { id: "a", type: "assets", scope: "twin", color: "#000000" }).features).toHaveLength(1);
        const group = assetsData(assets, { id: "a", type: "assets", scope: "group", color: "#000000" });
        expect(group.features.map((f) => f.properties?.text)).toEqual(["Hangar", "Store"]);
    });

    it("makes a source and its layers for each layer, in order, hidden ones included", () => {
        const options: MapOptions = {
            ...defaultMap("valencia"),
            layers: [
                { id: "r", type: "raster", url: "https://t.example.com/{z}/{x}/{y}.png", tileSize: 256, opacity: 0.5, attribution: "T" },
                { id: "a", type: "assets", scope: "group", color: "#2f7cf6" },
                { id: "p", type: "points", topicRef: "dtm2sim", lon: "lon", lat: "lat", value: "v", color: "#ff0000", min: 0, max: 10 },
                { id: "g", type: "geojson", geojson: '{"type":"Point","coordinates":[1,2]}', color: "#00ff00", opacity: 0.4, label: "name", hidden: true },
            ],
        };
        const style = overlayStyle(options, (layer) => initialData(layer, assets));
        expect(Object.keys(style.sources)).toEqual(["layer-r", "layer-a", "layer-p", "layer-g"]);
        expect(style.sources["layer-r"]).toMatchObject({ type: "raster", tiles: ["https://t.example.com/{z}/{x}/{y}.png"], attribution: "T" });
        expect((style.sources["layer-g"] as { data: { features: unknown[] } }).data.features).toHaveLength(1);
        expect(style.layers.map((l) => l.id)).toEqual([
            "layer-r-raster",
            "layer-a-circle",
            "layer-a-label",
            "layer-p-circle",
            "layer-p-label",
            "layer-g-fill",
            "layer-g-line",
            "layer-g-circle",
            "layer-g-label",
        ]);
        expect(style.layers.filter((l) => l.id.startsWith("layer-g")).every((l) => (l.layout as { visibility: string }).visibility === "none")).toBe(true);
        // the points: coloured by their value from 0 (blue) to 10 (red)
        const color = (style.layers[3].paint as Record<string, unknown>)["circle-color"] as unknown[];
        expect(JSON.stringify(color)).toContain('"interpolate"');
        expect(JSON.stringify(color)).toContain("#3b4cc0");
    });

    it("labels the points with their value and units", () => {
        const data = pointsData([{ lon: 1, lat: 2, value: 3.14159, label: "P1" }], "m/s");
        expect(data.features[0].properties).toEqual({ value: 3.14159, text: "P1 · 3.142 m/s" });
    });
});
