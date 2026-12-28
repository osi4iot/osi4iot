// Where the data of a sensor come from. Most come from a device, with the measurements that are written for it; the pages
// recognise these others by their name: the position of an asset, the cameras, and what the page Mobile sensors sends from
// a phone. Each one proposes its icon (that of its name in the library) and measurements.
import type { Measurements } from "../../../tools/measurements";
import { MOBILE_SENSOR_TOPIC_TYPE } from "../../../tools/mobileSensors";
import { LibraryIcon, libraryIcons } from "./iconLibrary";

export interface SensorSource {
    // the name of the type of the sensor
    type: string;
    label: string;
    measurements: Measurements;
}

const SOURCES: SensorSource[] = [
    {
        type: "Geolocation",
        label: "Position of the asset (GPS)",
        measurements: { longitude: { type: "number", label: "Longitude", units: "°" }, latitude: { type: "number", label: "Latitude", units: "°" } },
    },
    { type: "Photo camera", label: "Photo camera", measurements: {} },
    { type: "Video camera", label: "Video camera", measurements: {} },
    {
        type: "Mobile geolocation",
        label: "Mobile phone: position",
        measurements: { longitude: { type: "number", label: "Longitude", units: "-" }, latitude: { type: "number", label: "Latitude", units: "-" } },
    },
    { type: "Mobile accelerations", label: "Mobile phone: accelerations", measurements: { mobile_accelerations: { type: "array", label: "Ax,Ay,Az", units: "m/s^2" } } },
    { type: "Mobile orientation", label: "Mobile phone: orientation", measurements: { mobile_quaternion: { type: "array", label: "q0,q1,q2,q3", units: "-" } } },
    {
        type: "Mobile motion",
        label: "Mobile phone: motion",
        measurements: { mobile_motion: { type: "array", label: "ax(m/s^2),ay(m/s^2),az(m/s^2),q0,q1,q2,q3", units: "-" } },
    },
    { type: "Mobile photo", label: "Mobile phone: photo", measurements: {} },
    { type: "Mobile video", label: "Mobile phone: video", measurements: {} },
    { type: "Mobile audio", label: "Mobile phone: audio", measurements: {} },
];

// those a topic may have: the page Mobile sensors sends each one in a type of topic
export const sensorSourcesOf = (topicType: string | undefined): SensorSource[] =>
    SOURCES.filter(({ type }) => {
        const needed = (MOBILE_SENSOR_TOPIC_TYPE as Record<string, string>)[type];
        return !needed || needed === topicType;
    });

export const iconOfSource = (source: SensorSource): LibraryIcon | undefined => libraryIcons("sensor").find((i) => i.name === source.type);
