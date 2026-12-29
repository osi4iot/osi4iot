// A Map panel (docs/mapas.md, §6): a base map of the account (a PMTiles archive in the bucket, Account admin → Maps) and
// over it layers, from bottom to top:
//   - assets: the assets of the digital twin, or of its group (its root assets), where they are; or the subassets of the
//     digital twin's asset (a fleet, docs/grafo_assets.md), live, with a legend of their folders and their trail
//   - points: points of a message ({{topicRef}}: a list of items with their longitude, latitude and a value), as they
//     arrive, coloured by their value when a scale is given
//   - geojson: polygons, lines and points, written in the panel or carried by a message
//   - raster: tiles of a service (XYZ or WMS: an orthophoto, the flood zones, the radar…)
//   - field: a variable of a geo set of the slide (a forecast, a simulation) as colours, with isolines
//   - vectors: a vector variable of a geo set (the wind) as moving particles
//   - flood: the water of a flood simulated by fem_runner (the geo sets <set> and <set>_max of the FEM Runner node of
//     type flood) or a map of depths: the depth, the greatest depth or the arrival of the water, in blues
// The fields, vectors and floods follow the time of the panel's bar (live: the time nearest to now).
// admin_api checks the same in viewerLayoutValidation.ts (validateMap).
import type { FeatureCollection, Geometry, Feature } from "geojson";

export const MAP_THEMES = ["light", "dark"] as const;
export type MapTheme = (typeof MAP_THEMES)[number];
export const MAP_LAYER_TYPES = ["assets", "points", "geojson", "raster", "field", "vectors", "radar", "flood"] as const;
export type MapLayerType = (typeof MAP_LAYER_TYPES)[number];
export const MAP_LAYER_LABELS: Record<MapLayerType, string> = {
    assets: "Assets",
    points: "Points of a message",
    geojson: "GeoJSON",
    raster: "Tiles of a service (XYZ, WMS)",
    field: "Field of a geo set",
    vectors: "Vectors of a geo set (particles)",
    radar: "Weather radar (RainViewer)",
    flood: "Flood (a simulation or a map of depths)",
};
export const MAP_COLORMAPS = ["turbo", "viridis", "magma", "coolwarm", "blues", "rain", "comfort"] as const;
export type MapColormap = (typeof MAP_COLORMAPS)[number];
export const MAP_TIME_FOLLOW = ["live", "bar"] as const;
export type MapTimeFollow = (typeof MAP_TIME_FOLLOW)[number];
const GEO_SET = /^[A-Za-z0-9_-]{1,40}$/;
const GEO_VARIABLE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

export const MAP_MAX_LAYERS = 20;
export const MAP_GEOJSON_MAX_LENGTH = 500_000;
export const MAP_TEXT_MAX = 80;
export const MAP_URL_MAX = 2000;
export const MAP_ZOOM: [number, number] = [0, 22];
export const MAP_PITCH_MAX = 85;
const LAYER_ID = /^[A-Za-z0-9_-]{1,40}$/;
export const BASE_MAP_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const TOPIC_REF = /^[A-Za-z0-9_.-]{1,60}$/;
// a dotted path in a message ("" is the message itself): stations.0.value
export const MAP_PATH = /^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
// tiles of a service: https, with {z}/{x}/{y} (XYZ) or {bbox-epsg-3857} (WMS)
export const RASTER_URL = /^https:\/\/[^\s"'<>]+$/;
export const rasterUrlProblem = (url: string): string | null =>
    !RASTER_URL.test(url) || url.length > MAP_URL_MAX
        ? "The address of the tiles must begin with https:// (at most 2000 characters)"
        : !/\{z\}/.test(url) && !/\{bbox-epsg-3857\}/.test(url)
          ? "The address needs {z}, {x} and {y} (XYZ tiles) or {bbox-epsg-3857} (a WMS GetMap)"
          : null;

export interface MapView {
    center: [number, number]; // longitude, latitude
    zoom: number;
    bearing: number;
    pitch: number;
}

interface MapLayerBase {
    id: string;
    title?: string;
    hidden?: boolean;
}
export interface MapAssetsLayer extends MapLayerBase {
    type: "assets";
    // the digital twin's asset, every root asset of its group, or the subassets of the digital twin's asset (live)
    scope: "twin" | "group" | "subassets";
    color: string;
    // the subassets: the hours of route drawn behind each one (none: no trail)
    trailHours?: number;
}
export interface MapPointsLayer extends MapLayerBase {
    type: "points";
    topicRef: string;
    // where the items are in the message ("" or none: the message is one item)
    path?: string;
    // the fields of each item
    lon: string;
    lat: string;
    value?: string;
    label?: string;
    units?: string;
    color: string;
    // a scale of colours for the value (none: every point of color)
    min?: number;
    max?: number;
}
export interface MapGeoJsonLayer extends MapLayerBase {
    type: "geojson";
    // written in the panel (GeoJSON text) or carried by a message
    geojson?: string;
    topicRef?: string;
    path?: string;
    color: string;
    opacity: number;
    // a property of the features shown as their label
    label?: string;
}
export interface MapRasterLayer extends MapLayerBase {
    type: "raster";
    url: string;
    tileSize: 256 | 512;
    opacity: number;
    attribution?: string;
}
export interface MapFieldLayer extends MapLayerBase {
    type: "field";
    // a geo set of the slide and one of its variables (a vector: its speed)
    set: string;
    variable: string;
    colormap: MapColormap;
    opacity: number;
    // the scale (none: the range of the set)
    min?: number;
    max?: number;
    // isolines, about this many levels
    contours?: boolean;
    contourLevels?: number;
    units?: string;
    // not saved: the values below it are not drawn (a flood layer, floodAsField)
    below?: number;
}
export interface MapVectorsLayer extends MapLayerBase {
    type: "vectors";
    set: string;
    variable: string;
    color: string;
    opacity: number;
    // coloured by the speed, with this scale from min to max (none: the range of the set); without it, all of color
    colormap?: MapColormap;
    min?: number;
    max?: number;
    // how many particles, and how fast they go (1: the fastest crosses a cell in some 20 frames)
    particles: number;
    speed: number;
}
export interface MapRadarLayer extends MapLayerBase {
    type: "radar";
    opacity: number;
    // blurred tiles, and snow in its own colours
    smooth?: boolean;
    snow?: boolean;
}
// what a flood layer shows: the depth at the time of the bar (of the set), or the greatest depth or the arrival of the
// water in hours from the start (of its _max)
export const FLOOD_SHOW = ["depth", "max_depth", "arrival"] as const;
export type FloodShow = (typeof FLOOD_SHOW)[number];
export const FLOOD_SHOW_LABELS: Record<FloodShow, string> = {
    depth: "Depth at the time of the bar",
    max_depth: "Greatest depth",
    arrival: "Arrival of the water (h)",
};
export const FLOOD_MAX_SUFFIX = "_max";
export interface MapFloodLayer extends MapLayerBase {
    type: "flood";
    // the geo set of the depth (a simulation names its peaks <set>_max)
    set: string;
    show: FloodShow;
    opacity: number;
    // shallower water is not drawn (m)
    minDepth: number;
    // the top of the scale of the depth (m; none: the greatest of the set)
    max?: number;
    contours?: boolean;
}
export type MapLayer = MapAssetsLayer | MapPointsLayer | MapGeoJsonLayer | MapRasterLayer | MapFieldLayer | MapVectorsLayer | MapRadarLayer | MapFloodLayer;

// a flood layer as the field it draws
export const floodAsField = (layer: MapFloodLayer): MapFieldLayer => {
    const field: MapFieldLayer = {
        id: layer.id,
        type: "field",
        set: layer.show === "depth" ? layer.set : `${layer.set}${FLOOD_MAX_SUFFIX}`,
        variable: layer.show,
        colormap: layer.show === "arrival" ? "magma" : "blues",
        opacity: layer.opacity,
        units: layer.show === "arrival" ? "h" : "m",
    };
    if (layer.title) field.title = layer.title;
    if (layer.hidden) field.hidden = true;
    if (layer.show !== "arrival") {
        field.below = layer.minDepth;
        if (layer.max !== undefined) {
            field.min = 0;
            field.max = layer.max;
        }
    }
    if (layer.contours) {
        field.contours = true;
        field.contourLevels = 8;
    }
    return field;
};
export type MapGeoLayer = MapFieldLayer | MapVectorsLayer;
export const isGeoLayer = (layer: MapLayer): layer is MapGeoLayer => layer.type === "field" || layer.type === "vectors";

// services of tiles to choose in the editor (WMS in EPSG:3857, open to any origin; checked 2026-12-22)
const wms = (base: string, layer: string, format: string, transparent: boolean) =>
    `${base}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${layer}&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=${format}${transparent ? "&TRANSPARENT=true" : ""}`;
export const RASTER_PRESETS: { name: string; label: string; url: string; attribution: string; opacity: number }[] = [
    {
        name: "pnoa",
        label: "Orthophoto PNOA (Spain, IGN)",
        url: wms("https://www.ign.es/wms-inspire/pnoa-ma", "OI.OrthoimageCoverage", "image/jpeg", false),
        attribution: "PNOA © Instituto Geográfico Nacional (CC BY 4.0)",
        opacity: 1,
    },
    {
        name: "ign-mdt",
        label: "Relief of the MDT (Spain, IGN)",
        url: wms("https://servicios.idee.es/wms-inspire/mdt", "EL.ElevationGridCoverage", "image/png", true),
        attribution: "MDT © Instituto Geográfico Nacional (CC BY 4.0)",
        opacity: 0.6,
    },
    {
        name: "gfm-flood",
        label: "Observed flood extent, GFM (Copernicus, Sentinel-1)",
        url: wms("https://geoserver.gfm.eodc.eu/geoserver/gfm/wms", "observed_flood_extent_group_layer", "image/png", true),
        attribution: "Global Flood Monitoring, Copernicus Emergency Management Service",
        opacity: 0.8,
    },
    {
        name: "gfm-water",
        label: "Observed water extent, GFM (Copernicus, Sentinel-1)",
        url: wms("https://geoserver.gfm.eodc.eu/geoserver/gfm/wms", "observed_water_extent_group_layer", "image/png", true),
        attribution: "Global Flood Monitoring, Copernicus Emergency Management Service",
        opacity: 0.8,
    },
];

export interface MapOptions {
    // a base map of the platform ("" or none: no base map, only the layers)
    basemap?: string;
    theme: MapTheme;
    view: MapView;
    layers: MapLayer[];
    // the time of the fields: live follows the clock, bar stays where it is left (it starts at the time nearest to now)
    time?: { follow: MapTimeFollow };
    // the relief: a variable of a geo set of the slide with the elevation in metres (terrain.ts)
    terrain?: MapTerrain;
}

export interface MapTerrain {
    set: string;
    variable: string;
    // how many times higher it is drawn (1: as it is)
    exaggeration: number;
    // the shading of the slopes
    hillshade?: boolean;
}

// the layers shown and hidden in the menu of the view (not saved), over those of the panel
export const withShown = (options: MapOptions, shown: Record<string, boolean>): MapOptions => {
    if (!options.layers.some((l) => l.id in shown && shown[l.id] === !!l.hidden)) return options;
    return { ...options, layers: options.layers.map((l) => (l.id in shown ? { ...l, hidden: !shown[l.id] } : l)) };
};

export const MAP_EXAGGERATION: [number, number] = [0.1, 10];

export const DEFAULT_MAP_VIEW: MapView = { center: [-3.7, 40.4], zoom: 5, bearing: 0, pitch: 0 };
export const TRAIL_MAX_HOURS = 168;
export const LAYER_COLORS = ["#2f7cf6", "#e8590c", "#2b8a3e", "#ae3ec9", "#f59f00", "#0c8599"];

export const defaultMap = (basemap?: string): MapOptions => ({
    basemap,
    theme: "light",
    view: { ...DEFAULT_MAP_VIEW, center: [...DEFAULT_MAP_VIEW.center] },
    layers: [{ id: "assets", type: "assets", scope: "group", color: LAYER_COLORS[0] }],
});

export const newMapLayer = (type: MapLayerType, layers: MapLayer[], topicRef = "dtm2sim", geo?: { set: string; variable: string }): MapLayer => {
    let n = 1;
    while (layers.some((l) => l.id === `${type}-${n}`)) n++;
    const id = `${type}-${n}`;
    const color = LAYER_COLORS[layers.length % LAYER_COLORS.length];
    switch (type) {
        case "assets":
            return { id, type, scope: "group", color };
        case "points":
            return { id, type, topicRef, path: "points", lon: "lon", lat: "lat", value: "value", color };
        case "geojson":
            return { id, type, geojson: '{"type": "FeatureCollection", "features": []}', color, opacity: 0.4 };
        case "raster":
            return { id, type, url: "", tileSize: 256, opacity: 0.8 };
        case "field":
            return { id, type, set: geo?.set ?? "", variable: geo?.variable ?? "", colormap: "turbo", opacity: 0.7, contours: true, contourLevels: 10 };
        case "vectors":
            return { id, type, set: geo?.set ?? "", variable: geo?.variable ?? "", color: "#ffffff", opacity: 0.9, colormap: "turbo", particles: 2000, speed: 1 };
        case "radar":
            return { id, type, opacity: 0.7, smooth: true };
        case "flood":
            return { id, type, set: geo?.set ?? "", show: "max_depth", opacity: 0.8, minDepth: 0.05 };
    }
};

export const mapLayerTitle = (layer: MapLayer): string => layer.title || MAP_LAYER_LABELS[layer.type];

const num = (v: unknown, low: number, high: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= low && v <= high;
const text = (v: unknown, max = MAP_TEXT_MAX): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const path = (v: unknown): string | undefined => (typeof v === "string" && MAP_PATH.test(v) && v.length <= 200 ? v : undefined);
const color = (v: unknown, fallback: string): string => (typeof v === "string" && COLOR.test(v) ? v : fallback);

// the GeoJSON of a text: a FeatureCollection, a Feature or a geometry, as a FeatureCollection; null otherwise
export const featuresOf = (value: unknown): FeatureCollection | null => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const v = value as { type?: unknown; features?: unknown; geometry?: unknown; coordinates?: unknown; geometries?: unknown };
    if (v.type === "FeatureCollection" && Array.isArray(v.features)) {
        const features = v.features.filter((f): f is Feature => !!f && typeof f === "object" && (f as Feature).type === "Feature");
        return { type: "FeatureCollection", features };
    }
    if (v.type === "Feature") return { type: "FeatureCollection", features: [value as Feature] };
    if (typeof v.type === "string" && (Array.isArray(v.coordinates) || Array.isArray(v.geometries))) {
        return { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: value as Geometry }] };
    }
    return null;
};

export const parseGeoJson = (geojson: string): FeatureCollection | { error: string } => {
    let value: unknown;
    try {
        value = JSON.parse(geojson);
    } catch (error) {
        return { error: `It is not JSON: ${error instanceof Error ? error.message : String(error)}` };
    }
    return featuresOf(value) ?? { error: "It is not GeoJSON: a FeatureCollection, a Feature or a geometry" };
};

const sanitizeLayer = (raw: unknown, used: Set<string>): MapLayer | null => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const l = raw as Record<string, unknown>;
    if (typeof l.id !== "string" || !LAYER_ID.test(l.id) || used.has(l.id)) return null;
    const base: MapLayerBase = { id: l.id };
    const title = text(l.title);
    if (title) base.title = title;
    if (l.hidden === true) base.hidden = true;
    switch (l.type) {
        case "assets": {
            const scope = l.scope === "twin" || l.scope === "subassets" ? l.scope : "group";
            const layer: MapAssetsLayer = { ...base, type: "assets", scope, color: color(l.color, LAYER_COLORS[0]) };
            const hours = Number(l.trailHours);
            if (scope === "subassets" && Number.isFinite(hours) && hours >= 1 && hours <= TRAIL_MAX_HOURS) layer.trailHours = hours;
            return layer;
        }
        case "points": {
            if (typeof l.topicRef !== "string" || !TOPIC_REF.test(l.topicRef)) return null;
            const lon = path(l.lon);
            const lat = path(l.lat);
            if (!lon || !lat) return null;
            const layer: MapPointsLayer = { ...base, type: "points", topicRef: l.topicRef, lon, lat, color: color(l.color, LAYER_COLORS[1]) };
            const at = path(l.path);
            if (at) layer.path = at;
            const value = path(l.value);
            if (value) layer.value = value;
            const label = path(l.label);
            if (label) layer.label = label;
            const units = text(l.units, 20);
            if (units) layer.units = units;
            if (num(l.min, -1e15, 1e15) && num(l.max, -1e15, 1e15) && l.min < l.max) {
                layer.min = l.min;
                layer.max = l.max;
            }
            return layer;
        }
        case "geojson": {
            const layer: MapGeoJsonLayer = {
                ...base,
                type: "geojson",
                color: color(l.color, LAYER_COLORS[2]),
                opacity: num(l.opacity, 0, 1) ? l.opacity : 0.4,
            };
            if (typeof l.topicRef === "string" && TOPIC_REF.test(l.topicRef)) {
                layer.topicRef = l.topicRef;
                const at = path(l.path);
                if (at) layer.path = at;
            } else if (typeof l.geojson === "string" && l.geojson.length <= MAP_GEOJSON_MAX_LENGTH) {
                layer.geojson = l.geojson;
            } else return null;
            const label = text(l.label);
            if (label) layer.label = label;
            return layer;
        }
        case "raster": {
            if (typeof l.url !== "string" || rasterUrlProblem(l.url)) return null;
            const layer: MapRasterLayer = {
                ...base,
                type: "raster",
                url: l.url,
                tileSize: l.tileSize === 512 ? 512 : 256,
                opacity: num(l.opacity, 0, 1) ? l.opacity : 0.8,
            };
            const attribution = text(l.attribution, 300);
            if (attribution) layer.attribution = attribution;
            return layer;
        }
        case "field": {
            if (typeof l.set !== "string" || !GEO_SET.test(l.set) || typeof l.variable !== "string" || !GEO_VARIABLE.test(l.variable)) return null;
            const layer: MapFieldLayer = {
                ...base,
                type: "field",
                set: l.set,
                variable: l.variable,
                colormap: MAP_COLORMAPS.includes(l.colormap as MapColormap) ? (l.colormap as MapColormap) : "turbo",
                opacity: num(l.opacity, 0, 1) ? l.opacity : 0.7,
            };
            if (num(l.min, -1e15, 1e15) && num(l.max, -1e15, 1e15) && l.min < l.max) {
                layer.min = l.min;
                layer.max = l.max;
            }
            if (l.contours === true) layer.contours = true;
            if (num(l.contourLevels, 2, 30) && Number.isInteger(l.contourLevels)) layer.contourLevels = l.contourLevels;
            const units = text(l.units, 20);
            if (units) layer.units = units;
            return layer;
        }
        case "vectors": {
            if (typeof l.set !== "string" || !GEO_SET.test(l.set) || typeof l.variable !== "string" || !GEO_VARIABLE.test(l.variable)) return null;
            const layer: MapVectorsLayer = {
                ...base,
                type: "vectors",
                set: l.set,
                variable: l.variable,
                color: color(l.color, "#ffffff"),
                opacity: num(l.opacity, 0, 1) ? l.opacity : 0.9,
                particles: num(l.particles, 100, 10000) ? Math.round(l.particles) : 2000,
                speed: num(l.speed, 0.1, 10) ? l.speed : 1,
            };
            if (MAP_COLORMAPS.includes(l.colormap as MapColormap)) {
                layer.colormap = l.colormap as MapColormap;
                if (num(l.min, -1e15, 1e15) && num(l.max, -1e15, 1e15) && l.min < l.max) {
                    layer.min = l.min;
                    layer.max = l.max;
                }
            }
            return layer;
        }
        case "radar": {
            const layer: MapRadarLayer = { ...base, type: "radar", opacity: num(l.opacity, 0, 1) ? l.opacity : 0.7 };
            if (l.smooth === true) layer.smooth = true;
            if (l.snow === true) layer.snow = true;
            return layer;
        }
        case "flood": {
            if (typeof l.set !== "string" || !GEO_SET.test(l.set)) return null;
            const layer: MapFloodLayer = {
                ...base,
                type: "flood",
                set: l.set,
                show: FLOOD_SHOW.includes(l.show as FloodShow) ? (l.show as FloodShow) : "max_depth",
                opacity: num(l.opacity, 0, 1) ? l.opacity : 0.8,
                minDepth: num(l.minDepth, 0, 10) ? l.minDepth : 0.05,
            };
            if (num(l.max, 0.01, 1000)) layer.max = l.max;
            if (l.contours === true) layer.contours = true;
            return layer;
        }
        default:
            return null;
    }
};

export const sanitizeMapView = (raw: unknown): MapView => {
    const v = raw as Partial<Record<keyof MapView, unknown>> | null;
    if (!v || typeof v !== "object") return { ...DEFAULT_MAP_VIEW };
    const center = Array.isArray(v.center) && v.center.length === 2 && num(v.center[0], -180, 180) && num(v.center[1], -85.06, 85.06);
    return {
        center: center ? [(v.center as number[])[0], (v.center as number[])[1]] : [...DEFAULT_MAP_VIEW.center],
        zoom: num(v.zoom, MAP_ZOOM[0], MAP_ZOOM[1]) ? v.zoom : DEFAULT_MAP_VIEW.zoom,
        bearing: num(v.bearing, -360, 360) ? v.bearing : 0,
        pitch: num(v.pitch, 0, MAP_PITCH_MAX) ? v.pitch : 0,
    };
};

export const sanitizeMap = (raw: unknown): MapOptions | undefined => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const m = raw as Record<string, unknown>;
    const used = new Set<string>();
    const layers: MapLayer[] = [];
    for (const item of Array.isArray(m.layers) ? m.layers.slice(0, MAP_MAX_LAYERS) : []) {
        const layer = sanitizeLayer(item, used);
        if (!layer) continue;
        used.add(layer.id);
        layers.push(layer);
    }
    const map: MapOptions = {
        theme: MAP_THEMES.includes(m.theme as MapTheme) ? (m.theme as MapTheme) : "light",
        view: sanitizeMapView(m.view),
        layers,
    };
    if (typeof m.basemap === "string" && BASE_MAP_NAME.test(m.basemap)) map.basemap = m.basemap;
    const follow = (m.time as { follow?: unknown } | undefined)?.follow;
    if (MAP_TIME_FOLLOW.includes(follow as MapTimeFollow)) map.time = { follow: follow as MapTimeFollow };
    const t = m.terrain as Record<string, unknown> | undefined;
    if (t && typeof t === "object" && typeof t.set === "string" && GEO_SET.test(t.set) && typeof t.variable === "string" && GEO_VARIABLE.test(t.variable)) {
        map.terrain = { set: t.set, variable: t.variable, exaggeration: num(t.exaggeration, MAP_EXAGGERATION[0], MAP_EXAGGERATION[1]) ? t.exaggeration : 1 };
        if (t.hillshade === true) map.terrain.hillshade = true;
    }
    return map;
};

// the topics a map shows (its points and GeoJSON of messages)
export const mapTopics = (map: MapOptions | undefined): string[] =>
    Array.from(new Set((map?.layers ?? []).flatMap((l) => (l.type === "points" || (l.type === "geojson" && l.topicRef) ? [l.topicRef as string] : []))));

// --- Values of the messages ----------------------------------------------------------------------------------------

export const valueAt = (data: unknown, at: string | undefined): unknown => {
    if (!at) return data;
    let v: unknown = data;
    for (const key of at.split(".")) {
        if (v === null || typeof v !== "object") return undefined;
        v = (v as Record<string, unknown>)[key];
    }
    return v;
};

const asNumber = (v: unknown): number | undefined => {
    const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
    return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

export interface MapPoint {
    lon: number;
    lat: number;
    value?: number;
    label?: string;
}

// the points of a message: the items at path (a list, or one object) that have a longitude and a latitude
export const MAP_MAX_POINTS = 10000;
export const pointsOf = (payload: unknown, layer: Pick<MapPointsLayer, "path" | "lon" | "lat" | "value" | "label">): MapPoint[] => {
    const at = valueAt(payload, layer.path);
    const items = Array.isArray(at) ? at : at && typeof at === "object" ? [at] : [];
    const points: MapPoint[] = [];
    for (const item of items.slice(0, MAP_MAX_POINTS)) {
        const lon = asNumber(valueAt(item, layer.lon));
        const lat = asNumber(valueAt(item, layer.lat));
        if (lon === undefined || lat === undefined || Math.abs(lon) > 180 || Math.abs(lat) > 90) continue;
        const point: MapPoint = { lon, lat };
        const value = layer.value ? asNumber(valueAt(item, layer.value)) : undefined;
        if (value !== undefined) point.value = value;
        const label = layer.label ? valueAt(item, layer.label) : undefined;
        if (typeof label === "string" || typeof label === "number") point.label = String(label);
        points.push(point);
    }
    return points;
};

// the text shown beside a point: its label and its value with the units
export const pointText = (point: MapPoint, units?: string): string => {
    const value = point.value === undefined ? "" : `${Number(point.value.toPrecision(4))}${units ? ` ${units}` : ""}`;
    return [point.label, value].filter(Boolean).join(" · ");
};

// the colours of a scale of values (low → high), as MapLibre interpolates them
export const VALUE_SCALE = ["#3b4cc0", "#6f92f3", "#aac7fd", "#dddddd", "#f7b89c", "#e7745b", "#b40426"];
