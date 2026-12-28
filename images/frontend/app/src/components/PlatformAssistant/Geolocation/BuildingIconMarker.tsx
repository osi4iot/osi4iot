import L from "leaflet";
import { generateOrgMarker } from "../../../tools/generateOrgMarker";

export const BuildingIconMarker = (buildingStatus: string, orgRole: string) => {
    const iconUrl = generateOrgMarker(orgRole === "Main" ? "Main" : "Generic", buildingStatus);
    return L.icon({ iconUrl, iconRetinaUrl: iconUrl, iconAnchor: [25, 50], iconSize: [50, 50], className: "leaflet-icon" });
};
