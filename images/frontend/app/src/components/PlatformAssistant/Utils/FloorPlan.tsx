// The plan of a floor or of a land (docs/lugares_y_espacios.md §5): its outline and its spaces with their names, each
// one when it fits in its space with the zoom there is (otherwise, in the tooltip). Without a base map: it works in
// installations without Internet.
import { FC, ReactNode, useEffect, useMemo, useState } from "react";
import L, { LatLngBoundsExpression } from "leaflet";
import "leaflet/dist/leaflet.css";
import { FeatureCollection } from "geojson";
import { GeoJSON, MapContainer, Marker, Tooltip, useMap, useMapEvents } from "react-leaflet";
import { panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { areaOf, labelFits, PlaceShape, pointIn } from "../../../tools/placeGeometry";

export interface PlanSpace {
    id: number;
    name: string;
    geometry: PlaceShape;
}

const FONT = 11;
const measure = (() => {
    let context: CanvasRenderingContext2D | null | undefined;
    return (text: string): number => {
        if (context === undefined) {
            context = document.createElement("canvas").getContext("2d");
            if (context) context.font = `${FONT}px Arial`;
        }
        return context ? context.measureText(text).width : text.length * FONT * 0.6;
    };
})();

const escaped = (text: string): string => text.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

// a circle drawn on the plan, its radius in metres
export interface PlanCircle {
    latitude: number;
    longitude: number;
    radius: number;
    // it is not drawn smaller than this
    minPixels?: number;
}

// The names of the spaces, chosen again at each zoom. A name goes above or below what is drawn in the middle of its space
export const SpaceNames: FC<{ spaces: PlanSpace[]; avoid?: PlanCircle[] }> = ({ spaces, avoid = [] }) => {
    const map = useMap();
    const [zoom, setZoom] = useState(() => map.getZoom());
    useMapEvents({ zoomend: () => setZoom(map.getZoom()) });
    const labels = useMemo(
        () =>
            spaces.map((s) => ({
                ...s,
                at: pointIn(s.geometry),
                width: measure(s.name) + 6,
            })),
        [spaces],
    );
    const height = FONT + 4;
    const circles = avoid.map((a) => {
        const p = map.project([a.latitude, a.longitude], zoom);
        const north = map.project([a.latitude + a.radius / 111320, a.longitude], zoom);
        return { x: p.x, y: p.y, r: Math.max(Math.abs(p.y - north.y), a.minPixels ?? 0) };
    });
    const placed = labels.flatMap((s) => {
        const p = map.project([s.at[1], s.at[0]], zoom);
        const over = (y: number) => circles.filter((q) => Math.hypot(Math.max(0, Math.abs(q.x - p.x) - s.width / 2), Math.max(0, Math.abs(q.y - y) - height / 2)) < q.r);
        const shift = Math.max(0, ...over(p.y).map((q) => q.r + Math.abs(q.y - p.y))) + height / 2 + 2;
        for (const y of [p.y, p.y - shift, p.y + shift]) {
            if (over(y).length) continue;
            const at = map.unproject([p.x, y], zoom);
            const corner = map.unproject([p.x + s.width, y + height], zoom);
            if (labelFits(s.geometry, [at.lng, at.lat], Math.abs(corner.lng - at.lng), Math.abs(corner.lat - at.lat))) return [{ ...s, at: [at.lng, at.lat] }];
        }
        return [];
    });
    return (
        <>
            {placed.map((s) => (
                    <Marker
                        key={`${s.id} ${s.name}`}
                        position={[s.at[1], s.at[0]]}
                        interactive={false}
                        keyboard={false}
                        icon={L.divIcon({
                            className: "",
                            html: `<div style="font:${FONT}px Arial;line-height:${FONT + 4}px;color:${c.text};text-align:center;white-space:nowrap;pointer-events:none">${escaped(s.name)}</div>`,
                            iconSize: [s.width, FONT + 4],
                        })}
                    />
                ))}
        </>
    );
};

const Fit: FC<{ bounds: LatLngBoundsExpression }> = ({ bounds }) => {
    const map = useMap();
    useEffect(() => {
        map.invalidateSize();
        map.fitBounds(bounds, { padding: [16, 16] });
        // only when the plan is opened: afterwards the person moves it
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [map]);
    return null;
};

// the plan in colour: a fine grid behind it, and its outline in blue
const BLUEPRINT = {
    background:
        "linear-gradient(rgba(110, 163, 255, 0.07) 1px, transparent 1px) 0 0 / 28px 28px, linear-gradient(90deg, rgba(110, 163, 255, 0.07) 1px, transparent 1px) 0 0 / 28px 28px, radial-gradient(circle at 50% 40%, #16263f, #0d1522 75%)",
    outline: { color: "#6ea3ff", weight: 2.5, fillColor: "#3d82f0", fillOpacity: 0.14 },
};

const FloorPlan: FC<{
    // its first feature is the outline
    plan: FeatureCollection;
    spaces: PlanSpace[];
    selected?: ReadonlySet<number>;
    onSelect?: (spaceId: number) => void;
    // the others are drawn dim (all, if it is not said)
    available?: ReadonlySet<number>;
    // points it shows when it is opened, [latitude, longitude], besides the outline
    include?: [number, number][];
    height?: number | string;
    // what the names of the spaces are not written over
    avoid?: PlanCircle[];
    // the colour of each space: the plan is drawn as a blueprint, in colour (elsewhere the colour is only what is chosen)
    colorOfSpace?: (spaceId: number) => string;
    children?: ReactNode;
}> = ({ plan, spaces, selected, onSelect, available, include, height = "100%", avoid, colorOfSpace, children }) => {
    // the largest first: a hall may surround rooms, which are clicked over it
    const ordered = useMemo(() => [...spaces].sort((a, b) => areaOf(b.geometry) - areaOf(a.geometry)), [spaces]);
    const outline = plan.features[0];
    const own = useMemo(() => L.geoJSON(outline).getBounds(), [outline]);
    // (as it was opened: a point that moves does not move the plan)
    const [first] = useState(include ?? []);
    const bounds = useMemo(() => first.reduce((b, p) => b.extend(p), L.latLngBounds(own.getSouthWest(), own.getNorthEast())), [own, first]);
    return (
        <MapContainer
            // (another plan: another map, with its own bounds)
            key={bounds.toBBoxString()}
            bounds={bounds}
            maxZoom={30}
            zoomSnap={0.25}
            attributionControl={false}
            style={{ height, borderRadius: 6, background: colorOfSpace ? BLUEPRINT.background : "#212121", zIndex: 0 }}
        >
            <Fit bounds={bounds} />
            <GeoJSON key={`outline ${spaces.length}`} data={outline} interactive={false} style={colorOfSpace ? BLUEPRINT.outline : { color: "#9c9a9a", weight: 2, fillColor: "#3e3f3b", fillOpacity: 0.2 }} />
            {ordered.map((s) => {
                const chosen = selected?.has(s.id) ?? false;
                const dim = available !== undefined && !available.has(s.id);
                const own = colorOfSpace?.(s.id);
                return (
                    <GeoJSON
                        key={`${s.id} ${JSON.stringify(s.geometry).length}`}
                        data={s.geometry}
                        style={own ? { color: chosen ? "#ffffff" : own, weight: chosen ? 3 : 1.5, fillColor: own, fillOpacity: chosen ? 0.6 : 0.3, opacity: 1 } : { color: chosen ? c.accent : "#9c9a9a", weight: chosen ? 2 : 1, fillColor: chosen ? c.accent : "#5b6470", fillOpacity: chosen ? 0.35 : dim ? 0 : 0.2, opacity: dim ? 0.35 : 1 }}
                        eventHandlers={{ click: () => onSelect?.(s.id) }}
                    >
                        <Tooltip sticky>{s.name}</Tooltip>
                    </GeoJSON>
                );
            })}
            <SpaceNames spaces={spaces} avoid={avoid} />
            {children}
        </MapContainer>
    );
};

export default FloorPlan;
