import { describe, expect, it, vi } from "vitest";
import { fromUtm, parseCrs, toUtm, utmZone } from "./utm";
import { GeoGrid, GeoManifest, GeoSetAccess, bilinear, indexOf, liveIndex, nearestTime, newGeoSetOf, rangeOf, readGeoTime, timelineOf } from "./geoSets";
import { colorAt, contourLines, fieldPixels, niceLevels, pictureSize } from "./geoField";
import { ParticleOverlay, ScreenLattice, maxSpeed, stepParticle } from "./particles";
import { fieldShown, geoLayersOf, magnitude, scaleOf } from "./geoLayers";
import { MapFieldLayer, defaultMap } from "./mapPanel";

// a 4 × 3 grid of degrees from -0.4, 39.4 (the centre of the SW cell), 0.01° a cell
const grid: GeoGrid = { crs: "EPSG:4326", origin: [-0.4, 39.4], dx: 0.01, dy: 0.01, nx: 4, ny: 3 };
// the value grows to the east: i + 10 j
const ramp = Float32Array.from({ length: 12 }, (_, k) => (k % 4) + 10 * Math.floor(k / 4));

const manifest = (name: string, times: string[], extra: Partial<GeoManifest> = {}): GeoManifest => ({
    format: "osi4iot-geo",
    version: 1,
    name,
    grid,
    bounds: [-0.405, 39.395, -0.365, 39.425],
    corners: [
        [-0.405, 39.425],
        [-0.365, 39.425],
        [-0.365, 39.395],
        [-0.405, 39.395],
    ],
    times,
    variables: [
        { name: "t2m", units: "°C", kind: "scalar" },
        { name: "wind", units: "m/s", kind: "vector", components: ["u", "v"] },
    ],
    path: "set_0123456789abcdef",
    files: [
        { times: [0, 1], file: "steps_0000-0001.parquet", bytes: 1000 },
        { times: [2, 2], file: "steps_0002-0002.parquet", bytes: 500 },
    ],
    ranges: { t2m: [0, 23], "wind.u": [-3, 4], "wind.v": [-3, 0] },
    ...extra,
});
const times = ["2026-12-22T06:00:00Z", "2026-12-22T07:00:00Z", "2026-12-22T08:00:00Z"];
const access: GeoSetAccess = {
    manifest: manifest("weather", times),
    urls: { "steps_0000-0001.parquet": "https://bucket/a?sig", "steps_0002-0002.parquet": "https://bucket/b?sig" },
};

describe("UTM", () => {
    it("goes there and back, and knows the zones", () => {
        expect(utmZone(-3.7)).toBe(30);
        expect(utmZone(2.2)).toBe(31);
        // the Puerta del Sol of Madrid: 440 300, 4 474 260 (ETRS89 / UTM 30N), within a few metres
        const [x, y] = toUtm(-3.70379, 40.41678, 30, false);
        expect(Math.abs(x - 440296)).toBeLessThan(10);
        expect(Math.abs(y - 4474254)).toBeLessThan(10);
        const [lon, lat] = fromUtm(x, y, 30, false);
        expect(lon).toBeCloseTo(-3.70379, 7);
        expect(lat).toBeCloseTo(40.41678, 7);
        const [sx, sy] = toUtm(-58.38, -34.6, 21, true);
        expect(fromUtm(sx, sy, 21, true)[1]).toBeCloseTo(-34.6, 7);
        expect(parseCrs("EPSG:4326")).toEqual({ utm: false });
        expect(parseCrs("EPSG:32630")).toEqual({ utm: true, zone: 30, south: false });
        expect(parseCrs("EPSG:32721")).toEqual({ utm: true, zone: 21, south: true });
        expect(parseCrs("EPSG:25830")).toEqual({ utm: true, zone: 30, south: false });
        expect(parseCrs("EPSG:3857")).toBeNull();
    });
});

describe("geo sets", () => {
    it("reads the notices of the pipelines", () => {
        expect(newGeoSetOf('{"newGeoSet": {"slide": "site", "name": "weather", "version": "0123456789abcdef"}}')).toEqual({
            slide: "site",
            name: "weather",
            version: "0123456789abcdef",
        });
        expect(newGeoSetOf('{"newGeoSet": {"slide": "site", "name": "weather", "removed": true}}')).toEqual({ slide: "site", name: "weather", removed: true });
        expect(newGeoSetOf('{"newGeoSet": {"slide": "site", "name": "../x", "version": "0123456789abcdef"}}')).toBeNull();
        expect(newGeoSetOf('{"newGeoSet": {"slide": "site", "name": "w"}}')).toBeNull();
        expect(newGeoSetOf('{"newSlideModel": {}}')).toBeNull();
        expect(newGeoSetOf('{"newGeoSet": ')).toBeNull();
    });

    it("reads the rows of a time from its file, once", async () => {
        const read = vi.fn(async (request: { columns: string[]; rows: [number, number] }) =>
            Object.fromEntries(request.columns.map((c) => [c, Array.from({ length: request.rows[1] - request.rows[0] }, (_, k) => (k === 0 ? null : request.rows[0] + k))])),
        );
        const wind = access.manifest.variables[1];
        const [u, v] = await readGeoTime(access, wind, 1, read);
        expect(read).toHaveBeenCalledWith(
            expect.objectContaining({ url: "https://bucket/a?sig", bytes: 1000, columns: ["wind.u", "wind.v"], rows: [12, 24] }),
        );
        expect(Number.isNaN(u[0])).toBe(true);
        expect(u[1]).toBe(13);
        expect(v.length).toBe(12);
        await readGeoTime(access, wind, 1, read);
        expect(read).toHaveBeenCalledTimes(1);
        await readGeoTime(access, access.manifest.variables[0], 2, read);
        expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ url: "https://bucket/b?sig", columns: ["t2m"], rows: [0, 12] }));
        await expect(readGeoTime(access, wind, 7, read)).rejects.toThrow(/no time 7/);
    });

    it("finds a point in the grid and interpolates", () => {
        const at = indexOf(grid, -0.385, 39.41)!;
        expect(at[0]).toBeCloseTo(1.5, 6);
        expect(at[1]).toBeCloseTo(1, 6);
        expect(bilinear(grid, ramp, at[0], at[1])).toBeCloseTo(11.5, 4);
        expect(indexOf(grid, -0.5, 39.41)).toBeNull();
        const holed = Float32Array.from(ramp);
        holed[5] = NaN;
        expect(Number.isNaN(bilinear(grid, holed, 1.5, 1))).toBe(true);
        // a UTM grid: its point in metres
        const utm: GeoGrid = { crs: "EPSG:32630", origin: [440000, 4474000], dx: 100, dy: 100, nx: 10, ny: 10 };
        const [fi, fj] = indexOf(utm, -3.70379, 40.41678)!;
        expect(fi).toBeCloseTo(2.96, 1);
        expect(fj).toBeCloseTo(2.54, 1);
    });

    it("puts the times of the sets in one line, and follows the clock", () => {
        const other = manifest("rain", ["2026-12-22T07:00:00Z", "2026-12-22T07:30:00Z"]);
        const line = timelineOf([access.manifest, other]);
        expect(line.map((t) => new Date(t).toISOString().slice(11, 16))).toEqual(["06:00", "07:00", "07:30", "08:00"]);
        expect(liveIndex(line, Date.parse("2026-12-22T07:45:00Z"))).toBe(2);
        expect(liveIndex(line, Date.parse("2026-12-21T00:00:00Z"))).toBe(0);
        expect(nearestTime(access.manifest, Date.parse("2026-12-22T07:20:00Z"))).toBe(1);
        expect(rangeOf(access.manifest, access.manifest.variables[0])).toEqual([0, 23]);
        expect(rangeOf(access.manifest, access.manifest.variables[1])).toEqual([0, 5]);
    });
});

describe("fields", () => {
    it("colours the cells, north at the top", () => {
        expect(pictureSize(grid)).toEqual([64, 48]);
        const pixels = fieldPixels(grid, ramp, [0, 23], "viridis", [4, 3]);
        // the first row of the picture is the north row of the grid (j = 2), the largest values
        expect(Array.from(pixels.slice(0, 4))).toEqual([...colorAt("viridis", 20 / 23)]);
        expect(Array.from(pixels.slice(8 * 4, 8 * 4 + 4))).toEqual([...colorAt("viridis", 0)]);
        // no value: transparent; rain: transparent at its bottom
        const holed = Float32Array.from(ramp);
        holed[0] = NaN;
        expect(fieldPixels(grid, holed, [0, 23], "turbo", [4, 3])[8 * 4 + 3]).toBe(0);
        expect(colorAt("rain", 0)[3]).toBe(0);
    });

    it("draws isolines at round levels", () => {
        expect(niceLevels(0, 23, 10)).toEqual([2.5, 5, 7.5, 10, 12.5, 15, 17.5, 20, 22.5]);
        expect(niceLevels(3, 3, 10)).toEqual([]);
        // a field that grows only to the east: the value 1.5 crosses each row between i = 1 and 2, one line from south to north
        const east = Float32Array.from({ length: 12 }, (_, k) => k % 4);
        const lines = contourLines(grid, east, [1.5], "°C");
        expect(lines.features).toHaveLength(1);
        expect(lines.features[0].properties).toEqual({ level: 1.5, text: "1.5 °C" });
        const lons = lines.features[0].geometry.coordinates.map(([lon]) => lon);
        lons.forEach((lon) => expect(lon).toBeCloseTo(-0.385, 6));
        expect(lines.features[0].geometry.coordinates).toHaveLength(3);
    });

    it("moves the particles with the vectors", () => {
        const u = new Float32Array(12).fill(2);
        const v = new Float32Array(12).fill(-1);
        const field = { grid, u, v };
        expect(maxSpeed(field)).toBeCloseTo(Math.sqrt(5), 6);
        const p = { i: 1, j: 1, age: 0 };
        expect(stepParticle(p, field, 0.1)).toBe(true);
        expect(p).toEqual({ i: 1.2, j: 0.9, age: 1 });
        // it leaves the grid
        const edge = { i: 2.95, j: 1, age: 0 };
        expect(stepParticle(edge, field, 0.1)).toBe(false);
        // old
        expect(stepParticle({ i: 1, j: 1, age: 99 }, field, 0.1)).toBe(false);
    });

    it("joins each layer to its set, and gives its scale", () => {
        const field: MapFieldLayer = { id: "f", type: "field", set: "weather", variable: "wind", colormap: "turbo", opacity: 0.7, contours: true, contourLevels: 5 };
        const options = {
            ...defaultMap("valencia"),
            layers: [
                field,
                { id: "v", type: "vectors" as const, set: "weather", variable: "t2m", color: "#fff", opacity: 1, particles: 500, speed: 1 },
                { id: "w", type: "vectors" as const, set: "weather", variable: "wind", color: "#fff", opacity: 1, particles: 500, speed: 1 },
                { ...field, id: "g", set: "gone" },
            ],
        };
        // a vectors layer of a scalar, and a set that is not there, are left out
        expect(geoLayersOf(options, [access]).map((g) => g.layer.id)).toEqual(["f", "w"]);
        expect(scaleOf(field, access, access.manifest.variables[1])).toEqual([0, 5]);
        expect(scaleOf({ ...field, min: -1, max: 1 }, access, access.manifest.variables[1])).toEqual([-1, 1]);
        expect(Array.from(magnitude([Float32Array.of(3), Float32Array.of(4)]))).toEqual([5]);
        // jsdom has no canvas: the picture is the empty one, the isolines are there
        const shown = fieldShown(grid, [ramp], { ...field, variable: "t2m" }, [0, 23]);
        expect(shown.contours.features.length).toBeGreaterThan(0);
        expect(shown.image).toMatch(/^data:image\/png/);
    });
});

describe("the lattice of the particles", () => {
    // a view in perspective: the farther, the smaller
    const project = (i: number, j: number) => ({ x: 400 + (i * 30) / (1 + j / 200), y: 300 - (j * 20) / (1 + j / 200) });

    it("puts the points between its nodes, each projected once", () => {
        for (const cell of [25, 50]) {
            let calls = 0;
            const lattice = new ScreenLattice(cell, (i, j) => {
                calls++;
                return project(i, j);
            });
            for (let k = 0; k < 500; k++) {
                const [i, j] = [(k % 25) / 7, (k % 20) / 5];
                const at = lattice.at(i, j)!;
                expect(Math.hypot(at[0] - project(i, j).x, at[1] - project(i, j).y), String(cell)).toBeLessThan(0.2);
            }
            expect(calls).toBeLessThan(250);
        }
    });

    it("leaves for the next frames what does not fit in the time of one", () => {
        let now = 0;
        const lattice = new ScreenLattice(
            16,
            (i, j) => {
                now += 1;
                return project(i, j);
            },
            () => now,
        );
        lattice.begin(5);
        const first = Array.from({ length: 10 }, (_, k) => lattice.at(3 * k, 0)).filter(Boolean).length;
        expect(first).toBe(1);
        lattice.begin(100);
        expect(lattice.at(27, 0)).not.toBeNull();
    });

    it("draws nothing while it is paused", () => {
        const frames = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(7);
        const cancel = vi.spyOn(window, "cancelAnimationFrame").mockReturnValue();
        const map = { on: () => {}, off: () => {}, project: () => ({ x: 0, y: 0 }) } as never;
        const canvas = { getContext: () => null } as unknown as HTMLCanvasElement;
        const overlay = new ParticleOverlay(map, canvas, { color: "#fff", opacity: 1, count: 10, speed: 1 });
        const grid = { crs: "EPSG:4326", origin: [0, 0] as [number, number], dx: 1, dy: 1, nx: 3, ny: 3 };
        overlay.setPaused(true);
        overlay.setField({ grid, u: new Float32Array(9).fill(1), v: new Float32Array(9).fill(1) });
        expect(frames).not.toHaveBeenCalled();
        overlay.setPaused(false);
        expect(frames).toHaveBeenCalledTimes(1);
        overlay.setPaused(true);
        expect(cancel).toHaveBeenCalledWith(7);
        overlay.remove();
        frames.mockRestore();
        cancel.mockRestore();
    });
});
