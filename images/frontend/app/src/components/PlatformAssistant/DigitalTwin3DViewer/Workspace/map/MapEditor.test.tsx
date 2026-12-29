import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// MapLibre needs WebGL: the preview only says what it would draw, and lets the test move the map
vi.mock("./MapView", () => ({
    MapView: ({ options, goTo, onViewChange }: any) => (
        <div data-testid="map-preview">
            {`${options.basemap ?? "none"} ${options.theme} ${options.layers.map((l: any) => l.type).join(",")} ${goTo ? JSON.stringify(goTo) : ""}`}
            <button type="button" onClick={() => onViewChange?.({ center: [-0.4, 39.47], zoom: 14, bearing: 0, pitch: 20 })}>
                move the map
            </button>
        </div>
    ),
}));

import { MapEditor, mapProblems } from "./MapEditor";
import { defaultMap } from "./mapPanel";
import { WorkspacePanel } from "../workspaceLayout";
import { BaseMap } from "./baseMapsApi";
import type { GeoSetAccess } from "./geoSets";

const valencia: BaseMap = {
    name: "valencia",
    bounds: [-0.45, 39.42, -0.33, 39.51],
    center: [-0.39, 39.465, 13],
    minZoom: 0,
    maxZoom: 15,
    attribution: "© OpenStreetMap",
    bytes: 11_000_000,
    created: "2026-12-22T19:00:00Z",
    url: "https://bucket/valencia.pmtiles?X-Amz-Signature=x",
};
const topics = [{ ref: "dtm2sim", label: "dtm2sim (pipeline)" }];
const panel: WorkspacePanel = { id: "map-1", type: "map", x: 0, y: 0, w: 6, h: 7 };

const editor = (props: Partial<Parameters<typeof MapEditor>[0]> = {}) => {
    const onApply = vi.fn();
    render(
        <MapEditor
            panel={panel}
            topics={topics}
            baseMaps={[valencia]}
            baseMapsLoaded
            assets={[{ name: "Hangar", lon: -0.4, lat: 39.5, twin: true }]}
            onApply={onApply}
            onDiscard={() => {}}
            {...props}
        />,
    );
    return onApply;
};

describe("MapEditor", () => {
    it("starts a new panel on the first base map, fitted to it, and saves the view of the preview", () => {
        const onApply = editor();
        expect(screen.getByTestId("map-preview").textContent).toContain('valencia light assets {"bounds":[-0.45,39.42,-0.33,39.51]}');
        fireEvent.click(screen.getByText("move the map"));
        fireEvent.change(screen.getByLabelText("Theme"), { target: { value: "dark" } });
        fireEvent.click(screen.getByText("Apply"));
        expect(onApply).toHaveBeenCalledTimes(1);
        const saved = onApply.mock.calls[0][0] as WorkspacePanel;
        expect(saved.map).toMatchObject({ basemap: "valencia", theme: "dark", view: { center: [-0.4, 39.47], zoom: 14, bearing: 0, pitch: 20 } });
    });

    it("adds layers and does not apply while one has a problem", () => {
        const onApply = editor({ panel: { ...panel, map: defaultMap("valencia") } });
        fireEvent.change(screen.getByLabelText("Type of the new layer"), { target: { value: "raster" } });
        fireEvent.click(screen.getByText("Add layer"));
        expect(screen.getByRole("status").textContent).toMatch(/https:\/\//);
        fireEvent.click(screen.getByText("Apply"));
        expect(onApply).not.toHaveBeenCalled();
        // the preview leaves the layer with a problem out
        expect(screen.getByTestId("map-preview").textContent).toContain("valencia light assets ");
        fireEvent.change(screen.getByLabelText("Address of the tiles of layer 2"), { target: { value: "https://www.ign.es/wmts/pnoa-ma?layer=OI.OrthoimageCoverage&TileMatrix={z}&TileCol={x}&TileRow={y}" } });
        expect(screen.getByTestId("map-preview").textContent).toContain("assets,raster");
        fireEvent.click(screen.getByLabelText("Move layer 2 down"));
        expect(screen.getByTestId("map-preview").textContent).toContain("raster,assets");
        fireEvent.click(screen.getByText("Apply"));
        expect((onApply.mock.calls[0][0] as WorkspacePanel).map?.layers.map((l) => l.type)).toEqual(["raster", "assets"]);
    });

    it("says when the account has no base maps", () => {
        editor({ baseMaps: [] });
        expect(screen.getByText(/Account admin → Maps/)).toBeTruthy();
        expect(screen.getByTestId("map-preview").textContent).toContain("none light");
    });
});

describe("mapProblems", () => {
    it("finds what keeps a map from being applied", () => {
        const map = defaultMap();
        map.layers = [
            { id: "p", type: "points", topicRef: "dtm2sim", lon: "", lat: "lat", color: "#ff0000", min: 5, max: 1 },
            { id: "g", type: "geojson", geojson: "{", color: "#00ff00", opacity: 0.4 },
        ];
        const problems = mapProblems(map);
        expect(problems.some((p) => /longitude/.test(p))).toBe(true);
        expect(problems.some((p) => /minimum below its maximum/.test(p))).toBe(true);
        expect(problems.some((p) => /not JSON/.test(p))).toBe(true);
    });
});

const weather: GeoSetAccess = {
    manifest: {
        format: "osi4iot-geo",
        version: 1,
        name: "weather",
        source: "open-meteo:best_match",
        grid: { crs: "EPSG:4326", origin: [-0.4, 39.4], dx: 0.01, dy: 0.01, nx: 4, ny: 3 },
        bounds: [-0.405, 39.395, -0.365, 39.425],
        corners: [],
        times: ["2026-12-22T06:00:00Z", "2026-12-22T07:00:00Z"],
        variables: [
            { name: "t2m", units: "°C", kind: "scalar" },
            { name: "wind", units: "m/s", kind: "vector", components: ["u", "v"] },
        ],
        path: "set_0123456789abcdef",
        files: [{ times: [0, 1], file: "steps_0000-0001.parquet", bytes: 1000 }],
        ranges: { t2m: [0, 20], "wind.u": [-3, 4], "wind.v": [-3, 0] },
    },
    urls: { "steps_0000-0001.parquet": "https://bucket/a?sig" },
};

describe("MapEditor with geo sets", () => {
    it("adds a field and particles on the sets of the slide, and the time they open at", () => {
        const onApply = editor({ panel: { ...panel, map: defaultMap("valencia") }, geoSets: [weather] });
        fireEvent.change(screen.getByLabelText("Type of the new layer"), { target: { value: "field" } });
        fireEvent.click(screen.getByText("Add layer"));
        fireEvent.change(screen.getByLabelText("Type of the new layer"), { target: { value: "vectors" } });
        fireEvent.click(screen.getByText("Add layer"));
        expect((screen.getByLabelText("Variable of layer 2") as HTMLSelectElement).value).toBe("t2m");
        // particles only of vectors
        const variables = screen.getByLabelText("Variable of layer 3") as HTMLSelectElement;
        expect(variables.value).toBe("wind");
        expect(Array.from(variables.options).map((o) => o.value)).toEqual(["wind"]);
        fireEvent.change(screen.getByLabelText("Colour scale of layer 2"), { target: { value: "coolwarm" } });
        fireEvent.change(screen.getByLabelText("Variable of layer 2"), { target: { value: "wind" } });
        fireEvent.change(screen.getByLabelText("Time of the fields"), { target: { value: "bar" } });
        expect(screen.getByTestId("map-preview").textContent).toContain("assets,field,vectors");
        fireEvent.click(screen.getByText("Apply"));
        const map = (onApply.mock.calls[0][0] as WorkspacePanel).map!;
        expect(map.time).toEqual({ follow: "bar" });
        expect(map.layers[1]).toMatchObject({ type: "field", set: "weather", variable: "wind", colormap: "coolwarm" });
        expect(map.layers[2]).toMatchObject({ type: "vectors", set: "weather", variable: "wind", particles: 2000, colormap: "turbo" });
    });

    it("colours the particles by their speed, or with one colour", () => {
        const onApply = editor({ panel: { ...panel, map: defaultMap("valencia") }, geoSets: [weather] });
        fireEvent.change(screen.getByLabelText("Type of the new layer"), { target: { value: "vectors" } });
        fireEvent.click(screen.getByText("Add layer"));
        expect(screen.queryByLabelText("Colour of layer 2")).toBeNull();
        fireEvent.change(screen.getByLabelText("Colour scale of layer 2"), { target: { value: "" } });
        expect(screen.getByLabelText("Colour of layer 2")).toBeTruthy();
        fireEvent.click(screen.getByText("Apply"));
        expect((onApply.mock.calls[0][0] as WorkspacePanel).map!.layers[1]).not.toHaveProperty("colormap");
    });

    it("does not apply a geo layer without a set, nor a scale upside down", () => {
        const onApply = editor({ panel: { ...panel, map: defaultMap("valencia") } });
        fireEvent.change(screen.getByLabelText("Type of the new layer"), { target: { value: "field" } });
        fireEvent.click(screen.getByText("Add layer"));
        expect(screen.getByText(/no geo sets yet/)).toBeTruthy();
        expect(screen.getByRole("status").textContent).toMatch(/choose a geo set/);
        fireEvent.click(screen.getByText("Apply"));
        expect(onApply).not.toHaveBeenCalled();
        const problems = mapProblems({
            ...defaultMap(),
            layers: [{ id: "f", type: "field", set: "weather", variable: "t2m", colormap: "turbo", opacity: 1, min: 3, max: 1 }],
        });
        expect(problems).toEqual([expect.stringMatching(/minimum below its maximum/)]);
    });
});
