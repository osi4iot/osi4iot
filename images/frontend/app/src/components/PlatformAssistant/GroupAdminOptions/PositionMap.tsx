// The position of an asset on a map of its building (docs/grafo_assets.md §23): its marker is dragged, or put with a
// click. The space of the group is highlighted. Without a base map: it works in installations without Internet.
import { FC, useEffect, useMemo } from "react";
import L, { LatLngTuple } from "leaflet";
import "leaflet/dist/leaflet.css";
import { GeoJSON, MapContainer, Marker, useMap, useMapEvents } from "react-leaflet";
import { useTable } from "../../../state";
import { filterBuildings } from "../../../tools/filterBuildings";
import { filterFloors } from "../../../tools/filterFloors";
import { panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { iconImage } from "./iconLibrary";

export interface Position {
    latitude: number;
    longitude: number;
}

const inside = (bounds: number[][] | null | undefined): bounds is number[][] =>
    Array.isArray(bounds) && bounds.length === 2 && bounds.every((p) => Array.isArray(p) && p.every(Number.isFinite));

const Fit: FC<{ bounds: LatLngTuple[] }> = ({ bounds }) => {
    const map = useMap();
    useEffect(() => {
        map.fitBounds(bounds, { padding: [8, 8] });
        // only when the map is opened: afterwards the person moves it
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [map]);
    return null;
};

const Clicks: FC<{ onChange: (p: Position) => void }> = ({ onChange }) => {
    useMapEvents({ click: (e) => onChange({ latitude: e.latlng.lat, longitude: e.latlng.lng }) });
    return null;
};

const PositionMap: FC<{
    groupId: number;
    // null: none given yet, the marker is where the asset would be put
    position: Position | null;
    // where it goes without a position of its own (its root asset); null: the centre of the group's space
    base: Position | null;
    icon: string;
    onChange: (p: Position) => void;
}> = ({ groupId, position, base, icon, onChange }) => {
    const group = useTable("groupsManaged").find((g) => g.id === groupId);
    const org = useTable("orgsOfGroupsManaged").find((o) => o.id === group?.orgId);
    const buildings = useTable("buildings");
    const floors = useTable("floors");
    const building = useMemo(() => filterBuildings(buildings).find((b) => b.id === org?.buildingId), [buildings, org]);
    const floor = useMemo(
        () => filterFloors(floors).find((f) => f.buildingId === org?.buildingId && f.floorNumber === group?.floorNumber),
        [floors, org, group],
    );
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
    const area = [group?.outerBounds, floor?.outerBounds, building?.outerBounds].find(inside);
    const at = position ?? base ?? (area ? { latitude: (area[0][0] + area[1][0]) / 2, longitude: (area[0][1] + area[1][1]) / 2 } : null);
    if (!at) return <span className="hint">The organization has no building with a plan: write the latitude and the longitude.</span>;
    // the area and the asset, which may be out of it
    const points: LatLngTuple[] = [...((area ?? []) as LatLngTuple[]), [at.latitude, at.longitude]];
    if (points.length === 1) points.push([at.latitude + 0.0005, at.longitude + 0.0005], [at.latitude - 0.0005, at.longitude - 0.0005]);
    return (
        <>
            <MapContainer
                bounds={points}
                maxZoom={30}
                doubleClickZoom={false}
                attributionControl={false}
                style={{ height: 260, borderRadius: 6, border: `1px solid ${c.border}`, background: "#212121", zIndex: 0 }}
            >
                <Fit bounds={points} />
                <Clicks onChange={onChange} />
                {building && <GeoJSON data={building.geoJsonData} style={{ color: "#9c9a9a", weight: 2, fillColor: "#3e3f3b", fillOpacity: 0.2 }} />}
                {floor && (
                    <GeoJSON
                        data={floor.geoJsonData}
                        style={(feature) =>
                            // (the first feature of a floor is its outline: the spaces come after it)
                            floor.geoJsonData.features.indexOf(feature as never) === group?.featureIndex
                                ? { color: c.accent, weight: 2, fillColor: c.accent, fillOpacity: 0.15 }
                                : { color: "#9c9a9a", weight: 1, opacity: 0.5, fillOpacity: 0.05 }
                        }
                    />
                )}
                <Marker
                    position={[at.latitude, at.longitude]}
                    icon={marker}
                    draggable
                    opacity={position ? 1 : 0.6}
                    eventHandlers={{
                        dragend: (e) => {
                            const p = (e.target as L.Marker).getLatLng();
                            onChange({ latitude: p.lat, longitude: p.lng });
                        },
                    }}
                />
            </MapContainer>
            <span className="hint">Drag the asset to its place, or click there.</span>
        </>
    );
};

export default PositionMap;
