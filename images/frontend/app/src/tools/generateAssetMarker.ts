import { iconLook, iconMarker, isMadeMarker } from "./iconColors";

export const generateAssetMarker = (assetStatus: string, svgString: string, iconSvgString = ""): string => {
    let backgroundColor;
    switch (assetStatus) {
        case "ok":
            backgroundColor = "#2A81CB";
            break;
        case "pending":
            backgroundColor = "#F79520";
            break;
        case "alerting":
            backgroundColor = "#FF4040";
            break;
        default:
            backgroundColor = "#2A81CB";
    }

    // an asset that has never moved has no marker of its own
    if (!svgString && iconSvgString) return "data:image/svg+xml," + encodeURIComponent(iconMarker(iconSvgString, backgroundColor));

    // made from an icon that says its colours: made again, to keep them apart from that of the state
    const look = iconSvgString && isMadeMarker(svgString) ? iconLook(iconSvgString) : null;
    if (look?.own || look?.written) return "data:image/svg+xml," + encodeURIComponent(iconMarker(iconSvgString, backgroundColor));

    const newSvgString = svgString.replace(/#2A81CB/g, backgroundColor).replace(/#2a81cb/g, backgroundColor);
    const assetMarkerUrl = "data:image/svg+xml," + encodeURIComponent(newSvgString);
    return assetMarkerUrl;
}