import { FC, useEffect } from "react";
import { useMap, LayerGroup } from 'react-leaflet';
import { LatLngTuple } from 'leaflet';
import { MapPlaces, Spots } from "./mapPlaces";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import GeoBuildingWithState from "./GeoBuildingWithState";
import { IOrgOfGroupsManaged } from "../TableColumns/orgsOfGroupsManagedColumns";
import { IAssetType } from "../TableColumns/assetTypesColumns";
import { IAsset } from "../TableColumns/assetsColumns";
import GeoAssetMarker from "./GeoAssetMarker";


interface GeoBuildingsProps {
    outerBounds: number[][];
    buildings: IBuilding[];
    places: MapPlaces;
    spots: Spots;
    allAssets: IAsset[];
    buildingSelected: IBuilding | null;
    floorSelected: IFloor | null;
    orgSelected: IOrgOfGroupsManaged | null;
    selectPlace: (org: IOrgOfGroupsManaged | null, site: IBuilding | null, floor: IFloor | null) => void;
    groupsManaged: IGroupManaged[];
    digitalTwinsState: IDigitalTwinState[];
    sensorsState: ISensorState[];
    assetTypes: IAssetType[];
    assetsWithMarker: IAsset[];
    selectAsset: (assetSelected: IAsset | null) => void;
    assetMarkerSelected: boolean;
    selectAssetMarker: (select: boolean) => void;
    openAsset: (asset: IAsset) => boolean;
}

const GeoBuildings: FC<GeoBuildingsProps> = ({
    outerBounds,
    buildings,
    places,
    spots,
    allAssets,
    buildingSelected,
    floorSelected,
    orgSelected,
    selectPlace,
    groupsManaged,
    digitalTwinsState,
    sensorsState,
    assetTypes,
    assetsWithMarker,
    selectAsset,
    assetMarkerSelected,
    selectAssetMarker,
    openAsset,
}) => {
    const map = useMap();

    useEffect(() => {
        if (!buildingSelected) {
            map.fitBounds(outerBounds as LatLngTuple[]);
        }
    }, [map, outerBounds, buildingSelected]);

    return (
        <LayerGroup>
            {
                buildings.map(building =>
                    <GeoBuildingWithState
                        key={building.id}
                        buildingData={building}
                        places={places}
                        spots={spots}
                        allAssets={allAssets}
                        floorSelected={floorSelected}
                        buildingSelected={buildingSelected}
                        orgSelected={orgSelected}
                        selectPlace={selectPlace}
                        digitalTwinsState={digitalTwinsState}
                        sensorsState={sensorsState}
                    />
                )
            }
            {
                assetsWithMarker.map(asset =>
                    !assetMarkerSelected &&
                    <GeoAssetMarker
                        key={asset.id}
                        asset={asset}
                        places={places}
                        siteId={spots[asset.id]?.siteId ?? null}
                        selectAsset={selectAsset}
                        selectAssetMarker={selectAssetMarker}
                        openAsset={openAsset}
                        assetTypes={assetTypes}
                        selectPlace={selectPlace}
                        groupsManaged={groupsManaged}
                        digitalTwinsState={digitalTwinsState}
                        sensorsState={sensorsState}
                    />
                )
            }
        </LayerGroup>
    )
}

export default GeoBuildings;
