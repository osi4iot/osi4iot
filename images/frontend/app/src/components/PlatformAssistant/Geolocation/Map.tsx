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
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import GeoBuildings from "./GeoBuildings";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import GeoFloor from "./GeoFloor";
import { boundsOfChoice, floorsOfSite, MapPlaces, OrgPlaces, Spots, statusOfAssets } from "./mapPlaces";
import PlaceBox from "./PlaceBox";
import { IAsset } from "../TableColumns/assetsColumns";
import { IAssetType } from "../TableColumns/assetTypesColumns";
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

// Shows what is chosen when it changes: the space, the floor or the site (without a site, GeoBuildings shows them all). An
// asset shows itself (GeoAsset); leaving it does not move the map.
const FrameChoice: FC<{
    places: MapPlaces;
    orgId?: number;
    siteId?: number;
    floorId?: number;
    spaceId?: number;
    groupId?: number;
    withAsset: boolean;
}> = ({
    places,
    orgId,
    siteId,
    floorId,
    spaceId,
    groupId,
    withAsset,
}) => {
    const map = useMap();
    const latest = useRef({ places, withAsset });
    latest.current = { places, withAsset };
    useEffect(() => {
        if (latest.current.withAsset) return;
        const bounds = orgId === undefined || siteId === undefined ? null : boundsOfChoice(latest.current.places, { orgId, siteId, floorId, spaceId, groupId });
        if (bounds) map.fitBounds(bounds as LatLngTuple[]);
    }, [map, orgId, siteId, floorId, spaceId, groupId]);
    return null;
};

interface MapProps {
    places: MapPlaces;
    // those of the organization of the session
    own: OrgPlaces | undefined;
    spots: Spots;
    allAssets: IAsset[];
    // those shown: all those of the organization, or the one chosen in the menu
    groups: IGroupManaged[];
    assetTypes: IAssetType[];
    assets: IAsset[];
    assetsWithMarker: IAsset[];
    buildingSelected: IBuilding | null;
    floorSelected: IFloor | null;
    selectPlace: (site: IBuilding | null, floor: IFloor | null) => void;
    spaceSelected: number | null;
    selectSpace: (spaceId: number | null) => void;
    groupSelected: IGroupManaged | null;
    assetSelected: IAsset | null;
    assetMarkerSelected: boolean;
    selectAsset: (assetSelected: IAsset | null) => void;
    selectAssetMarker: (select: boolean) => void;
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
    resetBuildingSelection: () => void;
    digitalTwinsState: IDigitalTwinState[];
    sensorsState: ISensorState[];
    // opens the Viewer of the digital twin of an asset; false: it has none
    openAsset: (asset: IAsset) => boolean;
}

const Map: FC<MapProps> = ({
    places,
    own,
    spots,
    allAssets,
    groups,
    assetTypes,
    assets,
    assetsWithMarker,
    buildingSelected,
    floorSelected,
    selectPlace,
    spaceSelected,
    selectSpace,
    groupSelected,
    assetSelected,
    assetMarkerSelected,
    selectAsset,
    selectAssetMarker,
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
    resetBuildingSelection,
    digitalTwinsState,
    sensorsState,
    openAsset,
}) => {
    const floorHere = floorsOfSite(own, buildingSelected?.id).find((f) => f.floor.id === floorSelected?.id);
    const statusOf = (test: (asset: IAsset) => boolean) => statusOfAssets(allAssets.filter(test), digitalTwinsState, sensorsState);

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
                own={own}
                spots={spots}
                allAssets={allAssets}
                buildingSelected={buildingSelected}
                floorSelected={floorSelected}
                selectPlace={selectPlace}
                groups={groups}
                digitalTwinsState={digitalTwinsState}
                sensorsState={sensorsState}
                assetTypes={assetTypes}
                assetsWithMarker={assetsWithMarker}
                selectAsset={selectAsset}
                assetMarkerSelected={assetMarkerSelected}
                selectAssetMarker={selectAssetMarker}
                openAsset={openAsset}
            />
            {own && floorHere && (
                <GeoFloor
                    key={floorHere.floor.id}
                    floor={floorHere}
                    orgId={own.org.id}
                    places={places}
                    spots={spots}
                    groups={groups}
                    groupSelected={groupSelected}
                    spaceSelected={spaceSelected}
                    selectSpace={selectSpace}
                    assets={assets}
                    allAssets={allAssets}
                    assetTypes={assetTypes}
                    assetSelected={assetSelected}
                    selectAsset={selectAsset}
                    selectAssetMarker={selectAssetMarker}
                    digitalTwinsState={digitalTwinsState}
                    sensorsState={sensorsState}
                    openAsset={openAsset}
                />
            )}
            <FrameChoice
                places={places}
                orgId={own?.org.id}
                siteId={buildingSelected?.id}
                floorId={floorSelected?.id}
                spaceId={spaceSelected ?? undefined}
                groupId={groupSelected?.id}
                withAsset={assetSelected !== null}
            />
            <ControlsContainer>
                <ZoomControls
                    initialOuterBounds={initialOuterBounds}
                    refreshAll={refreshAll}
                    resetBuildingSelection={resetBuildingSelection}
                />
                <PlaceBox
                    own={own}
                    spots={spots}
                    assets={assets}
                    statusOf={statusOf}
                    site={buildingSelected}
                    floor={floorSelected}
                    spaceId={spaceSelected}
                    asset={assetSelected}
                    selectPlace={selectPlace}
                    selectSpace={selectSpace}
                    selectAsset={selectAsset}
                />
            </ControlsContainer>
            <MapViewMemory />
        </MapContainerStyled>
    );
};

export default Map;
