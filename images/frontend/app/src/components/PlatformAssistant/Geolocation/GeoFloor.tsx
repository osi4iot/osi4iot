// The floor chosen in the Geolocation page (docs/lugares_y_espacios.md §5): its spaces with their names, each one with
// the color of the worst state of its assets, and its assets. A group is a filter: its spaces stand out and only its
// assets are seen.
import { FC, useMemo } from "react";
import { GeoJSON, LayerGroup, useMap } from "react-leaflet";
import { LatLngTuple } from "leaflet";
import { areaOf } from "../../../tools/placeGeometry";
import { GroupFloor } from "../GroupAdminOptions/assetPlace";
import { IDigitalTwinGltfData } from "../DigitalTwin3DViewer/ViewerTools/ViewerUtils";
import { IAsset } from "../TableColumns/assetsColumns";
import { IAssetType, isTemplateOfOrg } from "../TableColumns/assetTypesColumns";
import { IDigitalTwin } from "../TableColumns/digitalTwinsColumns";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import { ISensor } from "../TableColumns/sensorsColumns";
import { ISensorType } from "../TableColumns/sensorTypesColumns";
import { SpaceNames } from "../Utils/FloorPlan";
import GeoAssets from "./GeoAssets";
import type { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import { MapPlaces, seenInFloor, Spots, statusOfAssets } from "./mapPlaces";
import { StyledTooltip as Tooltip } from "./Tooltip";

const FILL: Record<string, string> = { ok: "#3e3f3b", pending: "#f79520", alerting: "#ff4040" };
const SELECTED = "#3274d9";
const NORMAL = "#9c9a9a";
const NAMES_IN_TOOLTIP = 5;

const listed = (names: string[]): string =>
    names.length > NAMES_IN_TOOLTIP ? `${names.slice(0, NAMES_IN_TOOLTIP).join(", ")} and ${names.length - NAMES_IN_TOOLTIP} more` : names.join(", ");

interface GeoFloorProps {
    floor: GroupFloor;
    orgId: number;
    places: MapPlaces;
    spots: Spots;
    // those of the organization the user sees
    groups: IGroupManaged[];
    groupSelected: IGroupManaged | null;
    // with a circle on the plan: the root ones
    assets: IAsset[];
    // also the subassets: for the state of the spaces
    allAssets: IAsset[];
    assetTypes: IAssetType[];
    assetSelected: IAsset | null;
    selectAsset: (assetSelected: IAsset | null) => void;
    selectAssetMarker: (select: boolean) => void;
    sensorTypes: ISensorType[];
    sensors: ISensor[];
    sensorSelected: ISensor | null;
    selectSensor: (sensorSelected: ISensor | null) => void;
    digitalTwins: IDigitalTwin[];
    digitalTwinSelected: IDigitalTwin | null;
    selectDigitalTwin: (digitalTwinSelected: IDigitalTwin | null) => void;
    digitalTwinsState: IDigitalTwinState[];
    sensorsState: ISensorState[];
    // opens the Viewer of the digital twin of an asset; false: it has none
    openAsset: (asset: IAsset) => boolean;
    openDigitalTwin3DViewer: (digitalTwinGltfData: IDigitalTwinGltfData) => void;
    setGlftDataLoading: (gtGlftDataLoading: boolean) => void;
    setGltfFileDownloadProgress: (gltfFileDownloadProgress: number) => void;
    setAssetWithCameraSelected: (selected: boolean) => void;
    setSensorWithCameraSelected: (selected: boolean) => void;
}

const GeoFloor: FC<GeoFloorProps> = ({
    floor,
    orgId,
    places,
    spots,
    groups,
    groupSelected,
    assets,
    allAssets,
    assetTypes,
    assetSelected,
    selectAsset,
    selectAssetMarker,
    sensorTypes,
    sensors,
    ...ofAssets
}) => {
    const { digitalTwinsState, sensorsState } = ofAssets;
    const map = useMap();
    const { id: floorId, geoJsonData } = floor.floor;
    // the largest first: a hall may surround rooms, which are clicked over it
    const spaces = useMemo(() => [...floor.spaces].sort((a, b) => areaOf(b.geometry) - areaOf(a.geometry)), [floor]);
    const ofGroup = groupSelected ? places.floorsOfGroup[groupSelected.id]?.find((f) => f.floor.id === floorId) : undefined;
    const seen = (a: IAsset): boolean => a.orgId === orgId && (!groupSelected || a.groupId === groupSelected.id) && seenInFloor(spots[a.id], floor.floor);
    const assetTypesOfOrg = useMemo(() => assetTypes.filter((t) => isTemplateOfOrg(t, orgId)), [assetTypes, orgId]);
    const sensorTypesOfOrg = useMemo(() => sensorTypes.filter((t) => t.orgId === orgId), [sensorTypes, orgId]);

    // (the one chosen by its marker, wherever it is)
    const drawn = assets.filter((a) => seen(a) || a.id === assetSelected?.id);

    const goTo = (bounds: number[][] | null | undefined) => {
        if (bounds) map.fitBounds(bounds as LatLngTuple[]);
        selectAsset(null);
        selectAssetMarker(false);
    };

    return (
        <LayerGroup>
            {/* the whole floor: also the spaces that the groups of the user do not have, without name */}
            <GeoJSON
                data={geoJsonData}
                style={{ color: ofGroup?.whole ? SELECTED : NORMAL, weight: 1.5, opacity: 0.5, fillColor: FILL.ok, fillOpacity: 0.2 }}
                eventHandlers={{ click: () => goTo(floor.floor.outerBounds) }}
            />
            {spaces.map((s) => {
                const inside = allAssets.filter((a) => spots[a.id]?.spaceId === s.id && seen(a));
                const status = statusOfAssets(inside, digitalTwinsState, sensorsState);
                const wrong = inside
                    .map((a) => ({ name: a.description, status: statusOfAssets([a], digitalTwinsState, sensorsState) }))
                    .filter((a) => a.status !== "ok");
                const chosen = !!ofGroup && ofGroup.spaces.some((x) => x.id === s.id);
                const dim = !!groupSelected && !chosen;
                const owners = groups.filter((g) => places.floorsOfGroup[g.id]?.some((f) => f.spaces.some((x) => x.id === s.id)));
                return (
                    <GeoJSON
                        key={s.id}
                        data={s.geometry}
                        style={{ color: chosen ? SELECTED : NORMAL, weight: chosen ? 3 : 2, opacity: dim ? 0.4 : 1, fillColor: FILL[status] ?? FILL.ok, fillOpacity: dim ? 0.1 : 0.5 }}
                        eventHandlers={{ click: () => goTo(s.outerBounds) }}
                    >
                        <Tooltip sticky>
                            <span style={{ fontWeight: "bold" }}>{s.name}</span>
                            <br />
                            {owners.length === 1 ? "Group" : "Groups"}: {listed(owners.map((g) => g.acronym))}
                            {["alerting", "pending"].map((state) => {
                                const names = wrong.filter((a) => a.status === state).map((a) => a.name);
                                return names.length ? (
                                    <div key={state} style={{ color: FILL[state] }}>
                                        {state === "alerting" ? "Alerting" : "Pending"}: {listed(names)}
                                    </div>
                                ) : null;
                            })}
                        </Tooltip>
                    </GeoJSON>
                );
            })}
            <SpaceNames spaces={spaces} avoid={drawn.map((a) => ({ latitude: a.latitude, longitude: a.longitude, radius: a.iconRadio }))} />
            <GeoAssets
                {...ofAssets}
                assetTypeDataArray={assetTypesOfOrg}
                assetDataArray={drawn}
                assetSelected={assetSelected}
                selectAsset={selectAsset}
                sensorTypeDataArray={sensorTypesOfOrg}
                sensorDataArray={sensors}
            />
        </LayerGroup>
    );
};

export default GeoFloor;
