import { FC } from "react";
import { GeoJSON, useMap } from "react-leaflet";
import { LatLngTuple } from "leaflet";
import { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import { floorToEnter, OrgPlaces, Spots, statusOfAssets } from "./mapPlaces";
import { IAsset } from "../TableColumns/assetsColumns";
import { IBuilding } from "../TableColumns/buildingsColumns";
import BuildingTooltip from "./BuildingTooltip";
import { IFloor } from "../TableColumns/floorsColumns";
import BuildingMarker from "./BuildingMarker";

const SELECTED = "#3274d9";
const NON_SELECTED = "#9c9a9a";

interface GeoBuildingWithStateProps {
    building: IBuilding;
    own: OrgPlaces;
    spots: Spots;
    // the subassets included
    allAssets: IAsset[];
    buildingSelected: IBuilding | null;
    floorSelected: IFloor | null;
    selectPlace: (site: IBuilding | null, floor: IFloor | null) => void;
    digitalTwinsState: IDigitalTwinState[];
    sensorsState: ISensorState[];
}

const GeoBuildingWithState: FC<GeoBuildingWithStateProps> = ({
    building,
    own,
    spots,
    allAssets,
    floorSelected,
    buildingSelected,
    selectPlace,
    digitalTwinsState,
    sensorsState,
}) => {
    const map = useMap();
    const status = statusOfAssets(
        allAssets.filter((asset) => spots[asset.id]?.siteId === building.id),
        digitalTwinsState,
        sensorsState,
    );
    const isSelected = buildingSelected?.id === building.id;

    const clickHandler = () => {
        map.fitBounds(building.outerBounds as LatLngTuple[]);
        selectPlace(building, floorToEnter(own, building.id));
    };

    return (
        <GeoJSON
            data={building.geoJsonData}
            style={{
                stroke: true,
                color: isSelected ? SELECTED : NON_SELECTED,
                weight: 3,
                opacity: 1,
                fill: true,
                fillColor: "#3e3f3b",
                fillOpacity: 0.2,
            }}
            eventHandlers={{ click: clickHandler }}
        >
            {!(isSelected && floorSelected) && (
                <BuildingMarker key={`${building.id}-${status}`} building={building} status={status} role={own.org.role} clickHandler={clickHandler} />
            )}
            <BuildingTooltip buildingName={building.name} status={status} />
        </GeoJSON>
    );
};

export default GeoBuildingWithState;
