// The map of a Map panel (mapPanel.ts): MapLibre (loaded when a map is first shown) with a base map of the platform and
// the panel's layers over it (mapOverlays.ts). The points and the GeoJSON of the messages are changed in their sources
// as the messages arrive, a few times a second at most. The field and vectors layers draw the geo sets of the slide at the
// time of the panel's bar (geoLayers.ts): a field as a picture with isolines, vectors as particles over the map; the
// pointer shows their values, and a click the series of that point.
import { FC, useEffect, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import type { FeatureCollection } from "geojson";
import type { GeoJSONSource, ImageSource, Map as MapLibreMap, RasterTileSource, StyleSpecification } from "maplibre-gl";
import type { LiveValueStore } from "../liveValues";
import type { BaseMap } from "./baseMapsApi";
import { EMPTY, FieldShown, FleetDraw, MapAsset, assetsData, contoursSourceId, initialData, overlayStyle, pointsData, sourceId, withOverlays } from "./mapOverlays";
import { EMPTY_FLEET, Fleet, folderColors, folderKey } from "./fleet";
import { colouredPicture, useIconPictures } from "./fleetIcons";
import { MapGeoLayer, MapLayer, MapOptions, MapView as MapViewSettings, featuresOf, mapTopics, pointsOf, valueAt, withShown } from "./mapPanel";
import { GeoLayerState, geoLayersOf, magnitude, useGeoLayerStates, useGeoTime } from "./geoLayers";
import { radarFrameAt, radarTileUrl, useRadarFrames } from "./radar";
import { DEM_PROTOCOL, DemSource, demMaxZoom, demProtocol, registerDem, withTerrain } from "./terrain";
import { GeoSetAccess, bilinear, indexOf, readGeoTime, variableOf } from "./geoSets";
import { EMPTY_IMAGE } from "./geoField";
import { ParticleOverlay } from "./particles";
import { FieldLegends, FleetLegend, LayerMenu, PointSeries, SeriesView, TIME_BAR_HEIGHT, TimeBar, ValueTip } from "./GeoControls";
import { BACKGROUND, baseMapSourceUrl, mapStyle, pmtilesProtocol } from "./mapStyle";

type MapLibre = typeof import("maplibre-gl");

let loading: Promise<MapLibre> | null = null;
// MapLibre and its styles, once; with the protocol of the base maps
export const loadMapLibre = (): Promise<MapLibre> => {
    if (!loading) {
        loading = Promise.all([import("maplibre-gl"), import("maplibre-gl/dist/maplibre-gl.css")]).then(([module]) => {
            const lib = ((module as unknown as { default?: MapLibre }).default ?? module) as MapLibre;
            lib.addProtocol("pmtiles", pmtilesProtocol().tile);
            lib.addProtocol(DEM_PROTOCOL, demProtocol);
            return lib;
        });
        loading.catch(() => {
            loading = null;
        });
    }
    return loading;
};

const Wrap = styled.div<{ $background: string }>`
    position: absolute;
    inset: 0;
    background: ${({ $background }) => $background};

    /* the credits are on white: the light text of the platform would not be seen (index.css gives it to every div, so also
       to the one inside, which has the text) */
    .maplibregl-ctrl-attrib,
    .maplibregl-ctrl-attrib div,
    .maplibregl-ctrl-attrib a {
        font-size: 10px;
        color: #111;
    }
    /* the credits are at the foot, beside the scale; what goes over them (the bar of time) is at --map-foot, their height */
    .maplibregl-ctrl-bottom-right {
        max-width: calc(100% - 110px);
    }
`;

const Notice = styled.div`
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    max-width: 80%;
    padding: 10px 14px;
    border-radius: 8px;
    background: rgba(22, 25, 29, 0.85);
    color: #d5d9de;
    font-size: 13px;
    text-align: center;
    pointer-events: none;
`;

// a map without a base map nor anything that takes its place (a raster, tiles of a service): its layers float on a plain
// background, and it says so at its foot, without covering them
const FootNotice = styled(Notice)<{ $bar: boolean }>`
    top: auto;
    bottom: calc(var(--map-foot, 34px) + ${({ $bar }) => ($bar ? TIME_BAR_HEIGHT + 6 : 0)}px);
    transform: translateX(-50%);
    padding: 6px 10px;
    font-size: 12px;
`;

export const withoutBaseMap = (options: MapOptions): boolean => !options.basemap && !options.layers.some((l) => l.type === "raster" && !l.hidden);

export const viewOf = (map: MapLibreMap): MapViewSettings => {
    const c = map.getCenter();
    const round = (v: number, digits: number) => Number(v.toFixed(digits));
    return {
        center: [round(c.lng, 6), round(c.lat, 6)],
        zoom: round(map.getZoom(), 2),
        bearing: round(map.getBearing(), 1),
        pitch: round(map.getPitch(), 1),
    };
};

// the data of a layer of messages, from the last one
const messageData = (layer: MapLayer, store: LiveValueStore | undefined): FeatureCollection | null => {
    if (!store) return null;
    if (layer.type === "points") {
        const payload = store.get(layer.topicRef)?.payload;
        return payload === undefined ? null : pointsData(pointsOf(payload, layer), layer.units);
    }
    if (layer.type === "geojson" && layer.topicRef) {
        const payload = store.get(layer.topicRef)?.payload;
        return payload === undefined ? null : featuresOf(valueAt(payload, layer.path));
    }
    return null;
};

type GoTo = { view: MapViewSettings } | { bounds: [number, number, number, number] };
const go = (map: MapLibreMap, to: GoTo) => {
    if ("bounds" in to) map.fitBounds(to.bounds, { padding: 20, duration: 0 });
    else map.jumpTo({ center: to.view.center, zoom: to.view.zoom, bearing: to.view.bearing, pitch: to.view.pitch });
};

export interface MapViewProps {
    options: MapOptions;
    baseMaps: BaseMap[];
    store?: LiveValueStore;
    assets: MapAsset[];
    // the editor: told the view as the user moves the map, and a view to go to (changed: it goes there)
    onViewChange?: (view: MapViewSettings) => void;
    goTo?: GoTo;
    label?: string;
    // the base maps are still being read: the panel waits for them before drawing without its base map
    baseMapsLoaded?: boolean;
    // the geo sets of the slide (geoSets.ts)
    geoSets?: GeoSetAccess[];
    // the menu to show and hide the layers while looking (the editor has its own list)
    layerMenu?: boolean;
    // out of sight, or behind an editor: the particles stop
    paused?: boolean;
    // the subassets of the digital twin's asset (layers of assets with the scope subassets; fleetApi.ts), and now
    fleet?: Fleet;
    fleetNow?: number;
}

// the values of the geo layers at a point, as text
export const valueLines = (states: GeoLayerState[], lon: number, lat: number): string[] =>
    states.flatMap((s) => {
        if (s.layer.hidden || !s.values) return [];
        const at = indexOf(s.access.manifest.grid, lon, lat);
        if (!at) return [];
        const [first, second] = s.values.map((v) => bilinear(s.access.manifest.grid, v, at[0], at[1]));
        if (!Number.isFinite(first)) return [];
        const name = s.layer.title || s.variable.name;
        const units = (s.layer.type === "field" && s.layer.units) || s.variable.units || "";
        const n = (v: number) => Number(v.toPrecision(3));
        if (second === undefined) return [`${name}: ${n(first)}${units ? ` ${units}` : ""}`];
        if (!Number.isFinite(second)) return [];
        // where it comes from, from the north (the wind)
        const from = Math.round(((Math.atan2(-first, -second) * 180) / Math.PI + 360) % 360);
        return [`${name}: ${n(Math.hypot(first, second))}${units ? ` ${units}` : ""} from ${from}°`];
    });

const NO_SETS: GeoSetAccess[] = [];

export const MapView: FC<MapViewProps> = ({
    options: panelOptions,
    baseMaps,
    store,
    assets,
    onViewChange,
    goTo,
    label = "Map",
    baseMapsLoaded = true,
    geoSets = NO_SETS,
    layerMenu = true,
    paused = false,
    fleet = EMPTY_FLEET,
    fleetNow,
}) => {
    const [shown, setShown] = useState<Record<string, boolean>>({});
    const options = useMemo(() => withShown(panelOptions, shown), [panelOptions, shown]);
    const container = useRef<HTMLDivElement>(null);
    const wrap = useRef<HTMLDivElement>(null);
    const mapRef = useRef<MapLibreMap | null>(null);
    const [lib, setLib] = useState<MapLibre | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [loaded, setLoaded] = useState(false);
    const onView = useRef(onViewChange);
    onView.current = onViewChange;
    // where to go, kept for when the map is made
    const goToRef = useRef(goTo);
    goToRef.current = goTo;
    // the last data of each layer of messages, for when the style is built again
    const latest = useRef(new Map<string, FeatureCollection>());
    // the subassets: the folders hidden while looking, and what the layers draw of them
    const [hiddenFolders, setHiddenFolders] = useState<ReadonlySet<string>>(new Set());
    const icons = useIconPictures(fleet);
    const iconsRef = useRef(icons);
    iconsRef.current = icons;
    const fleetDraw = useMemo<FleetDraw>(
        () => ({ fleet, hidden: hiddenFolders, now: fleetNow ?? Date.now(), icons }),
        [fleet, hiddenFolders, fleetNow, icons],
    );
    const fleetRef = useRef(fleetDraw);
    fleetRef.current = fleetDraw;
    const base = baseMaps.find((m) => m.name === options.basemap);
    const missingBase = !!options.basemap && baseMapsLoaded && !base;

    // the geo layers: their time and what they show now
    const geoList = useMemo(() => geoLayersOf(options, geoSets), [options, geoSets]);
    const time = useGeoTime(geoList, options.time?.follow);
    const shownTime = time.timeline[time.index];
    const geoStates = useGeoLayerStates(options, geoSets, shownTime);
    const geoStatesRef = useRef(geoStates);
    geoStatesRef.current = geoStates;
    // what each field shows, for when the style is built again
    const latestField = useRef(new Map<string, FieldShown>());
    const fieldKey = geoList.map(({ layer, access }) => `${layer.id}@${access.manifest.path}`).join("|");
    const fieldOf = (layer: MapGeoLayer): FieldShown | null => {
        const access = geoList.find((g) => g.layer.id === layer.id)?.access;
        if (!access) return null;
        const latest = latestField.current.get(layer.id);
        return { corners: access.manifest.corners, image: latest?.image ?? EMPTY_IMAGE, contours: latest?.contours ?? EMPTY };
    };
    // the radar: the frame at the time of the bar (or the last one)
    const radarFrames = useRadarFrames(options.layers.some((l) => l.type === "radar"));
    const radarFrame = radarFrameAt(radarFrames?.frames ?? [], shownTime);
    const radarTiles = (layer: MapLayer): string | null =>
        layer.type === "radar" && radarFrames && radarFrame ? radarTileUrl(radarFrames.host, radarFrame, !!layer.smooth, !!layer.snow) : null;
    const radarRef = useRef(radarTiles);
    radarRef.current = radarTiles;
    const radarReady = !!radarFrame;
    // the relief: the values of its set made into tiles (terrain.ts), once per version of the set
    const terrain = options.terrain;
    const terrainAccess = terrain ? geoSets.find((g) => g.manifest.name === terrain.set) : undefined;
    const terrainVersion =
        terrain && terrainAccess ? `${terrainAccess.manifest.path}|${terrainAccess.manifest.saved ?? terrainAccess.manifest.issued ?? ""}|${terrain.variable}` : "";
    const [dem, setDem] = useState<DemSource | null>(null);
    useEffect(() => {
        const variable = terrain && terrainAccess ? variableOf(terrainAccess.manifest, terrain.variable) : undefined;
        if (!terrainAccess || !variable || variable.kind !== "scalar") {
            setDem(null);
            return;
        }
        let live = true;
        const { grid, bounds } = terrainAccess.manifest;
        readGeoTime(terrainAccess, variable, 0)
            .then(([values]) => {
                if (!live) return;
                const tiles = registerDem(terrainVersion, grid, values);
                setDem({ key: terrainVersion, tiles, maxzoom: demMaxZoom(grid, (bounds[1] + bounds[3]) / 2) });
            })
            .catch((error: unknown) => console.warn("Map panel: the terrain could not be read:", error));
        return () => {
            live = false;
        };
        // the version of the set, not its URLs (renewed every few minutes)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [terrainVersion]);
    const terrainKey = dem && terrain ? `${dem.key}|${terrain.exaggeration}|${terrain.hillshade ? 1 : 0}` : "";
    const [tip, setTip] = useState<{ x: number; y: number; lines: string[] } | null>(null);
    const [series, setSeries] = useState<PointSeries | null>(null);

    useEffect(() => {
        let live = true;
        loadMapLibre()
            .then((m) => live && setLib(m))
            .catch((error: unknown) => live && setFailed(error instanceof Error ? error.message : String(error)));
        return () => {
            live = false;
        };
    }, []);

    const style = useMemo<StyleSpecification>(() => {
        const overlays = overlayStyle(options, (layer) => latest.current.get(layer.id) ?? initialData(layer, assets, fleetRef.current), fieldOf, (layer) => radarRef.current(layer));
        const baseStyle = mapStyle(base, options.theme);
        return withOverlays(dem && terrain ? withTerrain(baseStyle, dem, terrain, options.theme) : baseStyle, overlays);
        // the URL of the base map is not part of its style (mapStyle.ts): a new one does not change it; the pictures of
        // the fields change in their sources (below)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [options.layers, options.theme, base?.name, assets, fieldKey, radarReady, terrainKey]);

    // a new presigned URL of the base map (every few minutes): its source reads with it from now on
    useEffect(() => {
        if (base) baseMapSourceUrl(base);
    }, [base]);

    // the map, once MapLibre is there
    useEffect(() => {
        if (!lib || !container.current) return;
        let map: MapLibreMap;
        try {
            map = new lib.Map({
                container: container.current,
                style,
                center: options.view.center,
                zoom: options.view.zoom,
                bearing: options.view.bearing,
                pitch: options.view.pitch,
                attributionControl: { compact: true },
                maxPitch: 85,
            });
        } catch (error) {
            setFailed(error instanceof Error ? error.message : String(error));
            return;
        }
        map.addControl(new lib.NavigationControl({ visualizePitch: true }), "top-right");
        map.addControl(new lib.ScaleControl({ unit: "metric" }), "bottom-left");
        map.on("moveend", () => onView.current?.(viewOf(map)));
        map.on("load", () => setLoaded(true));
        // the icons of the subassets, when the map first needs each one (again if the style is built anew)
        map.on("styleimagemissing", ({ id }) => {
            const picture = map.hasImage(id) ? null : colouredPicture(id, iconsRef.current);
            if (picture) map.addImage(id, picture);
        });
        // a tile, a font or a service that fails: in the console, the map goes on with the rest
        map.on("error", (event) => console.warn("Map panel:", event.error?.message ?? event));
        mapRef.current = map;
        if (goToRef.current) go(map, goToRef.current);
        const resize = new ResizeObserver(() => map.resize());
        resize.observe(container.current);
        // the credits take one line or several, or only their button: what is over them moves with them
        const corners = [".maplibregl-ctrl-bottom-right", ".maplibregl-ctrl-bottom-left"].flatMap((c) => container.current?.querySelector<HTMLElement>(c) ?? []);
        const foot = new ResizeObserver(() =>
            wrap.current?.style.setProperty("--map-foot", `${Math.max(10, ...corners.map((c) => c.offsetHeight))}px`),
        );
        corners.forEach((c) => foot.observe(c));
        return () => {
            resize.disconnect();
            foot.disconnect();
            map.remove();
            mapRef.current = null;
            setLoaded(false);
        };
        // the style and the view of its start: changes go through the effects below
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [lib]);

    // the style changes: only what changed (diff)
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;
        map.setStyle(style, { diff: true });
        // the relief, also when the diff of the style leaves it out
        if (map.isStyleLoaded()) map.setTerrain(style.terrain ?? null);
    }, [style]);

    // the saved view changes (the editor applied, another layout): the map goes there
    const viewKey = JSON.stringify(options.view);
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;
        map.jumpTo({ center: options.view.center, zoom: options.view.zoom, bearing: options.view.bearing, pitch: options.view.pitch });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [viewKey]);

    useEffect(() => {
        if (mapRef.current && goTo) go(mapRef.current, goTo);
    }, [goTo]);

    // the layers of subassets: their sources change as the fleet moves (once a second at most: fleetApi.ts)
    useEffect(() => {
        const map = mapRef.current;
        for (const layer of options.layers) {
            if (layer.type !== "assets" || layer.scope !== "subassets") continue;
            const data = assetsData(assets, layer, fleetDraw);
            latest.current.set(layer.id, data);
            (map?.getSource(sourceId(layer)) as GeoJSONSource | undefined)?.setData(data);
        }
    }, [fleetDraw, assets, options.layers, loaded]);
    const fleetLayer = options.layers.find(
        (l): l is Extract<MapLayer, { type: "assets" }> => l.type === "assets" && l.scope === "subassets" && !l.hidden,
    );
    const fleetFolders = useMemo(() => {
        if (!fleetLayer || fleet.assets.length === 0) return [];
        const colors = folderColors(fleet, fleetLayer.color);
        const counts = new Map<string, number>();
        for (const a of fleet.assets) counts.set(folderKey(a.path), (counts.get(folderKey(a.path)) ?? 0) + 1);
        return [...colors].map(([key, color]) => ({ key, color, count: counts.get(key) ?? 0 }));
    }, [fleet, fleetLayer]);

    // the layers of messages: their sources change as messages arrive (4 times a second at most)
    const topics = mapTopics(options).join(",");
    useEffect(() => {
        if (!store || !topics) return;
        const layers = options.layers.filter((l) => l.type === "points" || (l.type === "geojson" && l.topicRef));
        let timer: ReturnType<typeof setTimeout> | undefined;
        const update = () => {
            timer = undefined;
            const map = mapRef.current;
            for (const layer of layers) {
                const data = messageData(layer, store);
                if (!data) continue;
                latest.current.set(layer.id, data);
                (map?.getSource(sourceId(layer)) as GeoJSONSource | undefined)?.setData(data);
            }
        };
        const later = () => {
            if (!timer) timer = setTimeout(update, 250);
        };
        update();
        const stops = topics.split(",").map((t) => store.subscribe(t, later));
        return () => {
            clearTimeout(timer);
            stops.forEach((stop) => stop());
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [store, topics, options.layers, loaded]);

    // the fields: their pictures and isolines change in their sources. Those that arrive before the map has loaded are
    // put when it has (its style was made without them)
    const placedField = useRef(new Map<string, FieldShown>());
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !loaded) placedField.current.clear();
        for (const state of geoStates) {
            if (state.layer.type !== "field" || !state.shown) continue;
            const shown = state.shown;
            latestField.current.set(state.layer.id, shown);
            if (!map || !loaded || placedField.current.get(state.layer.id) === shown) continue;
            const picture = map.getSource(sourceId(state.layer)) as ImageSource | undefined;
            if (!picture) continue;
            placedField.current.set(state.layer.id, shown);
            picture.updateImage({ url: shown.image, coordinates: shown.corners as never });
            (map.getSource(contoursSourceId(state.layer)) as GeoJSONSource | undefined)?.setData(shown.contours);
        }
    }, [geoStates, loaded]);

    // the radar's frame changes in its source (its tiles)
    const radarFramePath = radarFrame?.path;
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !loaded) return;
        for (const layer of options.layers) {
            const tiles = radarRef.current(layer);
            if (tiles) (map.getSource(sourceId(layer)) as RasterTileSource | undefined)?.setTiles([tiles]);
        }
    }, [radarFramePath, options.layers, loaded]);

    // the vectors: particles on a canvas of their own over the map
    const overlays = useRef(new Map<string, ParticleOverlay>());
    const pausedRef = useRef(paused);
    pausedRef.current = paused;
    useEffect(() => overlays.current.forEach((o) => o.setPaused(paused)), [paused]);
    const particleCanvases = useRef(new Map<string, HTMLCanvasElement>());
    const vectorLayers = options.layers.filter((l) => l.type === "vectors" && !l.hidden && geoList.some((g) => g.layer.id === l.id));
    useEffect(() => {
        const map = mapRef.current;
        const wanted = new Set(vectorLayers.map((l) => l.id));
        for (const [id, overlay] of overlays.current) {
            if (!wanted.has(id) || !map) {
                overlay.remove();
                overlays.current.delete(id);
            }
        }
        if (!map || !loaded) return;
        for (const state of geoStates) {
            const layer = state.layer;
            if (layer.type !== "vectors" || !wanted.has(layer.id)) continue;
            const style = { color: layer.color, opacity: layer.opacity, count: layer.particles, speed: layer.speed, colormap: layer.colormap, range: state.range };
            let overlay = overlays.current.get(layer.id);
            const canvas = particleCanvases.current.get(layer.id);
            if (!overlay && canvas) {
                overlay = new ParticleOverlay(map, canvas, style);
                overlay.setPaused(pausedRef.current);
                overlays.current.set(layer.id, overlay);
            }
            overlay?.setStyle(style);
            overlay?.setField(state.values && state.values.length === 2 ? { grid: state.access.manifest.grid, u: state.values[0], v: state.values[1] } : null);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [geoStates, loaded, vectorLayers.map((l) => JSON.stringify(l)).join("|")]);
    useEffect(
        () => () => {
            overlays.current.forEach((o) => o.remove());
            overlays.current.clear();
        },
        [],
    );

    // the pointer: the values of the geo layers under it; a click: the series of that point of the first one
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !loaded || geoList.length === 0) return;
        const move = (e: { point: { x: number; y: number }; lngLat: { lng: number; lat: number } }) => {
            const lines = valueLines(geoStatesRef.current, e.lngLat.lng, e.lngLat.lat);
            setTip(lines.length ? { x: e.point.x, y: e.point.y, lines } : null);
        };
        const leave = () => setTip(null);
        const click = (e: { lngLat: { lng: number; lat: number } }) => {
            const { lng, lat } = e.lngLat;
            const state = geoStatesRef.current.find((s) => !s.layer.hidden && indexOf(s.access.manifest.grid, lng, lat));
            if (!state) return;
            const at = indexOf(state.access.manifest.grid, lng, lat)!;
            const times = state.access.manifest.times.slice(0, 500);
            Promise.all(times.map((_, t) => readGeoTime(state.access, state.variable, t)))
                .then((all) =>
                    setSeries({
                        lon: lng,
                        lat,
                        title: state.layer.title || state.variable.name,
                        units: (state.layer.type === "field" && state.layer.units) || state.variable.units,
                        times: times.map((t) => Date.parse(t)),
                        values: all.map((values) => bilinear(state.access.manifest.grid, magnitude(values), at[0], at[1])),
                    }),
                )
                .catch((error: unknown) => console.warn("Map panel: the series could not be read:", error));
        };
        map.on("mousemove", move);
        map.on("mouseout", leave);
        map.on("click", click);
        return () => {
            map.off("mousemove", move);
            map.off("mouseout", leave);
            map.off("click", click);
        };
    }, [loaded, geoList.length]);

    return (
        <Wrap ref={wrap} $background={BACKGROUND[options.theme]} role="region" aria-label={label}>
            <div ref={container} style={{ position: "absolute", inset: 0 }} data-testid="map-canvas" />
            {vectorLayers.map((l) => (
                <canvas
                    key={l.id}
                    ref={(c) => {
                        if (c) particleCanvases.current.set(l.id, c);
                        else particleCanvases.current.delete(l.id);
                    }}
                    style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}
                    aria-hidden
                />
            ))}
            <FieldLegends states={geoStates} radar={options.layers.some((l) => l.type === "radar" && !l.hidden) ? radarFrame?.time : undefined} />
            {layerMenu && <LayerMenu layers={options.layers} onShow={(id, on) => setShown((s) => ({ ...s, [id]: on }))} />}
            <FleetLegend
                folders={fleetFolders}
                hidden={hiddenFolders}
                onShow={(key, on) =>
                    setHiddenFolders((h) => {
                        const next = new Set(h);
                        if (on) next.delete(key);
                        else next.add(key);
                        return next;
                    })
                }
            />
            {tip && <ValueTip at={tip} lines={tip.lines} width={container.current?.clientWidth} />}
            {series && <SeriesView series={{ ...series, now: shownTime }} onClose={() => setSeries(null)} />}
            {time.timeline.length > 0 && (
                <TimeBar
                    timeline={time.timeline}
                    index={time.index}
                    follow={time.follow}
                    playing={time.playing}
                    loop={time.loop}
                    onIndex={time.setIndex}
                    onFollow={time.setFollow}
                    onPlaying={time.setPlaying}
                    onLoop={time.setLoop}
                />
            )}
            {failed ? (
                <Notice role="alert">The map could not be drawn: {failed}</Notice>
            ) : !lib ? (
                <Notice>Loading the map…</Notice>
            ) : missingBase ? (
                <Notice>The base map {options.basemap} is not among those of the account: its administrator adds it in Account admin → Maps</Notice>
            ) : withoutBaseMap(options) ? (
                <FootNotice $bar={time.timeline.length > 0} role="status">No base map chosen: choose one in the settings of the panel</FootNotice>
            ) : null}
        </Wrap>
    );
};

export default MapView;
