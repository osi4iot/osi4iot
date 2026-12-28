import { ComponentProps, FC } from "react";
import Map from "./Map";
import useAssetStates from "./useAssetStates";

export interface IDigitalTwinState {
    orgId: Id;
    groupId: Id;
    assetId: Id;
    digitalTwinId: Id;
    state: string;
}

export interface ISensorState {
    orgId: Id;
    groupId: Id;
    assetId: Id;
    sensorId: Id;
    state: string;
}

interface GeolocationContainerProps extends ComponentProps<typeof Map> {
    setDigitalTwinsState: (digitalTwinsState: IDigitalTwinState[]) => void;
    setSensorsState: (sensorsState: ISensorState[]) => void;
}

// The map, with the states of its assets read again every few seconds
const GeolocationContainer: FC<GeolocationContainerProps> = ({ setDigitalTwinsState, setSensorsState, ...map }) => {
    useAssetStates({ digitalTwinsState: map.digitalTwinsState, setDigitalTwinsState, sensorsState: map.sensorsState, setSensorsState });
    return <Map {...map} />;
};

export default GeolocationContainer;
