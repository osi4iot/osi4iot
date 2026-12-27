// What an organization and a group have from the start: the predefined templates of the organization, and the asset with
// the sensors of the mobile phones of the group, with its digital twin. The main organization has also System monitoring.
import pointOnFeature from "@turf/point-on-feature";
import rhumbDestination from "@turf/rhumb-destination";
import { point, polygon } from "@turf/helpers";
import { nanoid } from "nanoid";
import IAsset from "../components/asset/asset.interface";
import IAssetType from "../components/asset/assetType.interface";
import {
	createNewAsset,
	createNewAssetType,
	createSystemMonitoringAsset,
	getAssetTypeByTypeAndOrgId,
} from "../components/asset/assetDAL";
import { getFloorByOrgIdAndFloorNumber } from "../components/building/buildingDAL";
import { createDigitalTwin, uploadMobilePhoneModel } from "../components/digitalTwin/digitalTwinDAL";
import IGroup from "../components/group/interfaces/Group.interface";
import { createNewSensorType } from "../components/sensor/sensorDAL";
import { findGroupGeojsonData } from "../utils/geolocation.ts/geolocation";
import { predefinedAssetTypes, systemMonitoringAssetType } from "./predefinedAssetTypes";
import { predefinedSensorTypes, systemMonitoringSensorTypes } from "./predefinedSensorTypes";

const SYSTEM_MONITORING = "System monitoring";

const newUid = (): string => nanoid(20).replace(/-/g, "x").replace(/_/g, "X");

export const createDefaultTemplates = async (orgId: number, isMainOrg = false): Promise<void> => {
	const sensorTypes = isMainOrg ? [...predefinedSensorTypes, ...systemMonitoringSensorTypes] : predefinedSensorTypes;
	for (const sensorType of sensorTypes) {
		await createNewSensorType({
			orgId,
			type: sensorType.type,
			iconSvgFileName: sensorType.iconSvgFileName,
			iconSvgString: sensorType.iconSvgString,
			defaultMeasurements: JSON.stringify(sensorType.defaultMeasurements),
			isPredefined: true,
		});
	}
	const assetTypes = [...(predefinedAssetTypes as IAssetType[])];
	if (isMainOrg) assetTypes.push({ ...(systemMonitoringAssetType as IAssetType), type: SYSTEM_MONITORING });
	for (const assetType of assetTypes) {
		await createNewAssetType({
			orgId,
			type: assetType.type,
			iconSvgFileName: assetType.iconSvgFileName,
			iconSvgString: assetType.iconSvgString,
			geolocationMode: assetType.geolocationMode,
			nature: assetType.nature,
			markerSvgFileName: assetType.markerSvgFileName,
			markerSvgString: assetType.markerSvgString,
			assetStateFormat: "{}",
			isPredefined: true,
		});
	}
};

// Next to the middle of the area of the group; [0, 0] when it has no floor
const positionInGroup = async (group: IGroup): Promise<number[]> => {
	const floor = await getFloorByOrgIdAndFloorNumber(group.orgId, group.floorNumber);
	const area = floor ? JSON.parse(findGroupGeojsonData(floor, group.featureIndex)) : {};
	if (!area.features) return [0, 0];
	const center = pointOnFeature(polygon(area.features[0].geometry.coordinates));
	return rhumbDestination(point(center.geometry.coordinates), 0.001, 180).geometry.coordinates;
};

const topic = (topicRef: string, topicType: string, description: string) => ({
	topicRef,
	topicType,
	description,
	natsAccessControl: "Pub & Sub",
	messageSchema: "{}",
});

const MOBILE_SENSORS: { name: string; topicRef: string; topicType: string }[] = [
	{ name: "geolocation", topicRef: "dev2pdb_1", topicType: "dev2pdb_wt" },
	{ name: "accelerations", topicRef: "dev2pdb_2", topicType: "dev2pdb_wt" },
	{ name: "orientation", topicRef: "dev2pdb_3", topicType: "dev2pdb_wt" },
	{ name: "motion", topicRef: "dev2pdb_4", topicType: "dev2pdb_wt" },
	{ name: "photo", topicRef: "dev2dtm_1", topicType: "dev2dtm" },
	{ name: "video", topicRef: "dev2dtm_2", topicType: "dev2dtm" },
	{ name: "audio", topicRef: "dev2dtm_3", topicType: "dev2dtm" },
];

export const createMobileAssetOfGroup = async (group: IGroup): Promise<void> => {
	const assetType = await getAssetTypeByTypeAndOrgId(group.orgId, "Mobile");
	const [longitude, latitude] = await positionInGroup(group);
	const asset = await createNewAsset(
		group,
		{
			assetTypeId: assetType.id,
			description: `Mobile for group ${group.acronym}`,
			iconRadio: 1.0,
			iconSizeFactor: 1.0,
			longitude,
			latitude,
			topicsRef: MOBILE_SENSORS.map((s) => topic(s.topicRef, s.topicType, `Mobile ${s.name} topic`)),
			sensorsRef: MOBILE_SENSORS.map((s, index) => ({
				sensorRef: `sensor_${index + 1}`,
				sensorType: `Mobile ${s.name}`,
				topicRef: s.topicRef,
				description: `Mobile ${s.name}`,
				measurements: JSON.stringify(
					predefinedSensorTypes.find((type) => type.type === `Mobile ${s.name}`)?.defaultMeasurements ?? {}
				),
			})),
		}
	);
	const twin = await createDigitalTwin(
		group,
		asset,
		{
			description: "Mobile phone default DT",
			type: "Gltf 3D model",
			digitalTwinUid: newUid(),
			maxNumResFemFiles: 1,
			digitalTwinSimulationFormat: "{}",
			chatAssistantEnabled: false,
			chatAssistantLanguage: "none",
			sensorsRef: ["sensor_3"],
		}
	);
	await uploadMobilePhoneModel({ orgId: group.orgId, groupId: group.id, id: twin.id }, ["sensor_3"]);
};

const SYSTEM_TOPICS = ["Log entries", "Host metrics", "Container metrics", "Volume metrics", "WAL archiver", "System alert"];
const SYSTEM_SENSORS: [sensorType: string, description: string][] = [
	["Service logs", "Log entries sensor"],
	["Host metrics", "Host metrics sensor"],
	["Container metrics", "Container metrics sensor"],
	["Volume metrics", "Volume metrics sensor"],
	["WAL archiver metrics", "WAL archiver metrics sensor"],
];

// The services and machines of the platform, in the group of its administrators: conceptual, it is in no place
// (made at the first start, before the connection to NATS: nothing is announced)
export const createSystemMonitoring = async (group: IGroup): Promise<void> => {
	const assetType = await getAssetTypeByTypeAndOrgId(group.orgId, SYSTEM_MONITORING);
	const asset: IAsset = await createSystemMonitoringAsset(
		group,
		{
			assetTypeId: assetType.id,
			nature: "conceptual",
			description: SYSTEM_MONITORING,
			iconRadio: 1.0,
			iconSizeFactor: 1.0,
			longitude: 0.0,
			latitude: 0.0,
			topicsRef: SYSTEM_TOPICS.map((description, index) => topic(`system_${index + 1}`, "system", description)),
			sensorsRef: SYSTEM_SENSORS.map(([sensorType, description], index) => ({
				sensorRef: `sensor_${index + 1}`,
				sensorType,
				topicRef: `system_${index + 1}`,
				description,
				measurements: "{}",
			})),
		},
		true
	);
	await createDigitalTwin(
		group,
		asset,
		{
			description: SYSTEM_MONITORING,
			type: "No 3D model",
			digitalTwinUid: newUid(),
			maxNumResFemFiles: 0,
			digitalTwinSimulationFormat: "{}",
			chatAssistantEnabled: false,
			chatAssistantLanguage: "none",
			sensorsRef: [],
		},
		true
	);
};
