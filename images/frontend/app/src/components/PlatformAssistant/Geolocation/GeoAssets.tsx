import { FC } from "react";
import { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import GeoAsset from "./GeoAsset";
import { IAsset } from "../TableColumns/assetsColumns";
import { IAssetType } from "../TableColumns/assetTypesColumns";
import { findAssetType } from "./typeLookup";

interface GeoAssetsProps {
    assetTypeDataArray: IAssetType[];
    assetDataArray: IAsset[];
    assetSelected: IAsset | null;
    selectAsset: (assetSelected: IAsset | null) => void;
    digitalTwinsState: IDigitalTwinState[];
    sensorsState: ISensorState[];
    // opens the Viewer of the digital twin of an asset; false: it has none
    openAsset: (asset: IAsset) => boolean;
}


const GeoAssets: FC<GeoAssetsProps> = (
    {
        assetTypeDataArray,
        assetDataArray,
        assetSelected,
        selectAsset,
        digitalTwinsState,
        sensorsState,
        openAsset,
    }) => {

    return (
        <>
            {
                assetDataArray.map(asset => {
                    return <GeoAsset
                        key={asset.id}
                        assetTypeData={findAssetType(assetTypeDataArray, asset)}
                        assetData={asset}
                        assetSelected={assetSelected}
                        selectAsset={selectAsset}
                        digitalTwinsState={digitalTwinsState}
                        sensorsState={sensorsState}
                        openAsset={openAsset}
                    />
                })
            }
        </>
    )
}

export default GeoAssets;