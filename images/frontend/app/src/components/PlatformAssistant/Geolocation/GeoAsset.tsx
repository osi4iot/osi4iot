import { FC, useEffect, useMemo, useRef, useState } from "react";
import { Circle, useMap } from "react-leaflet";
import { StyledTooltip as Tooltip } from "./Tooltip";
import { LatLngTuple } from "leaflet";
import { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import { findOutStatus, STATUS_ALERTING, STATUS_OK, STATUS_PENDING } from "./statusTools";
import calcGeoBounds from "../../../tools/calcGeoBounds";
import { IAsset } from "../TableColumns/assetsColumns";

import { AssetSvgImages } from "./AssetSvgImages";
import { IAssetType } from "../TableColumns/assetTypesColumns";

interface GeoAssetProps {
    assetTypeData: IAssetType;
    assetData: IAsset;
    assetSelected: IAsset | null;
    selectAsset: (assetSelected: IAsset | null) => void;
    digitalTwinsState: IDigitalTwinState[];
    sensorsState: ISensorState[];
    // opens the Viewer of the digital twin of an asset; false: it has none
    openAsset: (asset: IAsset) => boolean;
}

const GeoAsset: FC<GeoAssetProps> = ({
    assetTypeData,
    assetData,
    assetSelected,
    selectAsset,
    digitalTwinsState,
    sensorsState,
    openAsset,
}) => {
    const [status, setStatus] = useState("unknown");
    const [fillColor, setFillColor] = useState(STATUS_OK);
    const map = useMap();
    const sensorStateFiltered = sensorsState.filter((sensor) => sensor.assetId === assetData.id);
    const tooltipRef = useRef<any>(null);
    const isSelected = assetSelected?.id === assetData.id;

    useEffect(() => {
        const assetsStateFiltered = digitalTwinsState.filter((digitalTwin) => digitalTwin.assetId === assetData.id);
        const status = findOutStatus(assetsStateFiltered, sensorStateFiltered);
        setStatus(status);
        if (status === "ok") setFillColor(STATUS_OK);
        else if (status === "pending") setFillColor(STATUS_PENDING);
        else if (status === "alerting") setFillColor(STATUS_ALERTING);
    }, [assetData, digitalTwinsState, sensorStateFiltered]);

    const outerBounds = useMemo(
        () => calcGeoBounds(assetData.longitude, assetData.latitude, assetData.iconRadio * 0.001),
        [assetData],
    );
    const bounds = useMemo(
        () =>
            calcGeoBounds(
                assetData.longitude,
                assetData.latitude,
                assetData.iconSizeFactor * assetData.iconRadio * 0.00045,
            ),
        [assetData],
    );

    useEffect(() => {
        if (assetSelected && assetSelected.id === assetData.id) {
            map.fitBounds(outerBounds as LatLngTuple[]);
        }
    }, [assetData, assetSelected, outerBounds, map]);

    useEffect(() => {
        if (isSelected && tooltipRef.current) {
            const tooltip = tooltipRef.current;
            if (tooltip._map) {
                tooltip._map.closeTooltip(tooltip);
            }
        }
    }, [isSelected]);

    const clickHandler = () => {
        if (tooltipRef.current?._map) {
            tooltipRef.current._map.closeTooltip(tooltipRef.current);
        }
        if (openAsset(assetData)) return;
        // without a digital twin: the map goes to it
        selectAsset(assetData);
        map.fitBounds(outerBounds as LatLngTuple[]);
    };

    useEffect(() => {
        if (assetSelected?.id === assetData.id) map.fitBounds(outerBounds as LatLngTuple[]);
    }, [assetSelected, assetData, outerBounds, map]);

    return (
        <Circle
            center={[assetData.latitude, assetData.longitude]}
            pathOptions={{ stroke: false, fillOpacity: 0 }}
            radius={assetData.iconRadio}
            eventHandlers={{ click: clickHandler }}
        >
            <AssetSvgImages
                key={`${assetData.id}-${status}`}
                status={status}
                assetId={assetData.id}
                iconSvgString={assetTypeData.iconSvgString}
                assetSelected={assetSelected as IAsset}
                fillColor={fillColor}
                bounds={bounds as LatLngTuple[]}
                outerBounds={outerBounds as LatLngTuple[]}
                imageRef={null}
            />
            <Tooltip
                ref={tooltipRef}
                sticky
                opacity={isSelected ? 0 : 1} // ← ocultar en vez de desmontar
            >
                <span style={{ fontWeight: "bold" }}>{`Asset_${assetData.assetUid}`}</span>
                <br />
                Description: {assetData.description}
                <br />
                Type: {assetData.assetType}
                <br />
                Status: <span style={{ fontWeight: "bold" }}>{status.charAt(0).toUpperCase() + status.slice(1)}</span>
            </Tooltip>
        </Circle>
    );
};

export default GeoAsset;
