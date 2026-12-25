// The position of an asset on the plan of its floor (docs/lugares_y_espacios.md §5): its marker is dragged, or put with
// a click. The spaces the group does not have are dim, and the asset cannot be left out of what it has. Without a base
// map: it works in installations without Internet.
import { FC, useMemo, useRef } from "react";
import L from "leaflet";
import { FeatureCollection } from "geojson";
import { Marker, useMapEvents } from "react-leaflet";
import { panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { ISpace } from "../TableColumns/spaces";
import FloorPlan from "../Utils/FloorPlan";
import { Position } from "./assetPlace";
import { iconImage } from "./iconLibrary";

const Clicks: FC<{ onClick: (p: Position) => void }> = ({ onClick }) => {
    useMapEvents({ click: (e) => onClick({ latitude: e.latlng.lat, longitude: e.latlng.lng }) });
    return null;
};

const PositionMap: FC<{
    // its floor or, without floors, its building: the first feature is the outline
    plan: FeatureCollection;
    // all those of the floor
    spaces: ISpace[];
    // those of the group; undefined: all
    available?: ReadonlySet<number>;
    spaceId: number | null;
    // where its marker is; given: false, it has no position of its own yet
    position: Position;
    given: boolean;
    icon: string;
    // false: it cannot be there, and the marker goes back
    onChange: (p: Position) => boolean;
}> = ({ plan, spaces, available, spaceId, position, given, icon, onChange }) => {
    const marker = useMemo(
        () =>
            L.divIcon({
                className: "",
                html: `<div style="width:32px;height:32px;border-radius:50%;background:${c.accent};border:2px solid #fff;box-sizing:border-box;display:flex;align-items:center;justify-content:center"><img src="${iconImage(icon, "#ffffff")}" alt="" style="width:18px;height:18px"/></div>`,
                iconSize: [32, 32],
                iconAnchor: [16, 16],
            }),
        [icon],
    );
    const selected = useMemo(() => new Set(spaceId === null ? [] : [spaceId]), [spaceId]);
    // (the click that ends a drag is not another one)
    const dragged = useRef(0);
    return (
        <div style={{ border: `1px solid ${c.border}`, borderRadius: 6 }}>
            <FloorPlan plan={plan} spaces={spaces} selected={selected} available={available} include={given ? [[position.latitude, position.longitude]] : undefined} height={260}>
                <Clicks onClick={(p) => Date.now() - dragged.current > 300 && onChange(p)} />
                <Marker
                    position={[position.latitude, position.longitude]}
                    icon={marker}
                    draggable
                    opacity={given ? 1 : 0.6}
                    eventHandlers={{
                        dragend: (e) => {
                            dragged.current = Date.now();
                            const m = e.target as L.Marker;
                            const p = m.getLatLng();
                            if (!onChange({ latitude: p.lat, longitude: p.lng })) m.setLatLng([position.latitude, position.longitude]);
                        },
                    }}
                />
            </FloorPlan>
        </div>
    );
};

export default PositionMap;
