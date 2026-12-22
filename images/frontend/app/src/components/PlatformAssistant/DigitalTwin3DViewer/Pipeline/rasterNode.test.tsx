import { describe, expect, it } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { RasterSettingsEditor } from "./SignalNodesSettings";
import { SIGNAL_DEFAULT_SETTINGS, isSignalNode, rasterProblems, signalProblems, weatherProblems } from "./signalNodes";
import { NODE_HELP } from "./nodeHelp";

describe("Raster node", () => {
    it("is a signal node with its defaults, checks and help", () => {
        expect(isSignalNode("Raster")).toBe(true);
        expect(signalProblems("Raster", SIGNAL_DEFAULT_SETTINGS.Raster)).toEqual([]);
        expect(rasterProblems({ source: "url", url: "http://x/a.tif" })[0]).toMatch(/https/);
        expect(rasterProblems({ source: "url", url: "https://example.org/depth.tif" })).toEqual([]);
        expect(rasterProblems({ radiusKm: 20, resolutionM: 5 })[0]).toMatch(/1000 cells/);
        expect(rasterProblems({ center: "point" })[0]).toMatch(/longitude/);
        expect(rasterProblems({ everyHours: 0.5 })[0]).toMatch(/every hour/);
        expect(NODE_HELP.Raster.params?.length).toBeGreaterThan(3);
    });

    it("shows the address only for a GeoTIFF of an address, and sets the resolution of the source", () => {
        const changes: [string, unknown][] = [];
        const { rerender } = render(<RasterSettingsEditor settings={{ source: "copernicus-dem" }} onChange={(k, v) => changes.push([k, v])} />);
        expect(screen.queryByLabelText("Address")).toBeNull();
        expect(screen.getByText(/model of the surface/)).toBeTruthy();
        fireEvent.change(screen.getByLabelText("Source"), { target: { value: "ign-mdt" } });
        expect(changes).toContainEqual(["source", "ign-mdt"]);
        expect(changes).toContainEqual(["resolutionM", 5]);
        rerender(<RasterSettingsEditor settings={{ source: "url" }} onChange={() => {}} />);
        expect(screen.getByLabelText("Address")).toBeTruthy();
    });
});

describe("Weather node, GloFAS", () => {
    it("takes no variables and checks its days", () => {
        expect(weatherProblems({ source: "glofas", variables: [] })).toEqual([]);
        expect(weatherProblems({ source: "glofas", forecastDays: 300 })[0]).toMatch(/210 days/);
    });
});
