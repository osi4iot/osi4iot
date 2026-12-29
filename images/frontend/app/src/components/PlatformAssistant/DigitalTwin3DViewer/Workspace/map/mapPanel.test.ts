import { describe, expect, it } from "vitest";
import {
    MAP_MAX_LAYERS,
    defaultMap,
    mapTopics,
    newMapLayer,
    parseGeoJson,
    pointText,
    pointsOf,
    rasterUrlProblem,
    sanitizeMap,
    sanitizeMapView,
} from "./mapPanel";
import { withoutBaseMap } from "./MapView";
import { WorkspacePage, addPanel, sanitizeWorkspaceLayout, showsSimulation } from "../workspaceLayout";

describe("sanitizeMap", () => {
    it("keeps a valid map and drops the layers that are not", () => {
        const map = sanitizeMap({
            basemap: "valencia",
            theme: "dark",
            view: { center: [-0.39, 39.47], zoom: 13.5, bearing: 10, pitch: 30 },
            layers: [
                { id: "a", type: "assets", scope: "twin", color: "#112233" },
                { id: "p", type: "points", topicRef: "dtm2sim", path: "stations", lon: "lon", lat: "lat", value: "t", units: "°C", color: "#ff0000", min: 0, max: 40 },
                { id: "g", type: "geojson", geojson: '{"type":"Point","coordinates":[0,0]}', color: "#00ff00", opacity: 0.3, label: "name" },
                { id: "r", type: "raster", url: "https://tiles.example.com/{z}/{x}/{y}.png", tileSize: 512, opacity: 0.5, attribution: "Example" },
                { id: "bad", type: "raster", url: "http://insecure/{z}/{x}/{y}.png", tileSize: 256, opacity: 1 },
                { id: "p", type: "assets", scope: "group", color: "#000000" },
                { id: "x", type: "unknown" },
                { id: "nolon", type: "points", topicRef: "dtm2sim", lat: "lat", color: "#ff0000" },
            ],
        });
        expect(map?.basemap).toBe("valencia");
        expect(map?.theme).toBe("dark");
        expect(map?.view).toEqual({ center: [-0.39, 39.47], zoom: 13.5, bearing: 10, pitch: 30 });
        expect(map?.layers.map((l) => l.id)).toEqual(["a", "p", "g", "r"]);
        expect(map?.layers[1]).toMatchObject({ min: 0, max: 40, units: "°C", path: "stations" });
        expect(map?.layers[3]).toMatchObject({ tileSize: 512, attribution: "Example" });
    });

    it("mends what it can: theme, view, colours", () => {
        const map = sanitizeMap({ basemap: "Not Valid", theme: "pink", view: { center: [500, 0], zoom: 99 }, layers: [{ id: "a", type: "assets", color: "red" }] });
        expect(map?.basemap).toBeUndefined();
        expect(map?.theme).toBe("light");
        expect(map?.view).toEqual(sanitizeMapView(null));
        expect(map?.layers[0]).toMatchObject({ scope: "group", color: "#2f7cf6" });
        expect(sanitizeMap("x")).toBeUndefined();
    });

    it("keeps at most MAP_MAX_LAYERS layers", () => {
        const layers = Array.from({ length: MAP_MAX_LAYERS + 5 }, (_, i) => ({ id: `a${i}`, type: "assets", scope: "group", color: "#000000" }));
        expect(sanitizeMap({ theme: "light", view: {}, layers })?.layers).toHaveLength(MAP_MAX_LAYERS);
    });
});

describe("the values of the messages", () => {
    it("takes the points of a list, or the message as one point", () => {
        const payload = { stations: [{ lon: "-0.4", lat: 39.5, t: 21.456, name: "A" }, { lon: -0.3, lat: 39.4 }, { lon: 400, lat: 0 }, { lat: 1 }] };
        expect(pointsOf(payload, { path: "stations", lon: "lon", lat: "lat", value: "t", label: "name" })).toEqual([
            { lon: -0.4, lat: 39.5, value: 21.456, label: "A" },
            { lon: -0.3, lat: 39.4 },
        ]);
        expect(pointsOf({ gps: { lon: 2, lat: 41 }, speed: 3 }, { path: "gps", lon: "lon", lat: "lat" })).toEqual([{ lon: 2, lat: 41 }]);
        expect(pointsOf({ lon: 2, lat: 41, speed: 3 }, { lon: "lon", lat: "lat", value: "speed" })).toEqual([{ lon: 2, lat: 41, value: 3 }]);
        expect(pointText({ lon: 0, lat: 0, value: 21.456, label: "A" }, "°C")).toBe("A · 21.46 °C");
    });

    it("reads GeoJSON as a FeatureCollection", () => {
        expect(parseGeoJson('{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,0]]]}')).toMatchObject({ type: "FeatureCollection", features: [{ type: "Feature" }] });
        expect(parseGeoJson('{"type":"Feature","properties":{},"geometry":{"type":"Point","coordinates":[0,0]}}')).toMatchObject({ features: [{ type: "Feature" }] });
        expect(parseGeoJson("{")).toHaveProperty("error");
        expect(parseGeoJson('{"a":1}')).toHaveProperty("error");
    });

    it("checks the addresses of the tiles", () => {
        expect(rasterUrlProblem("https://a.tile.org/{z}/{x}/{y}.png")).toBeNull();
        expect(rasterUrlProblem("https://wms.example.es/wms?SERVICE=WMS&REQUEST=GetMap&BBOX={bbox-epsg-3857}")).toBeNull();
        expect(rasterUrlProblem("http://a.tile.org/{z}/{x}/{y}.png")).toMatch(/https/);
        expect(rasterUrlProblem("https://a.tile.org/tile.png")).toMatch(/\{z\}/);
    });
});

describe("the Map panel in the layout", () => {
    it("names its topics, and shows the simulation when it uses dtm2sim", () => {
        const map = defaultMap("valencia");
        map.layers.push(newMapLayer("points", map.layers, "dtm2sim"), newMapLayer("geojson", map.layers));
        expect(mapTopics(map)).toEqual(["dtm2sim"]);
        expect(showsSimulation({ id: "m", type: "map", x: 0, y: 0, w: 6, h: 6, map })).toBe(true);
        expect(showsSimulation({ id: "m", type: "map", x: 0, y: 0, w: 6, h: 6, map: defaultMap() })).toBe(false);
    });

    it("is added without a map, and read back with its map", () => {
        const layout = addPanel<WorkspacePage>({ panels: [] }, { type: "map" });
        expect(layout.panels[0]).toMatchObject({ id: "map-1", type: "map", w: 6, h: 7 });
        expect(layout.panels[0].map).toBeUndefined();
        const saved = sanitizeWorkspaceLayout(
            { version: 2, slides: [{ id: "s1", title: "Site", tag: "Slide_1", panels: [{ ...layout.panels[0], map: defaultMap("valencia") }] }] },
            { hasModel: true },
        );
        expect(saved?.slides[0].panels[0].map?.basemap).toBe("valencia");
    });
});

describe("the field and vectors layers", () => {
    it("keeps what is valid and gives the defaults to the rest", () => {
        const map = sanitizeMap({
            theme: "light",
            view: { center: [-0.4, 39.47], zoom: 12, bearing: 0, pitch: 0 },
            time: { follow: "bar" },
            layers: [
                { id: "f", type: "field", set: "weather", variable: "t2m", colormap: "magma", opacity: 0.5, min: 0, max: 30, contours: true, contourLevels: 12, units: "°C" },
                { id: "g", type: "field", set: "weather", variable: "t2m", colormap: "rainbow", opacity: 7, min: 5, max: 1, contourLevels: 99 },
                { id: "v", type: "vectors", set: "weather", variable: "wind", color: "#ff0000", opacity: 0.8, particles: 500, speed: 2 },
                { id: "w", type: "vectors", set: "weather", variable: "wind", particles: 1e6, speed: 50 },
                { id: "s", type: "vectors", set: "weather", variable: "wind", colormap: "turbo", min: 0, max: 20 },
                { id: "t", type: "vectors", set: "weather", variable: "wind", colormap: "viridis", min: 9, max: 2 },
                { id: "x", type: "field", set: "../weather", variable: "t2m" },
                { id: "y", type: "vectors", set: "weather" },
            ],
        })!;
        expect(map.time).toEqual({ follow: "bar" });
        expect(map.layers.map((l) => l.id)).toEqual(["f", "g", "v", "w", "s", "t"]);
        expect(map.layers[0]).toMatchObject({ colormap: "magma", opacity: 0.5, min: 0, max: 30, contours: true, contourLevels: 12, units: "°C" });
        expect(map.layers[1]).toMatchObject({ colormap: "turbo", opacity: 0.7 });
        expect(map.layers[1]).not.toHaveProperty("min");
        expect(map.layers[1]).not.toHaveProperty("contours");
        expect(map.layers[2]).toMatchObject({ color: "#ff0000", opacity: 0.8, particles: 500, speed: 2 });
        expect(map.layers[3]).toMatchObject({ color: "#ffffff", particles: 2000, speed: 1 });
        expect(map.layers[3]).not.toHaveProperty("colormap");
        expect(map.layers[4]).toMatchObject({ colormap: "turbo", min: 0, max: 20 });
        expect(map.layers[5]).toMatchObject({ colormap: "viridis" });
        expect(map.layers[5]).not.toHaveProperty("min");
        expect(sanitizeMap({ layers: [], time: { follow: "never" } })?.time).toBeUndefined();
    });

    it("starts a new layer on the set it is given", () => {
        expect(newMapLayer("field", [], "dtm2sim", { set: "weather", variable: "t2m" })).toMatchObject({
            type: "field",
            set: "weather",
            variable: "t2m",
            colormap: "turbo",
            contours: true,
            contourLevels: 10,
        });
        expect(newMapLayer("vectors", [])).toMatchObject({ type: "vectors", set: "", variable: "", particles: 2000, speed: 1 });
    });
});

describe("the notice of a map without a base map", () => {
    it("is shown unless a raster is seen in its place", () => {
        const raster = { id: "r", type: "raster" as const, url: "https://t.example.com/{z}/{x}/{y}.png", tileSize: 256 as const, opacity: 1 };
        expect(withoutBaseMap(defaultMap("valencia"))).toBe(false);
        expect(withoutBaseMap(defaultMap())).toBe(true);
        expect(withoutBaseMap({ ...defaultMap(), layers: [raster] })).toBe(false);
        expect(withoutBaseMap({ ...defaultMap(), layers: [{ ...raster, hidden: true }] })).toBe(true);
    });
});
