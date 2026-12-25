import { FC, useRef } from "react";
import { GeoJSON, useMap } from 'react-leaflet';
import { LatLngTuple } from 'leaflet';
import { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import { floorToEnter, MapPlaces, placesOfOrg, Spots, statusOfAssets } from "./mapPlaces";
import { IAsset } from "../TableColumns/assetsColumns";
import { IBuilding } from "../TableColumns/buildingsColumns";
import BuildingTooltip, { IOrgManagedWithStatus } from "./BuildingTooltip";
import { IFloor } from "../TableColumns/floorsColumns";
import { IOrgOfGroupsManaged } from "../TableColumns/orgsOfGroupsManagedColumns";
import BuildingMarker from "./BuildingMarker";

const SELECTED = "#3274d9";
const NON_SELECTED = "#9c9a9a";

const setOrgStyle = (isSelected: boolean) => {
    return {
        stroke: true,
        color: isSelected ? SELECTED : NON_SELECTED,
        weight: 3,
        opacity: 1,
        fill: true,
        fillColor: "#3e3f3b",
        fillOpacity: 0.2
    }
}

interface GeoBuildingWithStateProps {
    buildingData: IBuilding;
    places: MapPlaces;
    spots: Spots;
    // of all the organizations, the subassets included
    allAssets: IAsset[];
    buildingSelected: IBuilding | null;
    floorSelected: IFloor | null;
    orgSelected: IOrgOfGroupsManaged | null;
    selectPlace: (org: IOrgOfGroupsManaged | null, site: IBuilding | null, floor: IFloor | null) => void;
    digitalTwinsState: IDigitalTwinState[];
    sensorsState: ISensorState[];
}

const GeoBuildingWithState: FC<GeoBuildingWithStateProps> = (
    {
        buildingData,
        places,
        spots,
        allAssets,
        floorSelected,
        buildingSelected,
        orgSelected,
        selectPlace,
        digitalTwinsState,
        sensorsState,
    }) => {
    const geoJsonLayer = useRef(null);
    const map = useMap();
    // the organizations that have this site, each one with the state of its assets in it
    const orgsInBuilding = places.orgs.filter(o => o.sites.some(site => site.id === buildingData.id)).map(o => o.org);
    const assetsHere = allAssets.filter(asset => spots[asset.id]?.siteId === buildingData.id);
    const buildingStatus = statusOfAssets(assetsHere, digitalTwinsState, sensorsState);
    const orgsInBuildingWithStatus: IOrgManagedWithStatus[] = orgsInBuilding.map(org => ({
        ...org,
        orgStatus: statusOfAssets(assetsHere.filter(asset => asset.orgId === org.id), digitalTwinsState, sensorsState)
    }));
    const isSelected = buildingSelected?.id === buildingData.id;
    const orgHere = orgsInBuilding.some(org => org.id === orgSelected?.id) ? orgSelected : null;

    const clickHandler = () => {
        const org = orgHere ?? (orgsInBuilding.length === 1 ? orgsInBuilding[0] : null);
        map.fitBounds(buildingData.outerBounds as LatLngTuple[]);
        selectPlace(org, buildingData, org ? floorToEnter(placesOfOrg(places, org.id), buildingData.id) : null);
    }

    const styleGeoJson = (geoJsonFeature: any) => {
        return setOrgStyle(isSelected);
    }

    return (
        <GeoJSON ref={geoJsonLayer} data={buildingData.geoJsonData} style={styleGeoJson} eventHandlers={{ click: clickHandler }}>
            {
                (orgsInBuilding.length !== 0 && !(isSelected && floorSelected)) &&
                <BuildingMarker
                    key={`${buildingData.id}-${buildingStatus}`}
                    buildingStatus={buildingStatus}
                    clickHandler={clickHandler}
                    buildingLatitude={buildingData.latitude}
                    buildingLongitude={buildingData.longitude}
                    buildingName={buildingData.name}
                    orgsInBuilding={orgsInBuilding}
                    orgsInBuildingWithStatus={orgsInBuildingWithStatus}
                    orgSelected={orgHere}
                />
            }
            <BuildingTooltip buildingName={buildingData.name} orgsInBuilding={orgsInBuildingWithStatus} orgSelected={orgHere} />
        </GeoJSON >
    )
}

export default GeoBuildingWithState;