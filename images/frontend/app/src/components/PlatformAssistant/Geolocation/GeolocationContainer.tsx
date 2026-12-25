import React, { FC, useCallback, useEffect, useState } from 'react'
import Map, { MAP_VIEW_KEY } from './Map'
import { IGroupManaged } from '../TableColumns/groupsManagedColumns';
import { IOrgOfGroupsManaged } from '../TableColumns/orgsOfGroupsManagedColumns';
import SelectOrgOfGroupsManaged from './SelectOrgOfGroupsManaged';
import { IDigitalTwin } from '../TableColumns/digitalTwinsColumns';
import { axiosAuth, getDomainName, getProtocol } from '../../../tools/tools';
import { useAuthDispatch, useAuthState } from '../../../contexts/authContext';
import useInterval from '../../../tools/useInterval';
import { IBuilding } from '../TableColumns/buildingsColumns';
import { IFloor } from '../TableColumns/floorsColumns';
import { boundsOfChoice, floorToEnter, MapPlaces, placesOfOrg, seenInFloor, siteToEnter, Spots } from './mapPlaces';
import { setUiValue } from '../../../state/uiStore';
import { IDigitalTwinGltfData } from '../DigitalTwin3DViewer/ViewerTools/ViewerUtils';
import { getAxiosInstance } from '../../../tools/axiosIntance';
import axiosErrorHandler from '../../../tools/axiosErrorHandler';
import { IAsset } from '../TableColumns/assetsColumns';
import { ISensor } from '../TableColumns/sensorsColumns';
import SelectAsset from './SelectAsset';
import { IAssetType } from '../TableColumns/assetTypesColumns';
import { ISensorType } from '../TableColumns/sensorTypesColumns';
import { AxiosError, AxiosResponse } from 'axios';


const objectsEqual = (o1: any, o2: any): boolean => {
    if (o1 === null && o2 === null) return true;
    return typeof o1 === 'object' && Object.keys(o1).length > 0
        ? Object.keys(o1).length === Object.keys(o2).length
        && Object.keys(o1).every(p => objectsEqual(o1[p], o2[p]))
        : o1 === o2;
}

const arraysEqual = (a1: any, a2: any) => {
    return a1.length === a2.length && a1.every((o: any, idx: number) => objectsEqual(o, a2[idx]));
}

export const GEOLOCATION_OPTIONS = {
    MAP: "Map",
    SELECT_ORG: "Select org",
    SELECT_ASSET: "Select asset",
    SELECT_SENSOR: "Select sensor",
}

const domainName = getDomainName();
const protocol = getProtocol();
const urlDigitalTwinsState = `${protocol}://${domainName}/admin_api/digital_twins_state/user_managed`;
const urlSensorsState = `${protocol}://${domainName}/admin_api/sensors_state/user_managed`;

export interface IDigitalTwinState {
    orgId: number;
    groupId: number;
    assetId: number;
    digitalTwinId: number;
    state: string;
}

export interface ISensorState {
    orgId: number;
    groupId: number;
    assetId: number;
    sensorId: number;
    state: string;
}

interface GeolocationContainerProps {
    buildings: IBuilding[];
    places: MapPlaces;
    spots: Spots;
    // also the subassets and the conceptual ones: for the states
    allAssets: IAsset[];
    groupsManaged: IGroupManaged[];
    assetTypes: IAssetType[];
    assets: IAsset[];
    assetsWithMarker: IAsset[];
    sensorTypes: ISensorType[];
    sensors: ISensor[];
    digitalTwins: IDigitalTwin[];
    buildingSelected: IBuilding | null;
    floorSelected: IFloor | null;
    orgSelected: IOrgOfGroupsManaged | null;
    selectPlace: (org: IOrgOfGroupsManaged | null, site: IBuilding | null, floor: IFloor | null) => void;
    groupSelected: IGroupManaged | null;
    selectGroup: (groupSelected: IGroupManaged | null) => void;
    assetSelected: IAsset | null;
    assetMarkerSelected: boolean;
    selectAsset: (assetSelected: IAsset | null) => void;
    selectAssetMarker: (select: boolean) => void;
    sensorSelected: ISensor | null;
    selectSensor: (sensorSelected: ISensor | null) => void;
    digitalTwinSelected: IDigitalTwin | null;
    selectDigitalTwin: (digitalTwinSelected: IDigitalTwin | null) => void;
    refreshBuildings: () => void;
    refreshFloors: () => void;
    refreshOrgsOfGroupsManaged: () => void;
    refreshGroupsManaged: () => void;
    refreshAssetTypes: () => void;
    refreshAssets: () => void;
    refreshAssetS3Folders: () => void;
    refreshAssetsWithMarker: () => void;
    refreshSensors: () => void;
    refreshDigitalTwins: () => void;
    initialOuterBounds: number[][];
    outerBounds: number[][];
    setNewOuterBounds: (outerBounds: number[][]) => void;
    resetBuildingSelection: () => void;
    // opens the Viewer of the digital twin of an asset; false: it has none
    openAsset: (asset: IAsset) => boolean;
    openDigitalTwin3DViewer: (digitalTwinGltfData: IDigitalTwinGltfData) => void;
    setGlftDataLoading: (gtGlftDataLoading: boolean) => void;
    digitalTwinsState: IDigitalTwinState[];
    setDigitalTwinsState: (digitalTwinsState: IDigitalTwinState[]) => void;
    sensorsState: ISensorState[];
    setSensorsState: (sensorsState: ISensorState[]) => void;
    setGltfFileDownloadProgress: (gltfFileDownloadProgress: number) => void;
    setAssetWithCameraSelected: (selected: boolean) => void;
    setSensorWithCameraSelected: (selected: boolean) => void;
}

const GeolocationContainer: FC<GeolocationContainerProps> = (
    {
        buildings,
        places,
        spots,
        allAssets,
        groupsManaged,
        assetTypes,
        assets,
        assetsWithMarker,
        sensorTypes,
        sensors,
        digitalTwins,
        buildingSelected,
        floorSelected,
        orgSelected,
        selectPlace,
        groupSelected,
        selectGroup,
        assetSelected,
        assetMarkerSelected,
        selectAsset,
        selectAssetMarker,
        sensorSelected,
        selectSensor,
        selectDigitalTwin,
        digitalTwinSelected,
        refreshBuildings,
        refreshFloors,
        refreshOrgsOfGroupsManaged,
        refreshGroupsManaged,
        refreshAssetTypes,
        refreshAssets,
        refreshAssetS3Folders,
        refreshAssetsWithMarker,
        refreshSensors,
        refreshDigitalTwins,
        initialOuterBounds,
        outerBounds,
        setNewOuterBounds,
        resetBuildingSelection,
        openAsset,
        openDigitalTwin3DViewer,
        setGlftDataLoading,
        digitalTwinsState,
        setDigitalTwinsState,
        sensorsState,
        setSensorsState,
        setGltfFileDownloadProgress,
        setAssetWithCameraSelected,
        setSensorWithCameraSelected
    }) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const [geolocationOptionToShow, setGeolocationOptionToShow] = useState(GEOLOCATION_OPTIONS.MAP);

    useEffect(() => {
        const config = axiosAuth(accessToken);
        getAxiosInstance(refreshToken, authDispatch)
            .get(urlDigitalTwinsState, config)
            .then((response: AxiosResponse<any, any>) => {
                const digitalTwinsState = response.data;
                digitalTwinsState.map((digitalTwinState: IDigitalTwinState) => {
                    if (digitalTwinState.state === null) digitalTwinState.state = "ok";
                    return digitalTwinState;
                })
                setDigitalTwinsState(digitalTwinsState);
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
            });

        getAxiosInstance(refreshToken, authDispatch)
            .get(urlSensorsState, config)
            .then((response: AxiosResponse<any, any>) => {
                const sensorsState = response.data;
                sensorsState.map((sensorState: ISensorState) => {
                    if (sensorState.state === null) sensorState.state = "ok";
                    return sensorState;
                })
                setSensorsState(sensorsState);
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
            });
    },
        [
            accessToken,
            refreshToken,
            authDispatch,
            setDigitalTwinsState,
            setSensorsState
        ]);

    useInterval(() => {
        const config = axiosAuth(accessToken);
        getAxiosInstance(refreshToken, authDispatch)
            .get(urlDigitalTwinsState, config)
            .then((response: AxiosResponse<any, any>) => {
                const newDigitalTwinsState = response.data;
                newDigitalTwinsState.map((digitalTwinState: IDigitalTwinState) => {
                    if (digitalTwinState.state === null) digitalTwinState.state = "ok";
                    return digitalTwinState;
                })
                if (!arraysEqual(newDigitalTwinsState, digitalTwinsState)) {
                    setDigitalTwinsState(newDigitalTwinsState);
                }
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
            });

        getAxiosInstance(refreshToken, authDispatch)
            .get(urlSensorsState, config)
            .then((response: AxiosResponse<any, any>) => {
                const newSensorsState = response.data;
                newSensorsState.map((sensorState: ISensorState) => {
                    if (sensorState.state === null) sensorState.state = "ok";
                    return sensorState;
                })
                if (!arraysEqual(newSensorsState, sensorsState)) {
                    setSensorsState(newSensorsState);
                }
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
            });

    }, 10000);

    // useCallback(() => {
    //     setGeolocationOptionToShow(GEOLOCATION_OPTIONS.SELECT_DIGITAL_TWIN);
    // }, []);

    const backToMap = useCallback(() => {
        setGeolocationOptionToShow(GEOLOCATION_OPTIONS.MAP);
    }, [])

    const selectOrgOption = useCallback(() => {
        setGeolocationOptionToShow(GEOLOCATION_OPTIONS.SELECT_ORG);
    }, []);

    const selectAssetOption = useCallback(() => {
        setGeolocationOptionToShow(GEOLOCATION_OPTIONS.SELECT_ASSET);
    }, []);

    // chosen in a list, with the map closed: it opens where the choice is, not where it was
    const giveOrgOfGroupsManagedSelected = useCallback((org: IOrgOfGroupsManaged) => {
        const own = placesOfOrg(places, org.id);
        const site = siteToEnter(own, buildingSelected);
        const floor = floorToEnter(own, site?.id);
        const bounds = boundsOfChoice(places, { orgId: org.id, siteId: site?.id, floorId: floor?.id });
        if (bounds) setNewOuterBounds(bounds);
        setUiValue(MAP_VIEW_KEY, null);
        selectPlace(org, site, floor);
    }, [places, buildingSelected, selectPlace, setNewOuterBounds]);

    const giveAssetSelected = useCallback((assetSelected: IAsset) => {
        setUiValue(MAP_VIEW_KEY, null);
        selectAsset(assetSelected);
    }, [selectAsset]);


    return (
        <>
            {geolocationOptionToShow === GEOLOCATION_OPTIONS.MAP &&
                <Map
                    buildings={buildings}
                    places={places}
                    spots={spots}
                    allAssets={allAssets}
                    groupsManaged={groupsManaged}
                    assetTypes={assetTypes}
                    assets={assets}
                    assetsWithMarker={assetsWithMarker}
                    sensorTypes={sensorTypes}
                    sensors={sensors}
                    digitalTwins={digitalTwins}
                    buildingSelected={buildingSelected}
                    floorSelected={floorSelected}
                    orgSelected={orgSelected}
                    selectPlace={selectPlace}
                    groupSelected={groupSelected}
                    selectGroup={selectGroup}
                    assetSelected={assetSelected}
                    assetMarkerSelected={assetMarkerSelected}
                    selectAsset={selectAsset}
                    selectAssetMarker={selectAssetMarker}
                    sensorSelected={sensorSelected}
                    selectSensor={selectSensor}
                    selectDigitalTwin={selectDigitalTwin}
                    digitalTwinSelected={digitalTwinSelected}
                    refreshBuildings={refreshBuildings}
                    refreshFloors={refreshFloors}
                    refreshOrgsOfGroupsManaged={refreshOrgsOfGroupsManaged}
                    refreshGroupsManaged={refreshGroupsManaged}
                    refreshAssetTypes={refreshAssetTypes}
                    refreshAssets={refreshAssets}
                    refreshAssetS3Folders={refreshAssetS3Folders}
                    refreshAssetsWithMarker={refreshAssetsWithMarker}
                    refreshSensors={refreshSensors}
                    refreshDigitalTwins={refreshDigitalTwins}
                    initialOuterBounds={initialOuterBounds}
                    outerBounds={outerBounds}
                    setNewOuterBounds={setNewOuterBounds}
                    selectOrgOption={selectOrgOption}
                    selectAssetOption={selectAssetOption}
                    resetBuildingSelection={resetBuildingSelection}
                    digitalTwinsState={digitalTwinsState}
                    sensorsState={sensorsState}
                    openAsset={openAsset}
                    openDigitalTwin3DViewer={openDigitalTwin3DViewer}
                    setGlftDataLoading={setGlftDataLoading}
                    setGltfFileDownloadProgress={setGltfFileDownloadProgress}
                    setAssetWithCameraSelected={setAssetWithCameraSelected}
                    setSensorWithCameraSelected={setSensorWithCameraSelected}
                />
            }
            {geolocationOptionToShow === GEOLOCATION_OPTIONS.SELECT_ORG &&
                <SelectOrgOfGroupsManaged
                    backToMap={backToMap}
                    giveOrgOfGroupsManagedSelected={giveOrgOfGroupsManagedSelected}
                    orgSelected={orgSelected}
                    digitalTwinsState={digitalTwinsState}
                    sensorsState={sensorsState}
                />
            }
            {(
                geolocationOptionToShow === GEOLOCATION_OPTIONS.SELECT_ASSET &&
                orgSelected &&
                floorSelected
            ) &&
                <SelectAsset
                    assets={assets.filter(asset =>
                        asset.orgId === orgSelected.id &&
                        (!groupSelected || asset.groupId === groupSelected.id) &&
                        seenInFloor(spots[asset.id], floorSelected)
                    )}
                    backToMap={backToMap}
                    assetSelected={assetSelected}
                    giveAssetSelected={giveAssetSelected}
                    digitalTwinsState={digitalTwinsState.filter(digitalTwin => digitalTwin.orgId === orgSelected.id)}
                    sensorsState={sensorsState.filter(sensorState => sensorState.orgId === orgSelected.id)}
                />
            }
        </>
    )
}

export default GeolocationContainer;
