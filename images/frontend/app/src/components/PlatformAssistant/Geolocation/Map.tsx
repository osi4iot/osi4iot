import { FC, useCallback, useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { MapContainer, TileLayer, useMap, useMapEvents } from "react-leaflet";
import styled from "styled-components";
import { MdZoomOutMap } from "react-icons/md";
import { RiZoomInLine, RiZoomOutLine } from "react-icons/ri";
import { FaRedo } from "react-icons/fa";
import { LatLngTuple } from "leaflet";
import icon from "leaflet/dist/images/marker-icon.png";
import iconShadow from "leaflet/dist/images/marker-shadow.png";
import { IOrgManaged } from "../TableColumns/organizationsManagedColumns";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import { IOrgOfGroupsManaged } from "../TableColumns/orgsOfGroupsManagedColumns";
import { IDigitalTwin } from "../TableColumns/digitalTwinsColumns";
import { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import GeoBuildings from "./GeoBuildings";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import GeoFloor from "./GeoFloor";
import { boundsOfChoice, floorsOfSite, floorToEnter, groupHasFloor, MapPlaces, placesOfOrg, Spots, statusOfAssets } from "./mapPlaces";
import { floorLabel } from "../PlatformAdminOptions/sitesModel";
import { IDigitalTwinGltfData } from "../DigitalTwin3DViewer/ViewerTools/ViewerUtils";
import { useWindowWidth } from "@react-hook/window-size";
import { IAsset } from "../TableColumns/assetsColumns";
import { ISensor } from "../TableColumns/sensorsColumns";
import { IAssetType } from "../TableColumns/assetTypesColumns";
import { ISensorType } from "../TableColumns/sensorTypesColumns";
import { getUiValue, setUiValue } from "../../../state/uiStore";

const MapContainerStyled = styled(MapContainer)`
    background-color: #212121;

    &.leaflet-container {
        background: #212121;
        outline: 0;
    }
`;

const TileLayerStyled = styled(TileLayer as any)`
    filter: grayscale(100%) invert(100%);
`;

let DefaultIcon = L.icon({
    iconUrl: icon,
    iconAnchor: [12, 41],
    shadowUrl: iconShadow,
});

L.Marker.prototype.options.icon = DefaultIcon;

const ControlsContainer = styled.div`
    background-color: green;
    width: 100%;
`;

const ZoomControlContainer = styled.div`
    position: absolute;
    z-index: 1000;
    left: 0;
    top: 0;
    margin: 15px;
    padding: 10px 0;
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    align-items: flex-start;
    // border: 3px solid #2c3235;
    border: 2px solid #3274d9;
    border-radius: 15px;
    background-color: #202226;
`;

const RiZoomInLineStyled = styled(RiZoomInLine as any)`
    font-size: 30px;
    color: white;
`;

const RiZoomOutLineStyled = styled(RiZoomOutLine as any)`
    font-size: 30px;
    color: white;
`;

const MdZoomOutMapStyled = styled(MdZoomOutMap as any)`
    font-size: 30px;
    color: white;
`;

const FaRedoStyled = styled(FaRedo as any)`
    font-size: 22px;
    color: white;
`;

const ZoomControlItem = styled.div`
    background-color: #202226;
    padding: 3px;
    margin: 3px 5px;
    width: 35px;
    height: 35px;
    display: flex;
    justify-content: center;
    align-items: center;

    &:hover {
        cursor: pointer;

        & ${RiZoomInLineStyled} {
            color: #3274d9;
        }

        & ${RiZoomOutLineStyled} {
            color: #3274d9;
        }

        & ${MdZoomOutMapStyled} {
            color: #3274d9;
        }

        & ${FaRedoStyled} {
            color: #3274d9;
        }
    }
`;

const findOuterBounds = (bounds: L.LatLngBounds) => {
    const minLatitude = bounds.getSouthWest().lat;
    const minLongitude = bounds.getSouthWest().lng;
    const maxLatitude = bounds.getNorthEast().lat;
    const maxLongitude = bounds.getNorthEast().lng;
    const outerBounds = [
        [minLatitude, minLongitude],
        [maxLatitude, maxLongitude],
    ];
    return outerBounds;
};

interface ZoomFrameControlProps {
    initialOuterBounds: number[][];
    resetBuildingSelection: () => void;
    refreshAll: () => void;
}

const ZoomControls: FC<ZoomFrameControlProps> = ({ initialOuterBounds, resetBuildingSelection, refreshAll }) => {
    const map = useMap();

    const clickZoomInHandler = () => {
        map.zoomIn();
    };

    const clickZoomOutHandler = () => {
        map.zoomOut();
    };

    const clickZoomFrameHandler = () => {
        map.fitBounds(initialOuterBounds as LatLngTuple[]);
        resetBuildingSelection();
    };

    const clickReloadHandler = () => {
        refreshAll();
        map.fitBounds(initialOuterBounds as LatLngTuple[]);
        resetBuildingSelection();
    };

    return (
        <ZoomControlContainer>
            <ZoomControlItem onClick={clickZoomInHandler}>
                <RiZoomInLineStyled />
            </ZoomControlItem>
            <ZoomControlItem onClick={clickZoomOutHandler}>
                <RiZoomOutLineStyled />
            </ZoomControlItem>
            <ZoomControlItem onClick={clickZoomFrameHandler}>
                <MdZoomOutMapStyled />
            </ZoomControlItem>
            <ZoomControlItem onClick={clickReloadHandler}>
                <FaRedoStyled />
            </ZoomControlItem>
        </ZoomControlContainer>
    );
};

interface ComponentsControlContainerProps {
    isMobile: boolean;
}

const ComponentsControlContainer = styled.div<ComponentsControlContainerProps>`
    position: absolute;
    z-index: 1000;
    right: 0;
    top: 0;
    width: ${(props) => (props.isMobile ? "260px" : "350px")};
    margin: 15px;
    padding: 10px;
    border: 2px solid #3274d9;
    border-radius: 15px;
    background-color: #202226;
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    align-items: center;
`;

const ComponentControlContainer = styled.div`
    margin: 7px 10px;
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    align-items: flex-start;
    width: 100%;
`;

const ComponentSelection = styled.div`
    display: flex;
    justify-content: space-between;
    width: 100%;
`;

const ComponentLabel = styled.div`
    margin: 0 0 2px 6px;
    font-size: 14px;
    width: calc(100% - 6px);
`;

const SelectionButton = styled.button`
    font-size: 14px;
    border: 2px solid #2c3235;
    border-radius: 10px;
    background-color: #0c0d0f;
    color: white;
    cursor: pointer;
    padding: 5px 20px;
    width: 80px;
    &:hover {
        color: #3274d9;
        border: 2px solid #3274d9;
    }
`;

const ComponentName = styled.div`
    height: 30px;
    font-size: 14px;
    background-color: #0c0d0f;
    border: 2px solid #2c3235;
    padding: 5px;
    margin-left: 2px;
    color: white;
    width: 240px;
`;

interface OrgsControlProps {
    orgSelected: IOrgManaged | null;
    selectOrgOption: () => void;
}

const OrgsControl: FC<OrgsControlProps> = ({ orgSelected, selectOrgOption }) => {
    const clickHandler = () => {
        selectOrgOption();
    };

    return (
        <ComponentControlContainer>
            <ComponentLabel>Organization:</ComponentLabel>
            <ComponentSelection>
                <ComponentName>{orgSelected ? orgSelected.acronym : ""}</ComponentName>
                <SelectionButton onClick={clickHandler}>Select</SelectionButton>
            </ComponentSelection>
        </ComponentControlContainer>
    );
};

const ChoiceSelect = styled.select`
    height: 30px;
    width: calc(100% - 4px);
    margin-left: 2px;
    padding: 0 5px;
    font-size: 14px;
    background-color: #0c0d0f;
    border: 2px solid #2c3235;
    border-radius: 0;
    color: white;
    cursor: pointer;

    &:focus-visible {
        outline: none;
        border-color: #3274d9;
    }
`;

interface Choice {
    id: number;
    label: string;
    status: string;
}

const COLOR_OF_STATUS: Record<string, string> = { pending: "#f79520", alerting: "#ff4040" };

// A site, a floor or a group, chosen on the map itself: each one with its state
const ChoiceControl: FC<{
    label: string;
    // the option of none
    none: string;
    // none can be chosen again
    clearable?: boolean;
    choices: Choice[];
    value: number | null;
    onChange: (id: number | null) => void;
}> = ({ label, none, clearable = false, choices, value, onChange }) => {
    const chosen = choices.find((choice) => choice.id === value);
    return (
        <ComponentControlContainer>
            <ComponentLabel>{label}:</ComponentLabel>
            <ChoiceSelect
                aria-label={label}
                value={chosen?.id ?? ""}
                style={{ color: COLOR_OF_STATUS[chosen?.status ?? ""] }}
                onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
            >
                <option value="" disabled={!clearable} style={{ color: "white" }}>
                    {none}
                </option>
                {choices.map((choice) => (
                    <option key={choice.id} value={choice.id} style={{ color: COLOR_OF_STATUS[choice.status] ?? "white" }}>
                        {choice.label}
                        {choice.status === "ok" ? "" : ` (${choice.status})`}
                    </option>
                ))}
            </ChoiceSelect>
        </ComponentControlContainer>
    );
};

interface AssetsControlProps {
    assetSelected: IAsset | null;
    selectAssetOption: () => void;
}

const AssetsControl: FC<AssetsControlProps> = ({ assetSelected, selectAssetOption }) => {
    const clickHandler = () => {
        selectAssetOption();
    };

    return (
        <ComponentControlContainer>
            <ComponentLabel>Asset:</ComponentLabel>
            <ComponentSelection>
                <ComponentName>{assetSelected?.description ?? ""}</ComponentName>
                <SelectionButton onClick={clickHandler}>Select</SelectionButton>
            </ComponentSelection>
        </ComponentControlContainer>
    );
};

interface MapEventProps {
    setNewOuterBounds: (outerBounds: number[][]) => void;
}

const MapEvents: FC<MapEventProps> = ({ setNewOuterBounds }) => {
    const map = useMapEvents({
        zoomend: () => {
            const bounds = map.getBounds();
            const newOuterBounds = findOuterBounds(bounds);
            setNewOuterBounds(newOuterBounds);
        },
        dragend: () => {
            const bounds = map.getBounds();
            const newOuterBounds = findOuterBounds(bounds);
            setNewOuterBounds(newOuterBounds);
        },
    });
    return null;
};

// Vista del mapa (centro y zoom) que se recupera al volver a él: al cambiar de capa o al cerrar el visor
// 3D el mapa se desmonta y, al montarse, los elementos seleccionados (edificio, grupo, activo) vuelven a
// encuadrarse. Este componente va el último dentro del mapa: sus efectos se ejecutan después de los de
// los demás y deja el mapa donde lo tenía el usuario. HomeOptions la borra cuando vuelve a encuadrar
// el mapa a propósito (al cerrar el visor de un activo con geolocalización dinámica).
export const MAP_VIEW_KEY = "home.mapView";
interface MapView {
    center: [number, number];
    zoom: number;
}

const MapViewMemory: FC = () => {
    const map = useMap();
    useEffect(() => {
        const saved = getUiValue<MapView | null>(MAP_VIEW_KEY);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const save = () => {
            const center = map.getCenter();
            setUiValue(MAP_VIEW_KEY, { center: [center.lat, center.lng], zoom: map.getZoom() });
        };
        if (saved) {
            // después de los encuadres de los demás componentes al montarse (y de sus animaciones)
            map.whenReady(() => {
                timer = setTimeout(() => {
                    map.stop();
                    map.setView(saved.center, saved.zoom, { animate: false });
                    map.on("moveend", save);
                }, 0);
            });
        } else {
            map.on("moveend", save);
        }
        return () => {
            if (timer) clearTimeout(timer);
            map.off("moveend", save);
        };
    }, [map]);
    return null;
};

// Shows what is chosen when it changes: the spaces of the group, the floor, the site or those of the organization. An
// asset shows itself (GeoAsset); leaving it does not move the map.
const FrameChoice: FC<{ places: MapPlaces; orgId?: number; siteId?: number; floorId?: number; groupId?: number; withAsset: boolean }> = ({
    places,
    orgId,
    siteId,
    floorId,
    groupId,
    withAsset,
}) => {
    const map = useMap();
    const latest = useRef({ places, withAsset });
    latest.current = { places, withAsset };
    useEffect(() => {
        if (latest.current.withAsset) return;
        const bounds = orgId === undefined ? null : boundsOfChoice(latest.current.places, { orgId, siteId, floorId, groupId });
        if (bounds) map.fitBounds(bounds as LatLngTuple[]);
    }, [map, orgId, siteId, floorId, groupId]);
    return null;
};

interface MapProps {
    buildings: IBuilding[];
    places: MapPlaces;
    spots: Spots;
    allAssets: IAsset[];
    groupsManaged: IGroupManaged[];
    assetTypes: IAssetType[];
    assets: IAsset[];
    assetsWithMarker: IAsset[];
    sensorTypes: ISensorType[];
    sensors: ISensor[];
    digitalTwins: IDigitalTwin[];
    buildingSelected: IBuilding | null;
    floorSelected: IFloor | null;
    orgSelected: IOrgOfGroupsManaged | null;
    selectPlace: (org: IOrgOfGroupsManaged | null, site: IBuilding | null, floor: IFloor | null) => void;
    groupSelected: IGroupManaged | null;
    selectGroup: (groupSelected: IGroupManaged | null) => void;
    assetSelected: IAsset | null;
    assetMarkerSelected: boolean;
    selectAsset: (assetSelected: IAsset | null) => void;
    selectAssetMarker: (select: boolean) => void;
    sensorSelected: ISensor | null;
    selectSensor: (sensorSelected: ISensor | null) => void;
    digitalTwinSelected: IDigitalTwin | null;
    selectDigitalTwin: (digitalTwinsSelected: IDigitalTwin | null) => void;
    refreshBuildings: () => void;
    refreshFloors: () => void;
    refreshOrgsOfGroupsManaged: () => void;
    refreshGroupsManaged: () => void;
    refreshAssetTypes: () => void;
    refreshAssets: () => void;
    refreshAssetS3Folders: () => void;
    refreshAssetsWithMarker: () => void;
    refreshSensors: () => void;
    refreshDigitalTwins: () => void;
    initialOuterBounds: number[][];
    outerBounds: number[][];
    setNewOuterBounds: (outerBounds: number[][]) => void;
    selectOrgOption: () => void;
    selectAssetOption: () => void;
    resetBuildingSelection: () => void;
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

const Map: FC<MapProps> = ({
    buildings,
    places,
    spots,
    allAssets,
    groupsManaged,
    assetTypes,
    assets,
    assetsWithMarker,
    sensorTypes,
    sensors,
    digitalTwins,
    buildingSelected,
    floorSelected,
    orgSelected,
    selectPlace,
    groupSelected,
    selectGroup,
    assetSelected,
    assetMarkerSelected,
    selectAsset,
    selectAssetMarker,
    sensorSelected,
    selectSensor,
    digitalTwinSelected,
    selectDigitalTwin,
    refreshBuildings,
    refreshFloors,
    refreshOrgsOfGroupsManaged,
    refreshGroupsManaged,
    refreshAssetTypes,
    refreshAssets,
    refreshAssetS3Folders,
    refreshAssetsWithMarker,
    refreshSensors,
    refreshDigitalTwins,
    initialOuterBounds,
    outerBounds,
    setNewOuterBounds,
    selectOrgOption,
    selectAssetOption,
    resetBuildingSelection,
    digitalTwinsState,
    sensorsState,
    openAsset,
    openDigitalTwin3DViewer,
    setGlftDataLoading,
    setGltfFileDownloadProgress,
    setAssetWithCameraSelected,
    setSensorWithCameraSelected,
}) => {
    const windowWidth = useWindowWidth();
    const isMobile = windowWidth < 768;

    const own = placesOfOrg(places, orgSelected?.id);
    const floorsHere = floorsOfSite(own, buildingSelected?.id);
    const floorHere = floorsHere.find((f) => f.floor.id === floorSelected?.id);
    const groupsOfOrg = groupsManaged.filter((group) => group.orgId === orgSelected?.id);
    const assetsOfOrg = allAssets.filter((asset) => asset.orgId === orgSelected?.id);
    const statusOf = (test: (asset: IAsset) => boolean) => statusOfAssets(assetsOfOrg.filter(test), digitalTwinsState, sensorsState);

    const refreshAll = useCallback(() => {
        refreshBuildings();
        refreshFloors();
        refreshOrgsOfGroupsManaged();
        refreshGroupsManaged();
        refreshAssetTypes();
        refreshAssets();
        refreshAssetS3Folders();
        refreshAssetsWithMarker();
        refreshSensors();
        refreshDigitalTwins();
    }, [
        refreshBuildings,
        refreshFloors,
        refreshOrgsOfGroupsManaged,
        refreshGroupsManaged,
        refreshAssetTypes,
        refreshAssets,
        refreshAssetS3Folders,
        refreshAssetsWithMarker,
        refreshSensors,
        refreshDigitalTwins,
    ]);

    return (
        <MapContainerStyled maxZoom={30} scrollWheelZoom={true} zoomControl={false} doubleClickZoom={false}>
            <TileLayerStyled
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            />
            <MapEvents setNewOuterBounds={setNewOuterBounds} />
            <GeoBuildings
                outerBounds={outerBounds}
                buildings={buildings}
                places={places}
                spots={spots}
                allAssets={allAssets}
                buildingSelected={buildingSelected}
                floorSelected={floorSelected}
                orgSelected={orgSelected}
                selectPlace={selectPlace}
                groupsManaged={groupsManaged}
                digitalTwinsState={digitalTwinsState}
                sensorsState={sensorsState}
                assetTypes={assetTypes}
                assetsWithMarker={assetsWithMarker}
                selectAsset={selectAsset}
                assetMarkerSelected={assetMarkerSelected}
                selectAssetMarker={selectAssetMarker}
                openAsset={openAsset}
            />
            {orgSelected && floorHere && (
                <GeoFloor
                    key={floorHere.floor.id}
                    floor={floorHere}
                    orgId={orgSelected.id}
                    places={places}
                    spots={spots}
                    groups={groupsOfOrg}
                    groupSelected={groupSelected}
                    assets={assets}
                    allAssets={allAssets}
                    assetTypes={assetTypes}
                    assetSelected={assetSelected}
                    selectAsset={selectAsset}
                    selectAssetMarker={selectAssetMarker}
                    sensorTypes={sensorTypes}
                    sensors={sensors}
                    sensorSelected={sensorSelected}
                    selectSensor={selectSensor}
                    digitalTwins={digitalTwins}
                    digitalTwinSelected={digitalTwinSelected}
                    selectDigitalTwin={selectDigitalTwin}
                    digitalTwinsState={digitalTwinsState}
                    sensorsState={sensorsState}
                    openAsset={openAsset}
                    openDigitalTwin3DViewer={openDigitalTwin3DViewer}
                    setGlftDataLoading={setGlftDataLoading}
                    setGltfFileDownloadProgress={setGltfFileDownloadProgress}
                    setAssetWithCameraSelected={setAssetWithCameraSelected}
                    setSensorWithCameraSelected={setSensorWithCameraSelected}
                />
            )}
            <FrameChoice
                places={places}
                orgId={orgSelected?.id}
                siteId={buildingSelected?.id}
                floorId={floorSelected?.id}
                groupId={groupSelected?.id}
                withAsset={assetSelected !== null}
            />
            <ControlsContainer>
                <ZoomControls
                    initialOuterBounds={initialOuterBounds}
                    refreshAll={refreshAll}
                    resetBuildingSelection={resetBuildingSelection}
                />
                <ComponentsControlContainer isMobile={isMobile}>
                    <OrgsControl orgSelected={orgSelected} selectOrgOption={selectOrgOption} />
                    {own && own.sites.length > 1 && (
                        <ChoiceControl
                            label="Site"
                            none="Choose a site"
                            choices={own.sites.map((site) => ({ id: site.id, label: site.name, status: statusOf((a) => spots[a.id]?.siteId === site.id) }))}
                            value={buildingSelected?.id ?? null}
                            onChange={(id) => selectPlace(own.org, own.sites.find((site) => site.id === id) ?? null, floorToEnter(own, id ?? undefined))}
                        />
                    )}
                    {own && buildingSelected && (floorsHere.length > 1 || buildingSelected.kind !== "land") && (
                        <ChoiceControl
                            label="Floor"
                            none={floorsHere.length ? "Choose a floor" : "It has no floors"}
                            choices={floorsHere.map((f) => ({ id: f.floor.id, label: floorLabel(f.floor), status: statusOf((a) => spots[a.id]?.floorId === f.floor.id) }))}
                            value={floorSelected?.id ?? null}
                            onChange={(id) => selectPlace(own.org, buildingSelected, floorsHere.find((f) => f.floor.id === id)?.floor ?? null)}
                        />
                    )}
                    {floorHere && (
                        <ChoiceControl
                            label="Group"
                            none="All the groups"
                            clearable
                            choices={groupsOfOrg
                                .filter((group) => groupHasFloor(places, group.id, floorHere.floor.id))
                                .map((group) => ({ id: group.id, label: group.acronym, status: statusOf((a) => a.groupId === group.id) }))}
                            value={groupSelected?.id ?? null}
                            onChange={(id) => selectGroup(groupsOfOrg.find((group) => group.id === id) ?? null)}
                        />
                    )}
                    {floorHere && <AssetsControl assetSelected={assetSelected} selectAssetOption={selectAssetOption} />}
                </ComponentsControlContainer>
            </ControlsContainer>
            <MapViewMemory />
        </MapContainerStyled>
    );
};

export default Map;
