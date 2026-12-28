// The states of the digital twins and the sensors of the organization of the session (alarms), read again every 10 s: for the map of
// Geolocation and for the Assets graph of the home page.
import { useEffect } from "react";
import { AxiosError, AxiosResponse } from "axios";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { useSessionOrgId } from "../../../state/sessionOrg";
import useInterval from "../../../tools/useInterval";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import axiosErrorHandler from "../../../tools/axiosErrorHandler";
import type { IDigitalTwinState, ISensorState } from "./GeolocationContainer";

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

const domainName = getDomainName();
const protocol = getProtocol();
const urlsOf = (orgId: number | null) => ({
    urlDigitalTwinsState: `${protocol}://${domainName}/admin_api/digital_twins_state/user_managed?orgId=${orgId}`,
    urlSensorsState: `${protocol}://${domainName}/admin_api/sensors_state/user_managed?orgId=${orgId}`,
});

export interface AssetStates {
    digitalTwinsState: IDigitalTwinState[];
    setDigitalTwinsState: (digitalTwinsState: IDigitalTwinState[]) => void;
    sensorsState: ISensorState[];
    setSensorsState: (sensorsState: ISensorState[]) => void;
}

const useAssetStates = ({ digitalTwinsState, setDigitalTwinsState, sensorsState, setSensorsState }: AssetStates): void => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const orgId = useSessionOrgId();

    useEffect(() => {
        const { urlDigitalTwinsState, urlSensorsState } = urlsOf(orgId);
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
            orgId,
            accessToken,
            refreshToken,
            authDispatch,
            setDigitalTwinsState,
            setSensorsState
        ]);

    useInterval(() => {
        const { urlDigitalTwinsState, urlSensorsState } = urlsOf(orgId);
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
};

export default useAssetStates;
