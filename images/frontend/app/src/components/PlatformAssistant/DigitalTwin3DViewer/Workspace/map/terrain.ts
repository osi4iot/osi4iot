// The relief of a Map panel (docs/mapas.md §6, M4): a geo set of the slide with the elevation (the Raster node: the MDT
// of the IGN, Copernicus DEM, an own LiDAR) made into the tiles of a raster-dem source of MapLibre, in the browser:
// the protocol osi4iot-dem:// samples the grid (bilinear) at each pixel of a tile and encodes it as Terrarium
// (elevation + 32768 = R·256 + G + B/256). Outside the grid, the value of its nearest edge.
import { bilinear, gridProjection, type GeoGrid } from "./geoSets";

export const DEM_PROTOCOL = "osi4iot-dem";
export const DEM_TILE = 256;

interface DemEntry {
    grid: GeoGrid;
    values: Float32Array;
}

const entries = new Map<string, DemEntry>();

// registers the values of a grid under a key (its set and version): its tiles are DEM_PROTOCOL://key/{z}/{x}/{y}
export const registerDem = (key: string, grid: GeoGrid, values: Float32Array): string => {
    // the cells without a value: the lowest of the others (a hole is not a pit of -32768 m)
    let lowest = Infinity;
    for (const v of values) if (Number.isFinite(v) && v < lowest) lowest = v;
    const filled = values.some((v) => !Number.isFinite(v)) ? Float32Array.from(values, (v) => (Number.isFinite(v) ? v : Number.isFinite(lowest) ? lowest : 0)) : values;
    entries.set(key, { grid, values: filled });
    return `${DEM_PROTOCOL}://${encodeURIComponent(key)}/{z}/{x}/{y}`;
};

export const forgetDem = (key: string) => entries.delete(key);

// the zoom whose pixels are about the size of the cells (for the source's maxzoom: MapLibre enlarges beyond it)
export const demMaxZoom = (grid: GeoGrid, lat: number): number => {
    const metres = grid.crs === "EPSG:4326" ? grid.dy * 111_195 : grid.dy;
    const z = Math.log2((156_543.03 * Math.cos((lat * Math.PI) / 180)) / Math.max(metres, 0.1) / (DEM_TILE / 256));
    return Math.max(0, Math.min(17, Math.ceil(z)));
};

// the longitude and latitude of a pixel of a tile (its centre)
const lonLatOf = (z: number, x: number, y: number, px: number, py: number): [number, number] => {
    const n = 2 ** z;
    const fx = (x + (px + 0.5) / DEM_TILE) / n;
    const fy = (y + (py + 0.5) / DEM_TILE) / n;
    const lon = fx * 360 - 180;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * fy))) * 180) / Math.PI;
    return [lon, lat];
};

// the RGBA pixels of a tile in Terrarium
export const terrariumPixels = (entry: DemEntry, z: number, x: number, y: number): Uint8ClampedArray<ArrayBuffer> => {
    const { grid, values } = entry;
    const project = gridProjection(grid);
    const out = new Uint8ClampedArray(new ArrayBuffer(DEM_TILE * DEM_TILE * 4));
    for (let py = 0; py < DEM_TILE; py++) {
        for (let px = 0; px < DEM_TILE; px++) {
            const [lon, lat] = lonLatOf(z, x, y, px, py);
            const [gx, gy] = project.from(lon, lat);
            const fi = Math.min(Math.max((gx - grid.origin[0]) / grid.dx, 0), grid.nx - 1);
            const fj = Math.min(Math.max((gy - grid.origin[1]) / grid.dy, 0), grid.ny - 1);
            const v = bilinear(grid, values, fi, fj);
            const code = Math.round(((Number.isFinite(v) ? v : 0) + 32768) * 256);
            const at = (py * DEM_TILE + px) * 4;
            out[at] = Math.floor(code / 65536) & 255;
            out[at + 1] = Math.floor(code / 256) & 255;
            out[at + 2] = code & 255;
            out[at + 3] = 255;
        }
    }
    return out;
};

// the elevation of a pixel of Terrarium
export const terrariumValue = (r: number, g: number, b: number) => r * 256 + g + b / 256 - 32768;

// the protocol of MapLibre: a PNG of the tile
export const demProtocol = async (params: { url: string }): Promise<{ data: ArrayBuffer }> => {
    const match = /^osi4iot-dem:\/\/([^/]+)\/(\d+)\/(\d+)\/(\d+)$/.exec(params.url);
    const entry = match && entries.get(decodeURIComponent(match[1]));
    if (!match || !entry) throw new Error(`no terrain for ${params.url}`);
    const pixels = terrariumPixels(entry, Number(match[2]), Number(match[3]), Number(match[4]));
    const canvas = new OffscreenCanvas(DEM_TILE, DEM_TILE);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no canvas for the terrain");
    context.putImageData(new ImageData(pixels, DEM_TILE, DEM_TILE), 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return { data: await blob.arrayBuffer() };
};

export interface DemSource {
    key: string;
    tiles: string;
    maxzoom: number;
}

// the style with the relief: its sources (one for the terrain, another for the shading, as MapLibre asks), the terrain
// and the shading over the base map
export const withTerrain = (
    style: import("maplibre-gl").StyleSpecification,
    dem: DemSource,
    terrain: { exaggeration: number; hillshade?: boolean },
    theme: "light" | "dark",
): import("maplibre-gl").StyleSpecification => {
    const source = { type: "raster-dem" as const, tiles: [dem.tiles], tileSize: DEM_TILE, maxzoom: dem.maxzoom, encoding: "terrarium" as const };
    const out: import("maplibre-gl").StyleSpecification = {
        ...style,
        sources: { ...style.sources, "terrain-dem": source },
        terrain: { source: "terrain-dem", exaggeration: terrain.exaggeration },
    };
    if (terrain.hillshade) {
        out.sources = { ...out.sources, "terrain-shade": { ...source } };
        out.layers = [
            ...style.layers,
            {
                id: "terrain-hillshade",
                type: "hillshade",
                source: "terrain-shade",
                paint: {
                    "hillshade-exaggeration": 0.6,
                    "hillshade-shadow-color": theme === "dark" ? "#000000" : "#473b24",
                    "hillshade-highlight-color": theme === "dark" ? "#3a3f45" : "#ffffff",
                },
            },
        ];
    }
    return out;
};
