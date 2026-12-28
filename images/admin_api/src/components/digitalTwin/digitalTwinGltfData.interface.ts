import type { Id } from "../../types/id";
import { ISlideModelInfo } from "./slideModels";
import IMeasurement from "../mesurement/measurement.interface";

export interface IMqttTopicData {
	topicId: Id;
	topicRef: string;
	mqttTopic: string;
	groupUid: string | null;
	sqlTopic: string | null;
	lastMeasurement: IMeasurement | null;
}

export interface IMqttTopicDataShort {
	topicId: Id;
	topicRef: string;
	mqttTopic: string;
	lastMeasurement: IMeasurement | null;
}

export interface IDigitalTwinData {
	id?: Id;
	// the context of its asset: "asset" (a real one), "group" (a group's control room), "organization" (the overview)
	assetContext?: string;
	digitalTwinSimulationFormat: string;
	// the 3D model of each slide that has one (slideModels.ts)
	slideModels?: Record<string, ISlideModelInfo>;
	mqttTopicsData: IMqttTopicDataShort[];
	topicIdBySensorRef: Record<string, string>;
}