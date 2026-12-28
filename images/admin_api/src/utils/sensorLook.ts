// How a sensor is drawn and what it measures: its own icon and measurements or, when it only names one of the sensors of
// the platform (those of a mobile phone, a Temperature…), those of that one
import { predefinedSensorTypes, systemMonitoringSensorTypes } from "../initialization/predefinedSensorTypes";
import { hasMeasurements, toMeasurements } from "./measurements/measurements";
import { CUSTOM_TYPE, normalizedIcon } from "./svgIcon";

const KNOWN = new Map([...predefinedSensorTypes, ...systemMonitoringSensorTypes].map((s) => [s.type, s]));
const GENERIC = "Generic sensor";

export interface ISensorLook {
	sensorType: string;
	iconSvgFileName: string;
	iconSvgString: string;
	measurements: string;
}

export const lookOfSensor = (sensor: {
	sensorType?: string;
	iconSvgString?: string;
	iconSvgFileName?: string;
	measurements?: unknown;
	payloadJsonSchema?: unknown;
}): ISensorLook => {
	const known = KNOWN.get(sensor.sensorType ?? "");
	const given = sensor.measurements ?? sensor.payloadJsonSchema;
	const drawn = known ?? KNOWN.get(GENERIC);
	return {
		sensorType: (sensor.sensorType ?? "").trim().slice(0, 40) || CUSTOM_TYPE,
		iconSvgFileName: sensor.iconSvgString ? (sensor.iconSvgFileName ?? "-") : drawn.iconSvgFileName,
		iconSvgString: normalizedIcon(sensor.iconSvgString || drawn.iconSvgString),
		measurements: JSON.stringify(hasMeasurements(given) ? toMeasurements(given) : (known?.defaultMeasurements ?? {})),
	};
};

// what the pages recognise by its name, so that a sensor made by hand may be it: a position, a camera or a mobile phone
// (page Mobile sensors)
export const isSensorSource = (type: unknown): boolean =>
	typeof type === "string" && (type.startsWith("Mobile ") || ["Geolocation", "Photo camera", "Video camera"].includes(type)) && KNOWN.has(type);

const isPosition = (names: string[]): boolean => {
	const lower = new Set(names.map((name) => name.toLowerCase()));
	return lower.has("longitude") && lower.has("latitude");
};

// whether a sensor gives the position of its asset: it measures a longitude and a latitude
export const measuresPosition = (measurements: unknown): boolean => isPosition(Object.keys(toMeasurements(measurements)));

// the same in SQL, of a sensor of a query
export const measuresPositionSql = (sensor: string): string =>
	`(CASE WHEN jsonb_typeof(${sensor}.measurements) = 'object' THEN (SELECT count(DISTINCT lower(field)) = 2
		FROM jsonb_object_keys(${sensor}.measurements) field WHERE lower(field) IN ('longitude', 'latitude')) ELSE false END)`;
