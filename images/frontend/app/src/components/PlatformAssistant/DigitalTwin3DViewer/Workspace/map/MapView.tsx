// The map of a Map panel (mapPanel.ts): MapLibre (loaded when a map is first shown) with a base map of the platform and
// the panel's layers over it (mapOverlays.ts). The points and the GeoJSON of the messages are changed in their sources
// as the messages arrive, a few times a second at most.
import { FC, useEffect, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import type { FeatureCollection } from "geojson";
import type { GeoJSONSource, Map as MapLibreMap, StyleSpecification } from "maplibre-gl";
import type { LiveValueStore } from "../liveValues";
import type { BaseMap } from "./baseMapsApi";
import { MapAsset, initialData, overlayStyle, pointsData, sourceId, withOverlays } from "./mapOverlays";
import { MapLayer, MapOptions, MapView as MapViewSettings, featuresOf, mapTopics, pointsOf, valueAt } from "./mapPanel";
import { BACKGROUND, baseMapSourceUrl, mapStyle, pmtilesProtocol } from "./mapStyle";

type MapLibre = typeof import("maplibre-gl");

let loading: Promise<MapLibre> | null = null;
// MapLibre and its styles, once; with the protocol of the base maps
export const loadMapLibre = (): Promise<MapLibre> => {
    if (!loading) {
        loading = Promise.all([import("maplibre-gl"), import("maplibre-gl/dist/maplibre-gl.css")]).then(([module]) => {
            const lib = ((module as unknown as { default?: MapLibre }).default ?? module) as MapLibre;
            lib.addProtocol("pmtiles", pmtilesProtocol().tile);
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

    .maplibregl-ctrl-attrib {
        font-size: 10px;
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
}

export const MapView: FC<MapViewProps> = ({ options, baseMaps, store, assets, onViewChange, goTo, label = "Map", baseMapsLoaded = true }) => {
    const container = useRef<HTMLDivElement>(null);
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
    const base = baseMaps.find((m) => m.name === options.basemap);
    const missingBase = !!options.basemap && baseMapsLoaded && !base;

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
        const overlays = overlayStyle(options, (layer) => latest.current.get(layer.id) ?? initialData(layer, assets));
        return withOverlays(mapStyle(base, options.theme), overlays);
        // the URL of the base map is not part of its style (mapStyle.ts): a new one does not change it
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [options.layers, options.theme, base?.name, assets]);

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
        // a tile, a font or a service that fails: in the console, the map goes on with the rest
        map.on("error", (event) => console.warn("Map panel:", event.error?.message ?? event));
        mapRef.current = map;
        if (goToRef.current) go(map, goToRef.current);
        const resize = new ResizeObserver(() => map.resize());
        resize.observe(container.current);
        return () => {
            resize.disconnect();
            map.remove();
            mapRef.current = null;
            setLoaded(false);
        };
        // the style and the view of its start: changes go through the effects below
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [lib]);

    // the style changes: only what changed (diff)
    useEffect(() => {
        mapRef.current?.setStyle(style, { diff: true });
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

    return (
        <Wrap $background={BACKGROUND[options.theme]} role="region" aria-label={label}>
            <div ref={container} style={{ position: "absolute", inset: 0 }} data-testid="map-canvas" />
            {failed ? (
                <Notice role="alert">The map could not be drawn: {failed}</Notice>
            ) : !lib ? (
                <Notice>Loading the map…</Notice>
            ) : missingBase ? (
                <Notice>The base map {options.basemap} is not on the platform: add it with 'osi4iot maps add'</Notice>
            ) : null}
        </Wrap>
    );
};

export default MapView;
