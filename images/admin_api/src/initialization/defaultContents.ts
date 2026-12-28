// What the default group of an organization has from the start: the asset with the sensors of the mobile phones, with its
// digital twin. That of the main organization has System monitoring.
import pointOnFeature from "@turf/point-on-feature";
import rhumbDestination from "@turf/rhumb-destination";
import { point, polygon } from "@turf/helpers";
import { nanoid } from "nanoid";
import IAsset from "../components/asset/asset.interface";
import {
	createNewAsset,
	createSystemMonitoringAsset,
} from "../components/asset/assetDAL";
import { getFloorByOrgIdAndFloorNumber } from "../components/building/buildingDAL";
import { createDigitalTwin, uploadMobilePhoneModel } from "../components/digitalTwin/digitalTwinDAL";
import IGroup from "../components/group/interfaces/Group.interface";
import { findGroupGeojsonData } from "../utils/geolocation.ts/geolocation";
import { mobileAssetLook, systemMonitoringLook } from "./defaultAssetLooks";

const SYSTEM_MONITORING = "System monitoring";

const newUid = (): string => nanoid(20).replace(/-/g, "x").replace(/_/g, "X");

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
	const [longitude, latitude] = await positionInGroup(group);
	const asset = await createNewAsset(
		group,
		{
			...mobileAssetLook,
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
	const asset: IAsset = await createSystemMonitoringAsset(
		group,
		{
			...systemMonitoringLook,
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
