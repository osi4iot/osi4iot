import { FC, useEffect } from "react";
import { useMap, LayerGroup } from "react-leaflet";
import { LatLngTuple } from "leaflet";
import { OrgPlaces, Spots } from "./mapPlaces";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import GeoBuildingWithState from "./GeoBuildingWithState";
import { IAssetType } from "../TableColumns/assetTypesColumns";
import { IAsset } from "../TableColumns/assetsColumns";
import GeoAssetMarker from "./GeoAssetMarker";

interface GeoBuildingsProps {
    outerBounds: number[][];
    own: OrgPlaces | undefined;
    spots: Spots;
    allAssets: IAsset[];
    buildingSelected: IBuilding | null;
    floorSelected: IFloor | null;
    selectPlace: (site: IBuilding | null, floor: IFloor | null) => void;
    groups: IGroupManaged[];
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
    own,
    spots,
    allAssets,
    buildingSelected,
    floorSelected,
    selectPlace,
    groups,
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
            {own?.sites.map((building) => (
                <GeoBuildingWithState
                    key={building.id}
                    building={building}
                    own={own}
                    spots={spots}
                    allAssets={allAssets}
                    floorSelected={floorSelected}
                    buildingSelected={buildingSelected}
                    selectPlace={selectPlace}
                    digitalTwinsState={digitalTwinsState}
                    sensorsState={sensorsState}
                />
            ))}
            {!assetMarkerSelected &&
                assetsWithMarker.map((asset) => (
                    <GeoAssetMarker
                        key={asset.id}
                        asset={asset}
                        own={own}
                        siteId={spots[asset.id]?.siteId ?? null}
                        selectAsset={selectAsset}
                        selectAssetMarker={selectAssetMarker}
                        openAsset={openAsset}
                        assetTypes={assetTypes}
                        selectPlace={selectPlace}
                        groups={groups}
                        digitalTwinsState={digitalTwinsState}
                        sensorsState={sensorsState}
                    />
                ))}
        </LayerGroup>
    );
};

export default GeoBuildings;
