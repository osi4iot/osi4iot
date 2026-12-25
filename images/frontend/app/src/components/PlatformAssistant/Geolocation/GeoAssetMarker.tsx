import { findAssetType } from "./typeLookup";
import { FC, useEffect, useState } from "react";
import { Marker } from "react-leaflet";
import { StyledTooltip as Tooltip } from "./Tooltip";
import { IAssetType } from "../TableColumns/assetTypesColumns";
import { IAsset } from "../TableColumns/assetsColumns";
import { AssetIconMarker } from "./AssetIconMarker";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import { IOrgOfGroupsManaged } from "../TableColumns/orgsOfGroupsManagedColumns";
import { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import { floorsOfSite, MapPlaces, placesOfOrg } from "./mapPlaces";
import { findOutStatus } from "./statusTools";

interface GeoAssetMarkerProps {
    asset: IAsset;
    selectAsset: (assetSelected: IAsset | null) => void;
    selectAssetMarker: (select: boolean) => void;
    // opens the Viewer of its digital twin; false: it has none
    openAsset: (asset: IAsset) => boolean;
    assetTypes: IAssetType[];
    places: MapPlaces;
    // its site: that of the floor it starts in, or the main one of its organization
    siteId: number | null;
    selectPlace: (org: IOrgOfGroupsManaged | null, site: IBuilding | null, floor: IFloor | null) => void;
    groupsManaged: IGroupManaged[];
    digitalTwinsState: IDigitalTwinState[];
    sensorsState: ISensorState[];
}

const GeoAssetMarker: FC<GeoAssetMarkerProps> = ({
    asset,
    selectAsset,
    selectAssetMarker,
    openAsset,
    assetTypes,
    places,
    siteId,
    selectPlace,
    groupsManaged,
    digitalTwinsState,
    sensorsState,
}) => {
    const own = placesOfOrg(places, asset.orgId);
    const assetOrg = own?.org;
    const assetGroup = groupsManaged.find((group) => group.id === asset.groupId);
    const [status, setStatus] = useState("unknown");
    const sensorStateFiltered = sensorsState.filter((sensor) => sensor.assetId === asset.id);

    useEffect(() => {
        const assetsStateFiltered = digitalTwinsState.filter((digitalTwin) => digitalTwin.assetId === asset.id);
        const status = findOutStatus(assetsStateFiltered, sensorStateFiltered);
        setStatus(status);
    }, [asset, digitalTwinsState, sensorStateFiltered]);

    const clickHandler = () => {
        if (openAsset(asset)) return;
        const floors = floorsOfSite(own, siteId ?? undefined);
        const floor = floors.find((f) => f.floor.id === asset.floorId) ?? floors[0];
        selectPlace(assetOrg ?? null, own?.sites.find((site) => site.id === siteId) ?? null, floor?.floor ?? null);
        selectAssetMarker(true);
        selectAsset(asset);
    };

    return (
        <Marker
            position={[asset.latitude, asset.longitude]}
            eventHandlers={{ click: clickHandler }}
            icon={AssetIconMarker(
                status,
                findAssetType(assetTypes, asset).markerSvgString
            )}
        >
            <Tooltip sticky opacity={1}>
                <span style={{ fontWeight: "bold" }}>{`Asset_${asset.assetUid}`}</span>
                <br />
                Org: {assetOrg?.acronym} - Group: {assetGroup?.acronym}
                <br />
                Description: {asset.description}
                <br />
                Type: {asset.assetType}
                <br />
                Status: <span style={{ fontWeight: "bold" }}>{status.charAt(0).toUpperCase() + status.slice(1)}</span>
            </Tooltip>
        </Marker>
    );
};

export default GeoAssetMarker;
