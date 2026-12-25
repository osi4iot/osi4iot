// The position of an asset on the plan of its floor (docs/lugares_y_espacios.md §5): its marker is dragged, or put with
// a click, among the assets already there, all with the size they have in Geolocation (their icon ratio, in metres) or
// one that is seen. The spaces the group does not have are dim, and the asset cannot be left out of what it has.
// Without a base map: it works in installations without Internet.
import { FC, useMemo, useRef, useState } from "react";
import L from "leaflet";
import { FeatureCollection } from "geojson";
import { Marker, Tooltip, useMap, useMapEvents } from "react-leaflet";
import { panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { ISpace } from "../TableColumns/spaces";
import FloorPlan from "../Utils/FloorPlan";
import { AssetsAtPoint, Position } from "./assetPlace";
import { DEFAULT_ICON, iconImage } from "./iconLibrary";

const Clicks: FC<{ onClick: (p: Position) => void }> = ({ onClick }) => {
    useMapEvents({ click: (e) => onClick({ latitude: e.latlng.lat, longitude: e.latlng.lng }) });
    return null;
};

const MIN_OWN = 32;
const MIN_OTHER = 22;
const LABEL = 14;
const LABEL_WIDTH = 110;

// the diameter in pixels of a circle of some metres, with the zoom there is
const useDiameter = () => {
    const map = useMap();
    const [zoom, setZoom] = useState(() => map.getZoom());
    useMapEvents({ zoomend: () => setZoom(map.getZoom()) });
    return {
        zoom,
        diameter: (p: Position, radius: number, min: number) => {
            const y = (latitude: number) => map.project([latitude, p.longitude], zoom).y;
            return Math.max(min, Math.round(2 * Math.abs(y(p.latitude) - y(p.latitude + radius / 111320))));
        },
        point: (p: Position) => map.project([p.latitude, p.longitude], zoom),
    };
};

const circle = (svg: string, size: number, factor: number, look: string): string => {
    const icon = Math.round(Math.min(0.9, Math.max(0.2, 0.55 * factor)) * size);
    return `<div style="width:${size}px;height:${size}px;border-radius:50%;${look};box-sizing:border-box;display:flex;align-items:center;justify-content:center"><img src="${iconImage(svg, "#ffffff")}" alt="" style="width:${icon}px;height:${icon}px"/></div>`;
};
const escaped = (text: string): string => text.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

const NAMES_IN_TOOLTIP = 8;

// The assets already there, with their names where these are not over another one
const OtherAssets: FC<{ points: AssetsAtPoint[]; own: Position }> = ({ points, own }) => {
    const { diameter, point } = useDiameter();
    const drawn = points.map((list) => {
        const [first] = list;
        return { list, first, at: point(first), size: diameter(first, first.iconRadio, MIN_OTHER) };
    });
    const mine = point(own);
    const taken = [...drawn.map((d) => ({ x: d.at.x, y: d.at.y, w: d.size, h: d.size })), { x: mine.x, y: mine.y, w: MIN_OWN, h: MIN_OWN }];
    return (
        <>
            {drawn.map(({ list, first, at, size }) => {
                const more = list.length > 1 ? ` +${list.length - 1}` : "";
                const name = `${first.description}${more}`;
                const box = { x: at.x, y: at.y + size / 2 + LABEL / 2 + 2, w: Math.min(LABEL_WIDTH, name.length * 6.5), h: LABEL - 2 };
                const free = !taken.some((t) => Math.abs(t.x - box.x) < (t.w + box.w) / 2 && Math.abs(t.y - box.y) < (t.h + box.h) / 2);
                if (free) taken.push(box);
                const label = free
                    ? `<div style="position:absolute;top:${size + 2}px;left:50%;transform:translateX(-50%);max-width:${LABEL_WIDTH}px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:11px/${LABEL}px Arial;color:${c.text};text-shadow:0 0 3px #000,0 0 3px #000">${escaped(name)}</div>`
                    : "";
                return (
                    <Marker
                        key={first.id}
                        position={[first.latitude, first.longitude]}
                        keyboard={false}
                        icon={L.divIcon({
                            className: "",
                            html: circle(first.iconSvgString || DEFAULT_ICON.asset.svg, size, first.iconSizeFactor, `background:#5b6470;border:1px solid ${c.textMuted};opacity:0.9`) + label,
                            iconSize: [size, size],
                            iconAnchor: [size / 2, size / 2],
                        })}
                    >
                        <Tooltip>
                            {list.slice(0, NAMES_IN_TOOLTIP).map((a) => (
                                <div key={a.id}>{a.description}</div>
                            ))}
                            {list.length > NAMES_IN_TOOLTIP && <div>and {list.length - NAMES_IN_TOOLTIP} more</div>}
                        </Tooltip>
                    </Marker>
                );
            })}
        </>
    );
};

const OwnAsset: FC<{
    position: Position;
    given: boolean;
    icon: string;
    iconRadio: number;
    iconSizeFactor: number;
    onDragged: () => void;
    onChange: (p: Position) => boolean;
}> = ({ position, given, icon, iconRadio, iconSizeFactor, onDragged, onChange }) => {
    const { diameter } = useDiameter();
    const size = diameter(position, iconRadio, MIN_OWN);
    const marker = useMemo(
        () =>
            L.divIcon({
                className: "",
                html: circle(icon, size, iconSizeFactor, `background:${c.accent};border:2px solid #fff`),
                iconSize: [size, size],
                iconAnchor: [size / 2, size / 2],
            }),
        [icon, size, iconSizeFactor],
    );
    return (
        <Marker
            position={[position.latitude, position.longitude]}
            icon={marker}
            draggable
            zIndexOffset={1000}
            opacity={given ? 1 : 0.6}
            eventHandlers={{
                dragend: (e) => {
                    onDragged();
                    const m = e.target as L.Marker;
                    const p = m.getLatLng();
                    if (!onChange({ latitude: p.lat, longitude: p.lng })) m.setLatLng([position.latitude, position.longitude]);
                },
            }}
        />
    );
};

const PositionMap: FC<{
    // its floor or, without floors, its building: the first feature is the outline
    plan: FeatureCollection;
    // all those of the floor
    spaces: ISpace[];
    // those of the group; undefined: all
    available?: ReadonlySet<number>;
    spaceId: number | null;
    // the assets already there
    others: AssetsAtPoint[];
    // where its marker is; given: false, it has no position of its own yet
    position: Position;
    given: boolean;
    icon: string;
    // as in Geolocation: the radius of its circle in metres, and the size of the icon in it
    iconRadio: number;
    iconSizeFactor: number;
    // false: it cannot be there, and the marker goes back
    onChange: (p: Position) => boolean;
}> = ({ plan, spaces, available, spaceId, others, position, given, icon, iconRadio, iconSizeFactor, onChange }) => {
    const selected = useMemo(() => new Set(spaceId === null ? [] : [spaceId]), [spaceId]);
    // (the click that ends a drag is not another one)
    const dragged = useRef(0);
    const avoid = [
        ...others.map(([a]) => ({ latitude: a.latitude, longitude: a.longitude, radius: a.iconRadio, minPixels: MIN_OTHER / 2 + LABEL })),
        { ...position, radius: iconRadio, minPixels: MIN_OWN / 2 },
    ];
    return (
        <FloorPlan plan={plan} spaces={spaces} selected={selected} available={available} include={given ? [[position.latitude, position.longitude]] : undefined} avoid={avoid}>
            <Clicks onClick={(p) => Date.now() - dragged.current > 300 && onChange(p)} />
            <OtherAssets points={others} own={position} />
            <OwnAsset
                position={position}
                given={given}
                icon={icon}
                iconRadio={iconRadio}
                iconSizeFactor={iconSizeFactor}
                onDragged={() => {
                    dragged.current = Date.now();
                }}
                onChange={onChange}
            />
        </FloorPlan>
    );
};

export default PositionMap;
