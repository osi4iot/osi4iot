import { describe, expect, it } from "vitest";
import { demMaxZoom, registerDem, terrariumPixels, terrariumValue, withTerrain } from "./terrain";
import { RASTER_PRESETS, defaultMap, rasterUrlProblem, sanitizeMap } from "./mapPanel";
import type { GeoGrid } from "./geoSets";
import type { StyleSpecification } from "maplibre-gl";

// a terrain of 5 m in UTM 30N around Valencia: the elevation grows 1 m a cell to the east, with a hole
const grid: GeoGrid = { crs: "EPSG:32630", origin: [725000, 4372000], dx: 5, dy: 5, nx: 100, ny: 100 };
const values = Float32Array.from({ length: 100 * 100 }, (_, k) => (k === 5050 ? NaN : 10 + (k % 100)));

// the tile of zoom z that holds a point
const tileOf = (lon: number, lat: number, z: number) => {
    const n = 2 ** z;
    const x = Math.floor(((lon + 180) / 360) * n);
    const r = (lat * Math.PI) / 180;
    const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
    return [x, y];
};

describe("the relief of a Map panel", () => {
    it("encodes the grid as Terrarium, flat beyond its edges", () => {
        const url = registerDem("set/v1|elevation", grid, values);
        expect(url).toBe("osi4iot-dem://set%2Fv1%7Celevation/{z}/{x}/{y}");
        const [x, y] = tileOf(-0.3753, 39.4755, 16);
        const pixels = terrariumPixels({ grid, values }, 16, x, y);
        const elevations: number[] = [];
        for (let k = 0; k < pixels.length; k += 4) elevations.push(terrariumValue(pixels[k], pixels[k + 1], pixels[k + 2]));
        expect(Math.min(...elevations)).toBeGreaterThanOrEqual(10 - 0.01);
        expect(Math.max(...elevations)).toBeLessThanOrEqual(109 + 0.01);
        // it grows to the east along a row of the tile
        const row = elevations.slice(128 * 256, 129 * 256);
        expect(row[255]).toBeGreaterThan(row[0]);
        // a tile far away: the value of the nearest edge, not 0
        const far = terrariumPixels({ grid, values }, 10, 0, 0);
        expect(terrariumValue(far[0], far[1], far[2])).toBeGreaterThanOrEqual(10 - 0.01);
        expect(terrariumValue(128, 0, 0)).toBe(0);
    });

    it("chooses the zoom of its cells and adds its sources, terrain and shading", () => {
        expect(demMaxZoom(grid, 39.47)).toBe(15);
        expect(demMaxZoom({ ...grid, crs: "EPSG:4326", dy: 0.01 }, 39.47)).toBe(7);
        const base: StyleSpecification = { version: 8, sources: {}, layers: [{ id: "bg", type: "background" }] };
        const dem = { key: "k", tiles: "osi4iot-dem://k/{z}/{x}/{y}", maxzoom: 15 };
        const flat = withTerrain(base, dem, { exaggeration: 1.5 }, "light");
        expect(flat.terrain).toEqual({ source: "terrain-dem", exaggeration: 1.5 });
        expect(flat.layers).toHaveLength(1);
        const shaded = withTerrain(base, dem, { exaggeration: 1, hillshade: true }, "dark");
        expect(shaded.layers.map((l) => l.id)).toEqual(["bg", "terrain-hillshade"]);
        expect(Object.keys(shaded.sources)).toEqual(["terrain-dem", "terrain-shade"]);
    });

    it("keeps the terrain of a saved map, within its limits", () => {
        const map = sanitizeMap({ ...defaultMap(), terrain: { set: "terrain", variable: "elevation", exaggeration: 50, hillshade: true } })!;
        expect(map.terrain).toEqual({ set: "terrain", variable: "elevation", exaggeration: 1, hillshade: true });
        expect(sanitizeMap({ ...defaultMap(), terrain: { set: "../x", variable: "elevation", exaggeration: 1 } })!.terrain).toBeUndefined();
    });

    it("offers services of tiles whose addresses the layer takes", () => {
        for (const p of RASTER_PRESETS) expect(rasterUrlProblem(p.url)).toBeFalsy();
    });
});
