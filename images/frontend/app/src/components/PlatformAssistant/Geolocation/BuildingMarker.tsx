import { FC } from "react";
import { Marker } from "react-leaflet";
import { BuildingIconMarker } from "./BuildingIconMarker";
import BuildingTooltip from "./BuildingTooltip";
import { IBuilding } from "../TableColumns/buildingsColumns";

interface BuildingMarkerProps {
    building: IBuilding;
    status: string;
    // that of the organization
    role: string;
    clickHandler: () => void;
}

const BuildingMarker: FC<BuildingMarkerProps> = ({ building, status, role, clickHandler }) => (
    <Marker position={[building.latitude, building.longitude]} eventHandlers={{ click: clickHandler }} icon={BuildingIconMarker(status, role)}>
        <BuildingTooltip buildingName={building.name} status={status} />
    </Marker>
);

export default BuildingMarker;
