import { FC } from "react";
import { LatLngTuple } from 'leaflet';
import { SVGOverlay } from 'react-leaflet';
import { IAsset } from "../TableColumns/assetsColumns";
import { PLATE, iconImage, iconLook } from "../../../tools/iconColors";
import { CustomSVGOverlay } from "./svg_assets_overlay/CustomSVGOverlay";

const SELECTED = "#3274d9";
const NON_SELECTED = "#9c9a9a";

export const setAssetCircleColor = (assetId: number, assetSelected: IAsset | null): string => {
    let color = NON_SELECTED;
    if (assetSelected && assetId === assetSelected.id) {
        return SELECTED;
    }
    return color;
}

interface AssetSvgImagesProps {
    status: string,
    iconSvgString: string,
    assetId: number,
    assetSelected: IAsset | null,
    fillColor: string;
    bounds: LatLngTuple[];
    outerBounds: LatLngTuple[];
    imageRef: React.MutableRefObject<undefined> | null;
}

export const AssetSvgImages: FC<AssetSvgImagesProps> = ({
    status,
    iconSvgString,
    assetId,
    assetSelected,
    fillColor,
    bounds,
    outerBounds,
    imageRef = null
}) => {
    const look = iconLook(iconSvgString);
    if (look.own) {
        // its colours are its own: the state is the ring around it, and the asset chosen has another one outside
        return (
            <>
                <SVGOverlay attributes={{ viewBox: "0 0 600 600" }} bounds={outerBounds}>
                    <circle fill={PLATE} stroke={fillColor} strokeWidth="36" cx="300" cy="300" r="258" />
                    <circle fill="none" stroke={setAssetCircleColor(assetId, assetSelected)} strokeWidth={assetId === assetSelected?.id ? 16 : 5} cx="300" cy="300" r="286" />
                </SVGOverlay>
                <SVGOverlay bounds={bounds}>
                    <image href={iconImage(iconSvgString, fillColor, false)} width="100%" height="100%" />
                </SVGOverlay>
            </>
        );
    }
    return (
        <>
            <SVGOverlay attributes={{ viewBox: "0 0 600 600", fill: fillColor }} bounds={outerBounds as LatLngTuple[]}>
                <circle
                    fill="#555555"
                    stroke={setAssetCircleColor(assetId, assetSelected)}
                    strokeWidth="5"
                    cx="300"
                    cy="300"
                    r="290"
                />
            </SVGOverlay >
            {look.written ? (
                <SVGOverlay bounds={bounds}>
                    <image href={iconImage(iconSvgString, fillColor)} width="100%" height="100%" />
                </SVGOverlay>
            ) : (
                <CustomSVGOverlay
                    svgString={iconSvgString}
                    fillColor={fillColor}
                    backgroundColor="#555555"
                    bounds={bounds}
                    imageRef={imageRef}
                />
            )}
        </>
    )
};