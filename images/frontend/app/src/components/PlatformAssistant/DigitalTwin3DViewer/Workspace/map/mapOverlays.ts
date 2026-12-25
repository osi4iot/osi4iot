// The layers of a Map panel as sources and layers of MapLibre, over those of the base map (mapStyle.ts). Pure: the
// data of each layer (the assets, the points and the GeoJSON of the messages) comes from outside, and the panel
// (MapView.tsx) changes it in its sources as messages arrive, without building the style again.
import type { FeatureCollection } from "geojson";
import type { LayerSpecification, SourceSpecification, StyleSpecification } from "maplibre-gl";
import { LABEL_FONT } from "./mapStyle";
import { RADAR_MAX_ZOOM, RAINVIEWER_ATTRIBUTION } from "./radar";
import { MapGeoLayer, MapLayer, MapOptions, MapPoint, VALUE_SCALE, floodAsField, parseGeoJson, pointText } from "./mapPanel";
import { Fleet, fleetFeatures } from "./fleet";
import { ICON_PX } from "./fleetIcons";

// what a field layer shows now: the corners of its grid, its picture and its isolines (MapView.tsx)
export interface FieldShown {
    corners: [number, number][];
    image: string;
    contours: FeatureCollection;
}

export interface MapAsset {
    name: string;
    lon: number;
    lat: number;
    // the digital twin's own asset
    twin: boolean;
}

export const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };
export const sourceId = (layer: MapLayer) => `layer-${layer.id}`;
const PREFIX = "layer-";
export const isOverlay = (id: string) => id.startsWith(PREFIX);

// the subassets of the digital twin's asset as a layer draws them: the fleet, the folders hidden, now (who is quiet) and
// the pictures of their icons that are ready (fleetIcons.ts)
export interface FleetDraw {
    fleet: Fleet;
    hidden: ReadonlySet<string>;
    now: number;
    icons?: { has: (name: string) => boolean };
}

export const assetsData = (assets: MapAsset[], layer: Extract<MapLayer, { type: "assets" }>, fleet?: FleetDraw): FeatureCollection => ({
    type: "FeatureCollection",
    features: [
        ...assets
            .filter((a) => layer.scope === "group" || a.twin)
            .filter((a) => Number.isFinite(a.lon) && Number.isFinite(a.lat) && !(a.lon === 0 && a.lat === 0))
            .map((a) => ({
                type: "Feature" as const,
                properties: { text: a.name, twin: a.twin, kind: "asset" },
                geometry: { type: "Point" as const, coordinates: [a.lon, a.lat] },
            })),
        ...(layer.scope === "subassets" && fleet ? fleetFeatures(fleet.fleet, layer.color, fleet.hidden, fleet.now, (layer.trailHours ?? 0) > 0, fleet.icons) : []),
    ],
});

export const pointsData = (points: MapPoint[], units?: string): FeatureCollection => ({
    type: "FeatureCollection",
    features: points.map((p) => ({
        type: "Feature",
        properties: { ...(p.value !== undefined ? { value: p.value } : {}), text: pointText(p, units) },
        geometry: { type: "Point", coordinates: [p.lon, p.lat] },
    })),
});

// the data a layer starts with: the assets, the GeoJSON written in the panel; the messages' come later
export const initialData = (layer: MapLayer, assets: MapAsset[], fleet?: FleetDraw): FeatureCollection => {
    if (layer.type === "assets") return assetsData(assets, layer, fleet);
    if (layer.type === "geojson" && !layer.topicRef && layer.geojson) {
        const parsed = parseGeoJson(layer.geojson);
        return "error" in parsed ? EMPTY : parsed;
    }
    return EMPTY;
};

// the colour of a point by its value: the scale from min to max, or the layer's colour
const pointColor = (layer: Extract<MapLayer, { type: "points" }>): unknown => {
    if (layer.min === undefined || layer.max === undefined) return layer.color;
    const stops = VALUE_SCALE.flatMap((c, i) => [layer.min! + ((layer.max! - layer.min!) * i) / (VALUE_SCALE.length - 1), c]);
    return ["case", ["has", "value"], ["interpolate", ["linear"], ["get", "value"], ...stops], layer.color];
};

const label = (id: string, source: string, field: unknown, dark: boolean, visibility: "visible" | "none", offset = 1.1): LayerSpecification => ({
    id,
    type: "symbol",
    source,
    layout: {
        visibility,
        "text-field": field as never,
        "text-font": LABEL_FONT,
        "text-size": 12,
        "text-offset": [0, offset],
        "text-anchor": "top",
        "text-optional": true,
    },
    paint: {
        "text-color": dark ? "#e9ecef" : "#212529",
        "text-halo-color": dark ? "#1f2328" : "#ffffff",
        "text-halo-width": 1.4,
    },
});

// the radius of the point of an asset: that of a subasset with its icon, as given
const circleRadius = (withIcon: number) => ["case", ["has", "icon"], withIcon, ["==", ["get", "twin"], true], 8, ["==", ["get", "kind"], "fleet"], 5, 6];

const isType = (...types: string[]) => ["match", ["geometry-type"], types, true, false];

export const contoursSourceId = (layer: MapLayer) => `layer-${layer.id}-contours`;

// the sources and layers of the panel's layers, in their order (the first, the lowest). fieldOf: what a field layer
// shows (null: its set is not there; the layer is left out). The vectors layers are drawn over the map (particles.ts).
export const overlayStyle = (
    options: MapOptions,
    dataOf: (layer: MapLayer) => FeatureCollection,
    fieldOf: (layer: MapGeoLayer) => FieldShown | null = () => null,
    // the tiles of the radar's frame shown (null: its frames are not read yet; the layer is left out)
    radarOf: (layer: MapLayer) => string | null = () => null,
): { sources: Record<string, SourceSpecification>; layers: LayerSpecification[] } => {
    const sources: Record<string, SourceSpecification> = {};
    const layers: LayerSpecification[] = [];
    const dark = options.theme === "dark";
    for (const layer of options.layers) {
        const source = sourceId(layer);
        const visibility = layer.hidden ? "none" : "visible";
        if (layer.type === "raster") {
            sources[source] = {
                type: "raster",
                tiles: [layer.url],
                tileSize: layer.tileSize,
                ...(layer.attribution ? { attribution: layer.attribution } : {}),
            };
            layers.push({ id: `${source}-raster`, type: "raster", source, layout: { visibility }, paint: { "raster-opacity": layer.opacity } });
            continue;
        }
        if (layer.type === "vectors") continue;
        if (layer.type === "radar") {
            const tiles = radarOf(layer);
            if (!tiles) continue;
            sources[source] = { type: "raster", tiles: [tiles], tileSize: 256, maxzoom: RADAR_MAX_ZOOM, attribution: RAINVIEWER_ATTRIBUTION };
            layers.push({
                id: `${source}-raster`,
                type: "raster",
                source,
                layout: { visibility },
                paint: { "raster-opacity": layer.opacity, "raster-fade-duration": 0 },
            });
            continue;
        }
        if (layer.type === "field" || layer.type === "flood") {
            const field = layer.type === "flood" ? floodAsField(layer) : layer;
            const shown = fieldOf(field);
            if (!shown) continue;
            sources[source] = { type: "image", url: shown.image, coordinates: shown.corners as never };
            layers.push({
                id: `${source}-raster`,
                type: "raster",
                source,
                layout: { visibility },
                paint: { "raster-opacity": field.opacity, "raster-resampling": "linear", "raster-fade-duration": 0 },
            });
            if (field.contours) {
                const contours = contoursSourceId(layer);
                sources[contours] = { type: "geojson", data: shown.contours };
                layers.push({
                    id: `${contours}-line`,
                    type: "line",
                    source: contours,
                    layout: { visibility, "line-join": "round" },
                    paint: { "line-color": dark ? "#f1f3f5" : "#212529", "line-opacity": 0.55, "line-width": 1 },
                });
                layers.push({
                    id: `${contours}-label`,
                    type: "symbol",
                    source: contours,
                    layout: {
                        visibility,
                        "symbol-placement": "line",
                        "text-field": ["get", "text"],
                        "text-font": LABEL_FONT,
                        "text-size": 10,
                        "symbol-spacing": 220,
                    },
                    paint: { "text-color": dark ? "#f1f3f5" : "#212529", "text-halo-color": dark ? "#1f2328" : "#ffffff", "text-halo-width": 1.2 },
                });
            }
            continue;
        }
        sources[source] = { type: "geojson", data: dataOf(layer) };
        if (layer.type === "assets") {
            // the subassets: the trail of each one, its base (a ring) when it is away, then the points, with
            // its icon over the point; smaller seen from afar
            layers.push({
                id: `${source}-trail`,
                type: "line",
                source,
                filter: ["==", ["get", "kind"], "trail"] as never,
                layout: { visibility, "line-join": "round", "line-cap": "round" },
                paint: { "line-color": ["coalesce", ["get", "color"], layer.color] as never, "line-width": 2, "line-opacity": 0.7 },
            });
            layers.push({
                id: `${source}-base`,
                type: "circle",
                source,
                filter: ["==", ["get", "kind"], "base"] as never,
                layout: { visibility },
                paint: {
                    "circle-radius": 4,
                    "circle-color": "rgba(0,0,0,0)",
                    "circle-stroke-color": ["coalesce", ["get", "color"], layer.color] as never,
                    "circle-stroke-width": 1.5,
                },
            });
            layers.push({
                id: `${source}-circle`,
                type: "circle",
                source,
                filter: ["any", ["==", ["get", "kind"], "asset"], ["==", ["get", "kind"], "fleet"], ["!", ["has", "kind"]]] as never,
                layout: { visibility },
                paint: {
                    "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, circleRadius(7), 13, circleRadius(13)] as never,
                    // (white under an icon, which has the colour, as the ring)
                    "circle-color": ["case", ["has", "icon"], "#ffffff", ["coalesce", ["get", "color"], layer.color]] as never,
                    "circle-opacity": ["case", ["==", ["get", "stale"], true], 0.4, 1] as never,
                    "circle-stroke-color": ["case", ["has", "icon"], ["coalesce", ["get", "color"], layer.color], "#ffffff"] as never,
                    "circle-stroke-opacity": ["case", ["==", ["get", "stale"], true], 0.4, 1] as never,
                    "circle-stroke-width": ["case", ["==", ["get", "twin"], true], 2.5, 1.5] as never,
                },
            });
            layers.push({
                id: `${source}-icon`,
                type: "symbol",
                source,
                filter: ["has", "icon"] as never,
                layout: {
                    visibility,
                    "icon-image": ["get", "icon"] as never,
                    // (of a picture of ICON_PX: 10 px on a circle of 14, 20 px on one of 26)
                    "icon-size": ["interpolate", ["linear"], ["zoom"], 8, 10 / ICON_PX, 13, 20 / ICON_PX] as never,
                    // they are never left out, and leave no label out
                    "icon-allow-overlap": true,
                    "icon-ignore-placement": true,
                },
                paint: { "icon-opacity": ["case", ["==", ["get", "stale"], true], 0.5, 1] as never },
            });
            const names = label(`${source}-label`, source, ["get", "text"], dark, visibility);
            layers.push({
                ...names,
                layout: { ...names.layout, "text-offset": ["case", ["has", "icon"], ["literal", [0, 1.3]], ["literal", [0, 1.1]]] },
                filter: ["any", ["==", ["get", "kind"], "asset"], ["==", ["get", "kind"], "fleet"], ["!", ["has", "kind"]]],
            } as LayerSpecification);
        } else if (layer.type === "points") {
            layers.push({
                id: `${source}-circle`,
                type: "circle",
                source,
                layout: { visibility },
                paint: {
                    "circle-radius": 6,
                    "circle-color": pointColor(layer) as never,
                    "circle-stroke-color": dark ? "#1f2328" : "#ffffff",
                    "circle-stroke-width": 1.2,
                },
            });
            layers.push(label(`${source}-label`, source, ["get", "text"], dark, visibility));
        } else {
            layers.push({
                id: `${source}-fill`,
                type: "fill",
                source,
                filter: isType("Polygon", "MultiPolygon") as never,
                layout: { visibility },
                // a feature may bring its own colour (the level of a warning): properties.color
                paint: { "fill-color": ["coalesce", ["get", "color"], layer.color] as never, "fill-opacity": layer.opacity },
            });
            layers.push({
                id: `${source}-line`,
                type: "line",
                source,
                filter: isType("LineString", "MultiLineString", "Polygon", "MultiPolygon") as never,
                layout: { visibility, "line-join": "round", "line-cap": "round" },
                paint: { "line-color": ["coalesce", ["get", "color"], layer.color] as never, "line-width": 2 },
            });
            layers.push({
                id: `${source}-circle`,
                type: "circle",
                source,
                filter: isType("Point", "MultiPoint") as never,
                layout: { visibility },
                paint: { "circle-radius": 5, "circle-color": layer.color, "circle-stroke-color": "#ffffff", "circle-stroke-width": 1.2 },
            });
            if (layer.label) layers.push(label(`${source}-label`, source, ["to-string", ["get", layer.label]], dark, visibility, 0.8));
        }
    }
    return { sources, layers };
};

// the whole style: the base map's and, over it, the panel's layers
export const withOverlays = (base: StyleSpecification, overlays: ReturnType<typeof overlayStyle>): StyleSpecification => ({
    ...base,
    sources: { ...base.sources, ...overlays.sources },
    layers: [...base.layers, ...overlays.layers],
});
