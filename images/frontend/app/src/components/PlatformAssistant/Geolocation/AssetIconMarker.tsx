import L from "leaflet";
import { generateAssetMarker } from "../../../tools/generateAssetMarker";

export const AssetIconMarker = (
    assetStatus: string,
    markerSvgString: string,
    iconSvgString: string
) => {
    const iconUrl = generateAssetMarker(assetStatus, markerSvgString, iconSvgString);
    const iconMarker = L.icon({
        iconUrl,
        iconRetinaUrl: iconUrl,
        iconAnchor: [25, 50],
        iconSize: [50, 50],
        className: "leaflet-icon"
    });
    return iconMarker;
}