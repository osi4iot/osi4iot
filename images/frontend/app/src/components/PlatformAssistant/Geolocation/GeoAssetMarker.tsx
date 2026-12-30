import { FC, useEffect, useState } from "react";
import { Marker, useMap } from "react-leaflet";
import { StyledTooltip as Tooltip } from "./Tooltip";
import { IAsset } from "../TableColumns/assetsColumns";
import { AssetIconMarker } from "./AssetIconMarker";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import { floorsOfSite, OrgPlaces } from "./mapPlaces";
import { findOutStatus } from "./statusTools";

interface GeoAssetMarkerProps {
    asset: IAsset;
    selectAsset: (assetSelected: IAsset | null) => void;
    selectAssetMarker: (select: boolean) => void;
    // opens the Viewer of its digital twin; false: it has none
    openAsset: (asset: IAsset) => boolean;
    own: OrgPlaces | undefined;
    // that of one that moves: the site of the floor it starts in, or the main one. null: it stays out of the sites
    siteId: Id | null;
    selectPlace: (site: IBuilding | null, floor: IFloor | null) => void;
    groups: IGroupManaged[];
    digitalTwinsState: IDigitalTwinState[];
    sensorsState: ISensorState[];
}

const GeoAssetMarker: FC<GeoAssetMarkerProps> = ({
    asset,
    selectAsset,
    selectAssetMarker,
    openAsset,
    own,
    siteId,
    selectPlace,
    groups,
    digitalTwinsState,
    sensorsState,
}) => {
    const map = useMap();
    const assetGroup = groups.find((group) => group.id === asset.groupId);
    const [status, setStatus] = useState("unknown");
    const sensorStateFiltered = sensorsState.filter((sensor) => sensor.assetId === asset.id);

    useEffect(() => {
        const assetsStateFiltered = digitalTwinsState.filter((digitalTwin) => digitalTwin.assetId === asset.id);
        const status = findOutStatus(assetsStateFiltered, sensorStateFiltered);
        setStatus(status);
    }, [asset, digitalTwinsState, sensorStateFiltered]);

    const clickHandler = () => {
        if (openAsset(asset)) return;
        if (siteId === null) {
            map.setView([asset.latitude, asset.longitude], Math.max(map.getZoom(), 15));
            return;
        }
        const floors = floorsOfSite(own, siteId);
        const floor = floors.find((f) => f.floor.id === asset.floorId) ?? floors[0];
        selectPlace(own?.sites.find((site) => site.id === siteId) ?? null, floor?.floor ?? null);
        selectAssetMarker(true);
        selectAsset(asset);
    };

    return (
        <Marker
            position={[asset.latitude, asset.longitude]}
            eventHandlers={{ click: clickHandler }}
            icon={AssetIconMarker(status, asset.markerSvgString ?? "", asset.iconSvgString ?? "")}
        >
            <Tooltip sticky opacity={1}>
                <span style={{ fontWeight: "bold" }}>{`Asset_${asset.assetUid}`}</span>
                <br />
                Group: {assetGroup?.acronym}
                <br />
                Description: {asset.description}
                <br />
                Geolocation type: {asset.assetType}
                <br />
                Status: <span style={{ fontWeight: "bold" }}>{status.charAt(0).toUpperCase() + status.slice(1)}</span>
            </Tooltip>
        </Marker>
    );
};

export default GeoAssetMarker;
