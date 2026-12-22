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

    it("says when the platform has no base maps", () => {
        editor({ baseMaps: [] });
        expect(screen.getByText(/osi4iot maps add NAME/)).toBeTruthy();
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
