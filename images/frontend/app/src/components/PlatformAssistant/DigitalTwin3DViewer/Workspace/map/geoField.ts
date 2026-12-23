// A field of a geo set drawn on the map: its values as a picture (an image source of MapLibre over the corners of its
// grid; at the scale of a site the grid in longitude and latitude or UTM goes on Web Mercator by its corners), coloured by
// a scale, interpolated between the centres of the cells; and its isolines as GeoJSON lines with their values.
import type { Feature, FeatureCollection, LineString } from "geojson";
import type { MapColormap } from "./mapPanel";
import { GeoGrid, bilinear, gridProjection } from "./geoSets";

type Rgba = [number, number, number, number];
const hex = (h: string, alpha = 255): Rgba => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), alpha];

// the colour scales (low → high), as stops at even steps
export const COLORMAPS: Record<MapColormap, Rgba[]> = {
    turbo: ["#30123b", "#4145ab", "#4675ed", "#39a2fc", "#1bcfd4", "#24eca6", "#61fc6c", "#a4fc3b", "#d1e834", "#f3c63a", "#fe9b2d", "#f36315", "#d93806", "#b11901", "#7a0403"].map((c) => hex(c)),
    viridis: ["#440154", "#482878", "#3e4989", "#31688e", "#26828e", "#1f9e89", "#35b779", "#6ece58", "#b5de2b", "#fde725"].map((c) => hex(c)),
    magma: ["#000004", "#1c1044", "#4f127b", "#812581", "#b5367a", "#e55964", "#fb8761", "#fec287", "#fcfdbf"].map((c) => hex(c)),
    coolwarm: ["#3b4cc0", "#6f92f3", "#aac7fd", "#dddddd", "#f7b89c", "#e7745b", "#b40426"].map((c) => hex(c)),
    blues: ["#f7fbff", "#deebf7", "#c6dbef", "#9ecae1", "#6baed6", "#4292c6", "#2171b5", "#08519c", "#08306b"].map((c) => hex(c)),
    // rain: nothing at the bottom of the scale, then light blue to purple and red
    rain: [hex("#a0d2ff", 0), hex("#a0d2ff"), hex("#4a90e2"), hex("#1c5fd1"), hex("#7b3fe4"), hex("#d23ad8"), hex("#ff3b3b")],
    // comfort: five classes from 1 to 5 (the comfort of the wind around buildings: sitting, standing, strolling, walking,
    // uncomfortable; A to E of NEN 8100), with min 1 and max 5 each class is a stop
    comfort: ["#2b83ba", "#7fc97f", "#ffd84d", "#fd8d3c", "#d7191c"].map((c) => hex(c)),
};

export const colorAt = (colormap: MapColormap, t: number): Rgba => {
    const stops = COLORMAPS[colormap];
    const x = Math.min(Math.max(t, 0), 1) * (stops.length - 1);
    const i = Math.min(Math.floor(x), stops.length - 2);
    const f = x - i;
    return stops[i].map((c, k) => Math.round(c + (stops[i + 1][k] - c) * f)) as Rgba;
};

// the scale as a CSS gradient (the legend)
export const colormapGradient = (colormap: MapColormap): string =>
    `linear-gradient(to right, ${COLORMAPS[colormap].map((c, i, all) => `rgba(${c[0]},${c[1]},${c[2]},${(c[3] / 255).toFixed(2)}) ${((i * 100) / (all.length - 1)).toFixed(1)}%`).join(", ")})`;

// the size of the picture of a grid: some 512 pixels on its longer side, at most 16 a cell
export const pictureSize = (grid: GeoGrid): [number, number] => {
    const k = Math.min(16, Math.max(1, Math.floor(512 / Math.max(grid.nx, grid.ny))));
    return [grid.nx * k, grid.ny * k];
};

// The pixels (RGBA, the first row the northern one) of a field: its values interpolated between the centres of the
// cells and coloured from min to max; transparent where it has none
export const fieldPixels = (grid: GeoGrid, values: ArrayLike<number>, [min, max]: [number, number], colormap: MapColormap, [width, height] = pictureSize(grid)): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(width * height * 4);
    const span = max - min || 1;
    for (let py = 0; py < height; py++) {
        const fj = grid.ny - 0.5 - ((py + 0.5) / height) * grid.ny;
        for (let px = 0; px < width; px++) {
            const fi = ((px + 0.5) / width) * grid.nx - 0.5;
            const v = bilinear(grid, values, fi, fj);
            if (!Number.isFinite(v)) continue;
            const c = colorAt(colormap, (v - min) / span);
            out.set(c, (py * width + px) * 4);
        }
    }
    return out;
};

// the picture as a PNG data URL; null where there is no canvas (the tests)
export const fieldImageUrl = (grid: GeoGrid, values: ArrayLike<number>, range: [number, number], colormap: MapColormap): string | null => {
    const [width, height] = pictureSize(grid);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    let context: CanvasRenderingContext2D | null = null;
    try {
        context = canvas.getContext("2d");
    } catch {
        return null;
    }
    if (!context) return null;
    const image = context.createImageData(width, height);
    image.data.set(fieldPixels(grid, values, range, colormap, [width, height]));
    context.putImageData(image, 0, 0);
    return canvas.toDataURL("image/png");
};

// a transparent picture, for an image source without a field yet
export const EMPTY_IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

// round levels between min and max, about n of them
export const niceLevels = (min: number, max: number, n: number): number[] => {
    if (!(max > min) || n < 1) return [];
    const raw = (max - min) / n;
    const power = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? 10 * power;
    const levels: number[] = [];
    for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9 && levels.length < 100; v += step) {
        const level = Number(v.toPrecision(12));
        if (level > min && level < max) levels.push(level);
    }
    return levels;
};

const levelText = (level: number, units?: string) => `${Number(level.toPrecision(6))}${units ? ` ${units}` : ""}`;

// The isolines of a field at some levels (marching squares between the centres of the cells, the segments joined into
// lines), in longitude and latitude, each with its level and text
export const contourLines = (grid: GeoGrid, values: ArrayLike<number>, levels: number[], units?: string): FeatureCollection<LineString> => {
    const { to } = gridProjection(grid);
    const features: Feature<LineString>[] = [];
    const at = (i: number, j: number) => values[j * grid.nx + i];
    for (const level of levels) {
        const segments: [number, number][][] = [];
        for (let j = 0; j + 1 < grid.ny; j++) {
            for (let i = 0; i + 1 < grid.nx; i++) {
                const v = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
                if (!v.every(Number.isFinite)) continue;
                const corner: [number, number][] = [
                    [i, j],
                    [i + 1, j],
                    [i + 1, j + 1],
                    [i, j + 1],
                ];
                const cross: [number, number][] = [];
                for (let s = 0; s < 4; s++) {
                    const [a, b] = [v[s], v[(s + 1) % 4]];
                    if (a < level === b < level) continue;
                    const t = (level - a) / (b - a);
                    const [ca, cb] = [corner[s], corner[(s + 1) % 4]];
                    cross.push([ca[0] + t * (cb[0] - ca[0]), ca[1] + t * (cb[1] - ca[1])]);
                }
                if (cross.length === 2) segments.push([cross[0], cross[1]]);
                else if (cross.length === 4) {
                    // a saddle: the centre decides
                    const joined = (v[0] + v[1] + v[2] + v[3]) / 4 < level === v[0] < level;
                    if (joined) segments.push([cross[0], cross[1]], [cross[2], cross[3]]);
                    else segments.push([cross[0], cross[3]], [cross[1], cross[2]]);
                }
            }
        }
        for (const line of joinSegments(segments)) {
            const coordinates = line.map(([fi, fj]) => to(grid.origin[0] + fi * grid.dx, grid.origin[1] + fj * grid.dy));
            features.push({ type: "Feature", properties: { level, text: levelText(level, units) }, geometry: { type: "LineString", coordinates } });
        }
    }
    return { type: "FeatureCollection", features };
};

// the segments joined by their ends into lines
export const joinSegments = (segments: [number, number][][]): [number, number][][] => {
    const key = (p: [number, number]) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
    const ends = new Map<string, number[]>();
    segments.forEach((s, i) => {
        for (const p of s) {
            const k = key(p);
            ends.set(k, [...(ends.get(k) ?? []), i]);
        }
    });
    const used = new Uint8Array(segments.length);
    const lines: [number, number][][] = [];
    const next = (p: [number, number]): [number, number] | null => {
        for (const i of ends.get(key(p)) ?? []) {
            if (used[i]) continue;
            used[i] = 1;
            const [a, b] = segments[i];
            return key(a) === key(p) ? b : a;
        }
        return null;
    };
    segments.forEach((s, i) => {
        if (used[i]) return;
        used[i] = 1;
        const line = [s[0], s[1]];
        for (let p = next(line[line.length - 1]); p; p = next(line[line.length - 1])) line.push(p);
        for (let p = next(line[0]); p; p = next(line[0])) line.unshift(p);
        lines.push(line);
    });
    return lines;
};
