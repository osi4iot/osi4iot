import L from "leaflet";
import { IOrgOfGroupsManaged } from "../TableColumns/orgsOfGroupsManagedColumns";
import { generateOrgMarker } from "../../../tools/generateOrgMarker";

export const BuildingIconMarker = (
    buildingStatus: string,
    orgsInBuilding: IOrgOfGroupsManaged[]
) => {

    const role = orgsInBuilding.some((org) => org.role === "Main") ? "Main" : "Generic";

    const iconMarker = L.icon({
        iconUrl: generateOrgMarker(role, buildingStatus),
        iconRetinaUrl: generateOrgMarker(role, buildingStatus),
        iconAnchor: [25, 50],
        iconSize: [50, 50],
        className: "leaflet-icon"
    });

    return iconMarker;
}