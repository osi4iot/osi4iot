// The icon library of the custom assets and sensors (docs/grafo_assets.md §23): Material Design icons (Apache 2.0, from
// react-icons), which are drawn by their fill as the platform draws the icons (SvgComponent, the markers of the map).
// The one chosen is stored with the asset or the sensor as an SVG, the same as a file. Pure: no React.
import type { ReactElement, ReactNode } from "react";
import type { IconType } from "react-icons";
import {
    MdAcUnit, MdAccountTree, MdAgriculture, MdAir, MdAirplanemodeActive, MdAnalytics, MdApartment,
    MdBatteryChargingFull, MdBiotech, MdBloodtype, MdBluetooth, MdBolt, MdBuild, MdBusiness, MdCabin, MdCalculate,
    MdCamera, MdCategory, MdCellTower, MdChair, MdChurch, MdCloud, MdCo2, MdCompress, MdComputer, MdConstruction,
    MdConveyorBelt, MdDelete, MdDewPoint, MdDirectionsBoat, MdDirectionsBus, MdDirectionsCar,
    MdDirectionsWalk, MdDns, MdDomain, MdDoorFront, MdElectricBolt, MdElectricMeter, MdElectricScooter,
    MdElectricalServices, MdElevator, MdEngineering, MdEvStation, MdExplore, MdFactory, MdFavorite, MdFence, MdFlight,
    MdFlood, MdForest, MdForklift, MdFort, MdFoundation, MdFrontLoader, MdFunctions, MdGarage, MdGasMeter,
    MdGraphicEq, MdGrass, MdGroups, MdHandyman, MdHeatPump, MdHeight, MdHome, MdHotel, MdHouseboat, MdHub, MdHvac,
    MdInventory2, MdKitchen, MdLandscape, MdLightMode, MdLightbulb, MdLocalFireDepartment, MdLocalGasStation,
    MdLocalHospital, MdLocalLaundryService, MdLocalParking, MdLocalShipping, MdLocalTaxi, MdLocationCity,
    MdLocationOn, MdMap, MdMedicalServices, MdMemory, MdMenuBook, MdMic, MdMonitorHeart, MdMotionPhotosOn,
    MdMyLocation, MdNfc, MdNotifications, MdOilBarrel, MdOpacity, MdOpenWith, MdPallet, MdPark, MdPedalBike, MdPerson,
    MdPets, MdPhotoCamera, MdPlumbing, MdPool, MdPower, MdPrecisionManufacturing, MdPrint, MdPropaneTank,
    MdQrCodeScanner, MdQueryStats, MdRadar, MdRecycling, MdRocketLaunch, MdRoofing, MdRotateRight, MdRoute, MdRouter,
    MdSailing, MdSatelliteAlt, MdScale, MdSchedule, MdSchool, MdScience, MdScreenRotation, MdSensors, MdSettings,
    MdSevereCold, MdShowChart, MdSignalCellularAlt, MdSmartToy, MdSmartphone, MdSmokeFree, MdSmokingRooms,
    MdSolarPower, MdSpeed, MdStadium, MdStairs, MdStorage, MdStore, MdStraighten, MdSubway, MdSwapVert,
    MdTableRestaurant, MdTabletAndroid, MdTempleBuddhist, MdTerrain, MdThermostat, MdThunderstorm, MdTimeline,
    MdTimer, MdToggleOn, MdTouchApp, MdTraffic, MdTrain, MdTram, MdTrolley, MdTv, MdTwoWheeler, MdUmbrella,
    MdVibration, MdVideocam, MdViewInAr, MdVisibility, MdVolumeUp, MdWarehouse, MdWarning, MdWater, MdWaterDamage,
    MdWaterDrop, MdWaves, MdWbSunny, MdWifi, MdWindPower, MdWindow, MdYard,
} from "react-icons/md";

export interface LibraryIcon {
    name: string;
    svg: string;
}

export type IconUse = "asset" | "sensor";

const ASSET_ICONS: Record<string, IconType> = {
    MdInventory2, MdPrecisionManufacturing, MdFactory, MdWarehouse, MdSettings, MdBuild, MdConstruction,
    MdEngineering, MdHandyman, MdPlumbing, MdElectricalServices, MdElectricBolt, MdBolt, MdPower,
    MdBatteryChargingFull, MdSolarPower, MdWindPower, MdOilBarrel, MdPropaneTank, MdLocalGasStation, MdEvStation,
    MdWaterDrop, MdWater, MdPool, MdHeatPump, MdHvac, MdAcUnit, MdLocalFireDepartment, MdElevator, MdStairs,
    MdDoorFront, MdWindow, MdRoofing, MdFoundation, MdApartment, MdBusiness, MdHome, MdDomain, MdSchool,
    MdLocalHospital, MdHotel, MdStore, MdChurch, MdStadium, MdFort, MdTempleBuddhist, MdLocationCity, MdTraffic,
    MdRoute, MdLocalParking, MdLocalShipping, MdDirectionsCar, MdLocalTaxi, MdDirectionsBus, MdTrain, MdTram,
    MdSubway, MdPedalBike, MdTwoWheeler, MdElectricScooter, MdDirectionsBoat, MdSailing, MdFlight, MdRocketLaunch,
    MdAgriculture, MdForest, MdPark, MdGrass, MdYard, MdPets, MdLandscape, MdTerrain, MdComputer, MdDns, MdStorage,
    MdMemory, MdRouter, MdSmartphone, MdTabletAndroid, MdTv, MdPrint, MdVideocam, MdSmartToy, MdScience, MdBiotech,
    MdMedicalServices, MdMonitorHeart, MdKitchen, MdLocalLaundryService, MdLightbulb, MdChair, MdPerson, MdGroups,
    MdMenuBook, MdMap, MdViewInAr, MdHub, MdAccountTree, MdCategory, MdRecycling, MdDelete, MdTableRestaurant,
    MdCamera, MdSatelliteAlt, MdCellTower, MdFence, MdGarage, MdCabin, MdHouseboat, MdAirplanemodeActive,
    MdConveyorBelt, MdForklift, MdFrontLoader, MdPallet, MdTrolley,
};

const SENSOR_ICONS: Record<string, IconType> = {
    MdSensors, MdThermostat, MdOpacity, MdCompress, MdSpeed, MdWaves, MdVibration, MdGraphicEq,
    MdMic, MdVolumeUp, MdStraighten, MdHeight, MdScale, MdTimer, MdSchedule, MdMyLocation, MdLocationOn,
    MdExplore, MdScreenRotation, MdAir, MdCo2, MdCloud, MdWbSunny, MdUmbrella, MdLightMode, MdVisibility,
    MdPhotoCamera, MdMotionPhotosOn, MdDirectionsWalk, MdElectricMeter, MdGasMeter, MdWaterDamage, MdSmokeFree,
    MdSmokingRooms, MdRadar, MdWifi, MdSignalCellularAlt, MdBluetooth, MdNfc, MdQrCodeScanner, MdShowChart,
    MdTimeline, MdAnalytics, MdQueryStats, MdCalculate, MdFunctions, MdNotifications, MdWarning, MdToggleOn,
    MdFavorite, MdBloodtype, MdRotateRight, MdOpenWith, MdSwapVert, MdTouchApp, MdFlood, MdSevereCold, MdDewPoint,
    MdThunderstorm,
};

const escaped = (v: unknown): string => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

// the shapes of an icon as text (react-dom/server is not needed for these few elements)
const shapes = (children: ReactNode): string => {
    const list = Array.isArray(children) ? children.flat(Infinity) : [children];
    return (list as ReactElement<Record<string, unknown>>[])
        .filter((el) => el && typeof el === "object" && typeof el.type === "string")
        // (the frame of 24 x 24 without fill draws nothing)
        .filter((el) => el.props.fill !== "none")
        .map((el) => {
            const { children: inside, ...attributes } = el.props;
            const text = Object.entries(attributes)
                .filter(([, v]) => typeof v === "string" || typeof v === "number")
                .map(([k, v]) => ` ${k.replace(/[A-Z]/g, (l) => `-${l.toLowerCase()}`)}="${escaped(v)}"`)
                .join("");
            const tag = el.type as string;
            return `<${tag}${text}>${shapes(inside as ReactNode)}</${tag}>`;
        })
        .join("");
};

export const iconSvg = (icon: IconType): string => {
    const el = icon({}) as ReactElement<{ attr?: { viewBox?: string }; children?: ReactNode }>;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${el.props.attr?.viewBox ?? "0 0 24 24"}">${shapes(el.props.children)}</svg>`;
};

// "MdLocalShipping" -> "Local shipping"
const nameOf = (key: string): string => {
    const words = key.slice(2).replace(/([a-z])([A-Z0-9])/g, "$1 $2").toLowerCase();
    return words[0].toUpperCase() + words.slice(1);
};

const made = new Map<IconUse, LibraryIcon[]>();

// the icons of the library, first those meant for the use
export const libraryIcons = (use: IconUse): LibraryIcon[] => {
    let icons = made.get(use);
    if (!icons) {
        const list = use === "asset" ? { ...ASSET_ICONS, ...SENSOR_ICONS } : { ...SENSOR_ICONS, ...ASSET_ICONS };
        icons = Object.entries(list).map(([key, icon]) => ({ name: nameOf(key), svg: iconSvg(icon) }));
        made.set(use, icons);
    }
    return icons;
};

export const DEFAULT_ICON: Record<IconUse, LibraryIcon> = {
    asset: { name: nameOf("MdInventory2"), svg: iconSvg(MdInventory2) },
    sensor: { name: nameOf("MdSensors"), svg: iconSvg(MdSensors) },
};

// The icons of the organization: those of its templates and of what is already made, one of each
export const ownIcons = (sources: { name: string; svg?: string | null }[]): LibraryIcon[] => {
    const known = new Set([...libraryIcons("asset")].map((i) => i.svg));
    const out: LibraryIcon[] = [];
    for (const { name, svg } of sources) {
        if (!svg || known.has(svg)) continue;
        known.add(svg);
        out.push({ name, svg });
    }
    return out;
};

export const ICON_FILE_MAX_BYTES = 200 * 1024;

// An SVG file: what is wrong in it as a drawing, or null (admin_api checks also that it only draws)
export const iconFileProblem = (text: string): string | null => {
    if (new Blob([text]).size > ICON_FILE_MAX_BYTES) return `The icon has at most ${ICON_FILE_MAX_BYTES / 1024} KB`;
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    if (doc.querySelector("parsererror") || doc.documentElement.localName !== "svg") return "It is not an SVG file";
    return null;
};

// An icon as an image, with the colour given to what has none of its own. As an image nothing in it runs, also in a file
// that admin_api has not checked yet.
export const iconImage = (svg: string, color = "#e0e0dc"): string => {
    // (the icons written for a page may lack the namespace, which an image needs)
    const text = /<svg[^>]*\sxmlns\s*=/i.test(svg) ? svg : svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    const root = doc.documentElement;
    if (doc.querySelector("parsererror") || root.localName !== "svg") return "";
    if (!root.getAttribute("viewBox")) root.setAttribute("viewBox", `0 0 ${parseFloat(root.getAttribute("width") ?? "") || 24} ${parseFloat(root.getAttribute("height") ?? "") || 24}`);
    root.setAttribute("width", "64");
    root.setAttribute("height", "64");
    root.setAttribute("fill", color);
    return `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(doc))}`;
};
