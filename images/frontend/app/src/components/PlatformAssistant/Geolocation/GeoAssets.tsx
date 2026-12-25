import { FC } from "react";
import { IDigitalTwin } from "../TableColumns/digitalTwinsColumns";
import { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import { IDigitalTwinGltfData } from "../DigitalTwin3DViewer/ViewerTools/ViewerUtils";
import GeoAsset from "./GeoAsset";
import { IAsset } from "../TableColumns/assetsColumns";
import { ISensor } from "../TableColumns/sensorsColumns";
import { IAssetType } from "../TableColumns/assetTypesColumns";
import { findAssetType } from "./typeLookup";
import { ISensorType } from "../TableColumns/sensorTypesColumns";

interface GeoAssetsProps {
    assetTypeDataArray: IAssetType[];
    assetDataArray: IAsset[];
    assetSelected: IAsset | null;
    selectAsset: (assetSelected: IAsset | null) => void;
    sensorTypeDataArray: ISensorType[];
    sensorDataArray: ISensor[];
    sensorSelected: ISensor | null;
    selectSensor: (sensorSelected: ISensor | null) => void;
    digitalTwins: IDigitalTwin[];
    digitalTwinSelected: IDigitalTwin | null;
    selectDigitalTwin: (digitalTwinSelected: IDigitalTwin | null) => void;
    digitalTwinsState: IDigitalTwinState[];
    sensorsState: ISensorState[];
    // opens the Viewer of the digital twin of an asset; false: it has none
    openAsset: (asset: IAsset) => boolean;
    openDigitalTwin3DViewer: (digitalTwinGltfData: IDigitalTwinGltfData) => void;
    setGlftDataLoading: (gtGlftDataLoading: boolean) => void;
    setGltfFileDownloadProgress: (gltfFileDownloadProgress: number) => void;
    setAssetWithCameraSelected: (selected: boolean) => void;
    setSensorWithCameraSelected: (selected: boolean) => void;
}


const GeoAssets: FC<GeoAssetsProps> = (
    {
        assetTypeDataArray,
        assetDataArray,
        assetSelected,
        selectAsset,
        sensorTypeDataArray,
        sensorDataArray,
        sensorSelected,
        selectSensor,
        digitalTwins,
        digitalTwinSelected,
        selectDigitalTwin,
        digitalTwinsState,
        sensorsState,
        openAsset,
        openDigitalTwin3DViewer,
        setGlftDataLoading,
        setGltfFileDownloadProgress,
        setAssetWithCameraSelected,
        setSensorWithCameraSelected,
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
                        sensorTypeDataArray={sensorTypeDataArray}
                        sensorDataArray={sensorDataArray}
                        sensorSelected={sensorSelected}
                        selectSensor={selectSensor}
                        digitalTwins={digitalTwins}
                        digitalTwinSelected={digitalTwinSelected}
                        selectDigitalTwin={selectDigitalTwin}
                        digitalTwinsState={digitalTwinsState}
                        sensorsState={sensorsState}
                        openAsset={openAsset}
                        openDigitalTwin3DViewer={openDigitalTwin3DViewer}
                        setGlftDataLoading={setGlftDataLoading}
                        setGltfFileDownloadProgress={setGltfFileDownloadProgress}
                        setAssetWithCameraSelected={setAssetWithCameraSelected}
                        setSensorWithCameraSelected={setSensorWithCameraSelected}
                    />
                })
            }
        </>
    )
}

export default GeoAssets;