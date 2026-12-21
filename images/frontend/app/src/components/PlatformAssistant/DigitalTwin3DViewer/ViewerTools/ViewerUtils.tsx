import type { FemMaterialName } from "../Objects/femLook";
import type { FemMix } from "../Objects/femContent";
import { femMixOfMessage, withFemMix } from "../Objects/femPlay";
import * as THREE from 'three';
import { objectFieldValue } from "./objectFields";
import { Camera } from '@react-three/fiber';
import {
	ISensorObject,
	IAssetObject,
	IFemSimulationObject,
	IResultRenderInfo,
	IGenericObject,
	IMqttTopicData,
	INatsSubjectData
} from '../Main/Model';
import { toast } from "react-toastify";
import { IMeasurement } from "../../TableColumns/measurementsColumns";
import Lut, { ILegendLabels } from "../Utils/Lut";
import { IThreeMesh } from '../Types/threeInterfaces';
import { femProbeLabel, femProbeOf, femProbeValue } from '../Objects/femProbe';
import { FemResultMaterial } from '../Objects/femResultMaterial';

export interface SensorState {
	stateString: string;
	highlight: boolean;
	showSensorMarker: boolean;
	sensorValue: (number | number[] | null);
	clipValue: (number | null);
	// when sensorValue arrived (ms since 1970): the sensor marker shows how old it is
	valueTimestamp?: number;
}

// A value a sensor object can show: a number, or an array of numbers (with nulls for the components a message
// does not change). Before, an array was taken only when it had a null, so the arrays of the sensors (e.g.
// accelerations [Ax, Ay, Az]) were never shown.
export const isSensorValue = (value: unknown): value is number | number[] =>
	typeof value === "number" ||
	(Array.isArray(value) &&
		value.length !== 0 &&
		value.every((elem) => elem === null || typeof elem === "number") &&
		value.some((elem) => typeof elem === "number"));

export interface AssetState {
	stateString: string;
	highlight: boolean;
	clipValue: (number | null);
}

export interface GenericObjectState {
	highlight: boolean;
	clipValue: (number | null);
}

export interface ObjectVisibilityState {
	hide: boolean;
	highlight: boolean;
	showSensorMarker?: boolean;
	opacity: number;
	showDeepObjects?: boolean;
}

export interface FemSimObjectVisibilityState {
	hide: boolean;
	showMesh: boolean;
	showDeformation: boolean;
	highlight: boolean;
	opacity: number;
	femSimulationResult: string;
	// shells: their local axes drawn
	showLocalAxes?: boolean;
	// bars: without a result, the solids of their sections instead of lines
	showBarSections?: boolean;
	// the colour of the mesh without results ("#rrggbb"); that of its material, or of the model, if none
	color?: string;
	// the material of the mesh without results (femMaterials.ts), and the scale of its texture (a power of ten)
	material?: FemMaterialName | "";
	textureScale?: number;
}

export interface FemSimulationObjectState {
	resultFieldModalValues: Record<string, number[]>;
	// the coefficients of the states and steps of a set of Parquet files (none: those it is shown with at first)
	femMix?: FemMix;
	highlight: boolean;
	clipValue: (number | null);
}

export interface DigitalTwinSimulationParameter {
	minValue: number;
	maxValue: number;
	defaultValue: number;
	step: number;
	label: string;
	units: string;
	topicId: number;
}

export interface IBucketFileInfoList {
	fileName: string;
	lastModified: string
}

export default interface IDigitalTwinSensorDashboard {
	sensorRef: string;
	sensorId: number;
	dashboardId: number;
	dashboardUrl: string;
}

export interface IDigitalTwinGltfData {
	id: number;
	gltfFile: any;
	digitalTwinGltfUrl: string | null;
	femResFileInfoList: IBucketFileInfoList[];
	natsSubjectsData: INatsSubjectData[];
	sensorsDashboards: IDigitalTwinSensorDashboard[];
	topicIdBySensorRef: Record<string, number>;
	digitalTwinSimulationFormat: Record<string, DigitalTwinSimulationParameter>;
	isGroupDTDemo: boolean;
	// the context of its asset (admin_api digital_twin_data): "group", a group's control room; "organization", the
	// overview of the organization; else a real asset
	assetContext?: string;
	// the name of the 3D model shown ("": none): that of the slide shown (slideId)
	gltfFileName?: string;
	// the digital twin's own simulator format, when digitalTwinSimulationFormat is that of the slide shown
	twinSimulationFormat?: Record<string, DigitalTwinSimulationParameter>;
	// the slide of the Viewer whose 3D model this is (each slide has its own: slideModels)
	slideId?: string;
	// which model of the slide gltfFile is (slideModel.ts, slideModelKey): while a new one is read, the last one stays
	modelKey?: string;
	// the 3D model and FEM results of each slide that has them (admin_api digital_twin_data)
	slideModels?: Record<string, SlideModelInfo>;
}

// A FEM model over the scene of a slide, with its own results (admin_api slideModels.ts, Main/femScene.ts)
export interface FemModelInfo {
	name: string;
	gltfFileName: string;
	gltfFileDate: string;
	gltfFileSize: number;
	femResults: number;
}

export interface SlideModelInfo {
	// the scene ("": none)
	gltfFileName: string;
	gltfFileDate: string;
	gltfFileSize: number;
	// the results of the FEM objects of the scene (only for compatibility: the FEM models have their own)
	femResults: number;
	// the FEM models over the scene, "fem" first (missing: none)
	femModels?: FemModelInfo[];
}


const findLastMeasurement = (topicId: number, digitalTwinGltfData: IDigitalTwinGltfData): (IMeasurement | null) => {
	let lastMeasurement = null;
	const natsSubjectDataFiltered = digitalTwinGltfData.natsSubjectsData.filter(subjectData => subjectData.topicId === topicId);
	if (natsSubjectDataFiltered.length !== 0) {
		const natsSubjectData = natsSubjectDataFiltered[0];
		const natsSubject = natsSubjectData.natsSubject;
		const topicRef = natsSubjectData.topicRef;
		if (natsSubject &&
			natsSubject.slice(0, 7) !== "Warning" &&
			(topicRef.slice(0, 7) === "dev2pdb" || topicRef === "dtm2pdb")
		) {
			lastMeasurement = natsSubjectData.lastMeasurement;
		}
	}
	return lastMeasurement;
}

const findLastDtm2pdbMessage = (digitalTwinGltfData: IDigitalTwinGltfData): (IMeasurement | null) => {
	let lastMeasurement = null;
	const natsSubjectDataFiltered = digitalTwinGltfData.natsSubjectsData.filter(subjectData => subjectData.topicRef === "dtm2pdb");
	if (natsSubjectDataFiltered.length !== 0) {
		const natsSubjectData = natsSubjectDataFiltered[0];
		const natsSubject = natsSubjectData.natsSubject;
		if (natsSubject && natsSubject.slice(0, 7) !== "Warning") {
			lastMeasurement = natsSubjectData.lastMeasurement;
		}
	}
	return lastMeasurement;
}

const getCustomAnimationObjNames = (lastDtm2pdbMessage: IMeasurement | null) => {
	let custonAnimationObjNames: string[] = [];
	if (lastDtm2pdbMessage) {
		const payload = lastDtm2pdbMessage.payload;
		if (payload.customAnimation) {
			custonAnimationObjNames = Object.keys(payload.customAnimation);
		}
	}
	return custonAnimationObjNames;
}

const getObjectOnOffObjNames = (lastDtm2pdbMessage: IMeasurement | null) => {
	let objectOnOffObjNames: string[] = [];
	if (lastDtm2pdbMessage) {
		const payload = lastDtm2pdbMessage.payload;
		if (payload.objectOnOff) {
			objectOnOffObjNames = Object.keys(payload.objectOnOff);
		}
	}
	return objectOnOffObjNames;
}

const getElapsedTimeInSeconds = (timestamp: number) => {
	const datetime = new Date(timestamp).getTime();
	const now = new Date().getTime();
	const elapsedTime = (now - datetime) / 1000;
	return elapsedTime;
}

export const generateInitialSensorsState = (
	sensorObjects: ISensorObject[],
	digitalTwinGltfData: IDigitalTwinGltfData,
) => {
	const initialSensorsState: Record<string, SensorState> = {};
	const lastDtm2pdbMessage = findLastDtm2pdbMessage(digitalTwinGltfData);
	const customAnimationObjNamesDtm2pdb = getCustomAnimationObjNames(lastDtm2pdbMessage);
	const objectOnOffObjNamesDtm2pdb = getObjectOnOffObjNames(lastDtm2pdbMessage);
	const topicIdBySensorRef = digitalTwinGltfData.topicIdBySensorRef;
	sensorObjects.forEach(obj => {
		const objName = obj.node.name;
		const sensorRef = obj.node.userData.sensorRef;
		const sensorTopicId = topicIdBySensorRef[sensorRef]
		const sensorsState: SensorState = {
			stateString: "off",
			showSensorMarker: false,
			highlight: false,
			sensorValue: null,
			clipValue: null
		};
		if (sensorTopicId !== undefined) {
			const lastMeasurement = findLastMeasurement(sensorTopicId, digitalTwinGltfData);
			if (lastMeasurement) {
				const fieldName = obj.node.userData.fieldName;
				const timeout = obj.node.userData.timeout;
				const payloadObject = lastMeasurement.payload as any;
				const elpasedTimeInSeconds = getElapsedTimeInSeconds(lastMeasurement.timestamp);
				let timeoutAction = "switchOff";
				if (obj.node.userData.sensorObjectType !== undefined &&
					obj.node.userData.sensorObjectType === "display"
				) {
					if (obj.node.userData.timeoutAction !== undefined) {
						timeoutAction = obj.node.userData.timeoutAction;
						if (elpasedTimeInSeconds < timeout) timeoutAction = "keepLastValue";
					}
				} else {
					if (elpasedTimeInSeconds < timeout) timeoutAction = "keepLastValue";
				}

				if (timeoutAction === "keepLastValue") {
					const value = objectFieldValue(payloadObject, fieldName);
						if (value !== undefined) {
						if (isSensorValue(value)) {
							sensorsState.stateString = "on";
							sensorsState.highlight = false;
							sensorsState.sensorValue = value;
							const at = new Date(lastMeasurement.timestamp).getTime();
							if (Number.isFinite(at)) sensorsState.valueTimestamp = at;
						};
					}
				} else if (timeoutAction === "defaultValue") {
					let value = 0.0;
					if (obj.node.userData.displayDefaultValue !== undefined) {
						value = parseFloat(obj.node.userData.displayDefaultValue);
					}
					sensorsState.sensorValue = value;
				}
			} else {
				if (obj.node.userData.timeoutAction === "defaultValue") {
					let value = 0.0;
					if (obj.node.userData.displayDefaultValue !== undefined) {
						value = parseFloat(obj.node.userData.displayDefaultValue);
					}
					sensorsState.sensorValue = value;
				}
			}
		}

		let clipValue: (number | null) = null;
		const clipSensorRef = obj.node.userData.clipSensorRef;
		const clipTopicId = topicIdBySensorRef[clipSensorRef];
		if (clipTopicId !== undefined) {
			const natsSubjectsDataFiltered = digitalTwinGltfData.natsSubjectsData.filter(subjectData => subjectData.topicId === clipTopicId);
			if (natsSubjectsDataFiltered.length !== 0) {
				const lastMeasurement = natsSubjectsDataFiltered[0].lastMeasurement;
				if (lastMeasurement) {
					const fieldName = obj.node.userData.clipFieldName;
					const payloadObject = lastMeasurement.payload as any;
					const value = objectFieldValue(payloadObject, fieldName);
						if (value !== undefined) {
						if (typeof value === 'number') {
							clipValue = value;
						}
					}
				} else {
					if (obj.node.userData.clipMinValue !== undefined) {
						clipValue = obj.node.userData.clipMinValue;
					}
				}
			}
			sensorsState.clipValue = clipValue;
		}
		initialSensorsState[objName] = sensorsState;

		if (obj.node.onOffObjectNames.length !== 0) {
			const objNames = obj.node.onOffObjectNames;
			const objNamesDtm2pdb = objNames.filter(objName => objectOnOffObjNamesDtm2pdb.includes(objName));
			setDefaultOnOffObjectProperty(obj.node, objNamesDtm2pdb, lastDtm2pdbMessage as IMeasurement);
		}

		if (obj.node.customAnimationObjectNames.length !== 0 && lastDtm2pdbMessage) {
			const objNames = obj.node.customAnimationObjectNames;
			const objNamesFiltered = objNames.filter(objName => customAnimationObjNamesDtm2pdb.includes(objName));
			if (objNamesFiltered.length !== 0) {
				setCustomAnimationObjectProperty(obj.node, objNamesFiltered, lastDtm2pdbMessage);
			}
		}
	})
	return initialSensorsState;
}

export const generateInitialAssetsState = (
	assetObjects: IAssetObject[],
	digitalTwinGltfData: IDigitalTwinGltfData,
) => {
	const initialAssetsState: Record<string, AssetState> = {};
	const lastDtm2pdbMessage = findLastDtm2pdbMessage(digitalTwinGltfData);
	const customAnimationObjNamesDtm2pdb = getCustomAnimationObjNames(lastDtm2pdbMessage);
	const objectOnOffObjNamesDtm2pdb = getObjectOnOffObjNames(lastDtm2pdbMessage);
	assetObjects.forEach(obj => {
		const objName = obj.node.name;
		const assetState: AssetState = {
			stateString: "ok",
			highlight: false,
			clipValue: null
		};
		if (lastDtm2pdbMessage) {
			const assetPartIndex = obj.node.userData.assetPartIndex;
			const payloadObject = lastDtm2pdbMessage.payload as any;
			let stateNumber = 0;
			if (payloadObject.assetPartsState && payloadObject.assetPartsState[assetPartIndex - 1]) {
				stateNumber = parseInt(payloadObject.assetPartsState[assetPartIndex - 1], 10);
			}
			if (stateNumber === 1) {
				assetState.stateString = "alerting";
				assetState.highlight = false;
			} else if (stateNumber === 0) {
				assetState.stateString = "ok";
				assetState.highlight = false;
			}
		}

		let clipValue: (number | null) = null;
		const clipSensorRef = obj.node.userData.clipSensorRef;
		const clipTopicId = digitalTwinGltfData.topicIdBySensorRef[clipSensorRef];
		if (clipTopicId !== undefined) {
			const natsSubjectsDataFiltered = digitalTwinGltfData.natsSubjectsData.filter(subjectData => subjectData.topicId === clipTopicId);
			if (natsSubjectsDataFiltered.length !== 0) {
				const lastMeasurement = natsSubjectsDataFiltered[0].lastMeasurement;
				if (lastMeasurement) {
					const fieldName = obj.node.userData.clipFieldName;
					const payloadObject = lastMeasurement.payload as any;
					const value = objectFieldValue(payloadObject, fieldName);
						if (value !== undefined) {
						if (typeof value === 'number') {
							clipValue = value;
						}
					}
				} else {
					if (obj.node.userData.clipMinValue !== undefined) {
						clipValue = obj.node.userData.clipMinValue;
					}
				}
			}
			assetState.clipValue = clipValue;
		}

		initialAssetsState[objName] = assetState;

		if (obj.node.onOffObjectNames.length !== 0) {
			const objNames = obj.node.onOffObjectNames;
			const objNamesDtm2pdb = objNames.filter(objName => objectOnOffObjNamesDtm2pdb.includes(objName));
			setDefaultOnOffObjectProperty(obj.node, objNamesDtm2pdb, lastDtm2pdbMessage as IMeasurement);
		}

		if (obj.node.customAnimationObjectNames.length !== 0 && lastDtm2pdbMessage) {
			const objNames = obj.node.customAnimationObjectNames;
			const objNamesFiltered = objNames.filter(objName => customAnimationObjNamesDtm2pdb.includes(objName));
			if (objNamesFiltered.length !== 0) {
				setCustomAnimationObjectProperty(obj.node, objNamesFiltered, lastDtm2pdbMessage);
			}
		}
	})
	return initialAssetsState;
}

export const generateInitialGenericObjectsState = (
	genericObjects: IGenericObject[],
	digitalTwinGltfData: IDigitalTwinGltfData,
) => {
	const initialGenericObjectsState: Record<string, GenericObjectState> = {};
	const lastDtm2pdbMessage = findLastDtm2pdbMessage(digitalTwinGltfData);
	const customAnimationObjNamesDtm2pdb = getCustomAnimationObjNames(lastDtm2pdbMessage);
	const objectOnOffObjNamesDtm2pdb = getObjectOnOffObjNames(lastDtm2pdbMessage);
	genericObjects.forEach(obj => {
		const objName = obj.node.name;
		const genericObjectState: GenericObjectState = {
			highlight: false,
			clipValue: null,
		};

		let clipValue: (number | null) = null;
		const clipSensorRef = obj.node.userData.clipSensorRef;
		const clipTopicId = digitalTwinGltfData.topicIdBySensorRef[clipSensorRef];
		if (clipTopicId !== undefined) {
			const natsSubjectsDataFiltered = digitalTwinGltfData.natsSubjectsData.filter(subjectData => subjectData.topicId === clipTopicId);
			if (natsSubjectsDataFiltered.length !== 0) {
				const lastMeasurement = natsSubjectsDataFiltered[0].lastMeasurement;
				if (lastMeasurement) {
					const fieldName = obj.node.userData.clipFieldName;
					const payloadObject = lastMeasurement.payload as any;
					const value = objectFieldValue(payloadObject, fieldName);
						if (value !== undefined) {
						if (typeof value === 'number') {
							clipValue = value;
						}
					}
				} else {
					if (obj.node.userData.clipMinValue !== undefined) {
						clipValue = obj.node.userData.clipMinValue;
					}
				}
			}
			genericObjectState.clipValue = clipValue;
		}

		initialGenericObjectsState[objName] = genericObjectState;

		if (obj.node.onOffObjectNames.length !== 0) {
			const objNames = obj.node.onOffObjectNames;
			const objNamesDtm2pdb = objNames.filter(objName => objectOnOffObjNamesDtm2pdb.includes(objName));
			setDefaultOnOffObjectProperty(obj.node, objNamesDtm2pdb, lastDtm2pdbMessage as IMeasurement);
		}

		if (obj.node.customAnimationObjectNames.length !== 0 && lastDtm2pdbMessage) {
			const objNames = obj.node.customAnimationObjectNames;
			const objNamesFiltered = objNames.filter(objName => customAnimationObjNamesDtm2pdb.includes(objName));
			if (objNamesFiltered.length !== 0) {
				setCustomAnimationObjectProperty(obj.node, objNamesFiltered, lastDtm2pdbMessage);
			}
		}
	})
	return initialGenericObjectsState;
}

export const generateInitialFemSimObjectsState = (
	femSimulationObjects: IFemSimulationObject[],
	digitalTwinGltfData: IDigitalTwinGltfData,
	femResultData: any
) => {
	const highlight = false;
	const initialFemSimObjectsState: FemSimulationObjectState[] = [];
	const femResultModalValuesTopic = digitalTwinGltfData.natsSubjectsData.filter(subject => subject.topicRef === "dtm2sim")[0].topicId;
	const lastMeasurement = findLastMeasurement(femResultModalValuesTopic, digitalTwinGltfData);
	const lastDtm2pdbMessage = findLastDtm2pdbMessage(digitalTwinGltfData);
	const customAnimationObjNamesDtm2pdb = getCustomAnimationObjNames(lastDtm2pdbMessage);
	const objectOnOffObjNamesDtm2pdb = getObjectOnOffObjNames(lastDtm2pdbMessage);
	const payloadObject = lastMeasurement?.payload as any;
	const resultFields: any[] = femResultData?.metadata?.resultFields ?? [];
	// those of the last message by the names of the states, or in their order
	let mix: FemMix | null = null;
	try {
		mix = femMixOfMessage(femResultData, payloadObject?.femResultsModalValues, payloadObject?.femResultsParameters);
	} catch (error) {
		// (values of variables that were not calculated together: what the file shows)
		console.warn("FEM results:", error);
	}
	for (let imesh = 0; imesh < femSimulationObjects.length; imesh++) {
		const obj = femSimulationObjects[imesh];
		const resultFieldModalValues: Record<string, number[]> = {};
		for (let ires = 0; ires < resultFields.length; ires++) {
			const resultName = resultFields[ires].resultName;
			// (results of another model, with other meshes, give none: they are not drawn with these objects)
			const measured = lastMeasurement ? payloadObject?.femResultsModalValues?.[imesh]?.[ires] : undefined;
			const defaultValues = femResultData?.meshResults?.[imesh]?.resultFields?.[resultName]?.defaultModalValues;
			resultFieldModalValues[resultName] = measured ?? defaultValues ?? [];
		}

		let clipValue: (number | null) = null;
		const clipSensorRef = obj.node.userData.clipSensorRef;
		const clipTopicId = digitalTwinGltfData.topicIdBySensorRef[clipSensorRef];
		if (clipTopicId !== undefined) {
			const natsSubjectsDataFiltered = digitalTwinGltfData.natsSubjectsData.filter(subjectData => subjectData.topicId === clipTopicId);
			if (natsSubjectsDataFiltered.length !== 0) {
				const lastMeasurement = natsSubjectsDataFiltered[0].lastMeasurement;
				if (lastMeasurement) {
					const fieldName = obj.node.userData.clipFieldName;
					const payloadObject = lastMeasurement.payload as any;
					const value = objectFieldValue(payloadObject, fieldName);
						if (value !== undefined) {
						if (typeof value === 'number') {
							clipValue = value;
						}
					}
				} else {
					if (obj.node.userData.clipMinValue !== undefined) {
						clipValue = obj.node.userData.clipMinValue;
					}
				}
			}
		}

		initialFemSimObjectsState[imesh] = { highlight, clipValue, resultFieldModalValues };

		if (obj.node.onOffObjectNames.length !== 0) {
			const objNames = obj.node.onOffObjectNames;
			const objNamesDtm2pdb = objNames.filter(objName => objectOnOffObjNamesDtm2pdb.includes(objName));
			setDefaultOnOffObjectProperty(obj.node, objNamesDtm2pdb, lastDtm2pdbMessage as IMeasurement);
		}

		if (obj.node.customAnimationObjectNames.length !== 0 && lastDtm2pdbMessage) {
			const objNames = obj.node.customAnimationObjectNames;
			const objNamesFiltered = objNames.filter(objName => customAnimationObjNamesDtm2pdb.includes(objName));
			if (objNamesFiltered.length !== 0) {
				setCustomAnimationObjectProperty(obj.node, objNamesFiltered, lastDtm2pdbMessage);
			}
		}
	}
	return mix ? withFemMix(femResultData, initialFemSimObjectsState, mix) : initialFemSimObjectsState;
}

const setDefaultOnOffObjectProperty = (
	node: IThreeMesh,
	objNamesDtm2pdb: string[],
	lastDtm2pdbMessage: IMeasurement
) => {
	if (node.userData.objectOnOff === "yes") {
		let onOff = "on";
		const objName = node.name;
		if (objNamesDtm2pdb.includes(objName)) {
			const payload = lastDtm2pdbMessage.payload;
			if (payload.objectOnOff[objName]) {
				onOff = payload.objectOnOff[objName]
			}
		} else {
			if (node.userData.defaultObjectOnOff === "off") {
				onOff = "off";
			}
		}
		if (onOff === "on") {
			node.visible = true;
		} else if (onOff === "off") {
			node.visible = false;
		}
		return;
	} else {
		for (const childNode of node.children) {
			setDefaultOnOffObjectProperty(childNode as IThreeMesh, objNamesDtm2pdb, lastDtm2pdbMessage);
		}
	}
}

const setCustomAnimationObjectProperty = (
	node: IThreeMesh,
	objNamesFiltered: string[],
	lastDtm2pdbMessage: IMeasurement
) => {
	const objName = node.name;
	if (objNamesFiltered.includes(objName)) {
		const payload = lastDtm2pdbMessage.payload;
		if (payload.customAnimation[objName]) {
			const msgData = payload.customAnimation[objName]
			if (msgData["position"]) {
				const values = msgData["position"];
				if (Array.isArray(values) && values.length === 3) {
					node.position.set(values[0], values[1], values[2]);
				}
			}
			if (msgData["scale"]) {
				const values = msgData["scale"];
				if (Array.isArray(values) && values.length === 3) {
					node.scale.set(values[0], values[1], values[2]);
				}
			}
			if (msgData["quaternion"]) {
				const values = msgData["quaternion"];
				if (Array.isArray(values) && values.length === 4) {
					const qr = new THREE.Quaternion(values[0], values[1], values[2], values[3]);
					const qres = new THREE.Quaternion().multiplyQuaternions(qr, node.quaternionIni);
					node.quaternion.set(qres.x, qres.y, qres.z, qres.w);
				}
			}
		}
	} else {
		for (const childNode of node.children) {
			setCustomAnimationObjectProperty(childNode as IThreeMesh, objNamesFiltered, lastDtm2pdbMessage);
		}
	}
}

let camera: Camera;
let container: HTMLCanvasElement | null;
// Se guardan las refs (no los elementos): la barra "Name/Type/Collection" se desmonta y vuelve a montar
// al cambiar de vista (3D <-> Pipeline), así que el elemento se lee en cada evento.
type DivRef = { current: HTMLDivElement | null } | null;
let selectedObjTypeRef: DivRef;
let selectedObjNameRef: DivRef;
let selectedObjCollectionNameRef: DivRef;
let openDashboardTab: (url: string) => void;

var sensorsDashboards: IDigitalTwinSensorDashboard[] = [];
var changeObjectHighlight: (objType: string, objName: string, highlighted: boolean) => void;
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let meshList: THREE.Mesh[];
var mouse = {
	isInsideObject: false,
	objSelectable: true,
	objName: "",
	type: "",
	collectionName: "",
	sensorDashboardUrl: ""
};

export const setMeshList = (nodes: any) => {
	meshList = [];
	for (const prop in nodes) {
		const obj = nodes[prop];
		if (obj.type === "Mesh") {
			const objBox = new THREE.Box3().setFromObject(obj);
			objBox.min.sub(obj.position);
			objBox.max.sub(obj.position);
			meshList.push(obj);
		} else if (obj.type === "Group" && obj.children.length !== 0) {
			for (const groupObj of obj.children) {
				const objBox = new THREE.Box3().setFromObject(groupObj);
				objBox.min.sub(groupObj.position);
				objBox.max.sub(groupObj.position);
				meshList.push(groupObj);
			}
		}
	};
}


const getSceneBox = (
	sensorObjects: ISensorObject[],
	assetObjects: IAssetObject[],
	genericObjects: IThreeMesh[],
	femSimulationObject: IFemSimulationObject | null
) => {
	let first = true;
	var box: any;

	sensorObjects.forEach((obj: ISensorObject) => {
		if (first) {
			box = new THREE.Box3().setFromObject(obj.node);
			first = false;
		} else {
			(box as THREE.Box3).expandByObject(obj.node)
		}
	})

	assetObjects.forEach((obj: IAssetObject) => {
		if (first) {
			box = new THREE.Box3().setFromObject(obj.node);
			first = false;
		} else {
			(box as THREE.Box3).expandByObject(obj.node)
		}
	})

	genericObjects.forEach((obj: IThreeMesh) => {
		if (first) {
			box = new THREE.Box3().setFromObject(obj);
			first = false;
		} else {
			(box as THREE.Box3).expandByObject(obj)
		}
	})

	if (femSimulationObject) {
		if (first) {
			box = new THREE.Box3().setFromObject(femSimulationObject.node);
			first = false;
		} else {
			(box as THREE.Box3).expandByObject(femSimulationObject.node)
		}
	}

	return box;
}


export const giveSceneCenter = (
	sensorObjects: ISensorObject[],
	assetObjects: IAssetObject[],
	genericObjects: IThreeMesh[],
	femSimulationObject: IFemSimulationObject | null
) => {
	var box = getSceneBox(sensorObjects, assetObjects, genericObjects, femSimulationObject);
	const center_x = (box.max.x + box.min.x) / 2;
	const center_y = (box.max.y + box.min.y) / 2;
	return [center_x, center_y];
}

export const setParameters = (
	l_camera: Camera,
	l_container: HTMLCanvasElement | null,
	l_selectedObjTypeRef: DivRef,
	l_selectedObjNameRef: DivRef,
	l_selectedObjCollectionNameRef: DivRef,
	l_changeObjectHighlight: (objType: string, objName: string, highlighted: boolean) => void,
	l_sensorsDashboards: IDigitalTwinSensorDashboard[],
	l_openDashboardTab: (url: string) => void,
) => {
	camera = l_camera;
	container = l_container;
	selectedObjTypeRef = l_selectedObjTypeRef;
	selectedObjNameRef = l_selectedObjNameRef;
	selectedObjCollectionNameRef = l_selectedObjCollectionNameRef;
	changeObjectHighlight = l_changeObjectHighlight;
	sensorsDashboards = l_sensorsDashboards;
	openDashboardTab = l_openDashboardTab;
}

const giveDefaultObjectMaterialColor = (obj: any) => {
	let materialColor = new THREE.Color("#7a5270");
	if (obj.userData.type === "sensor") {
		materialColor = new THREE.Color("#23272F");
	} else if (obj.userData.type === "asset") {
		materialColor = new THREE.Color("#828282");
	} else if (obj.userData.type === "femObject") {
		materialColor = new THREE.Color("#F5F5F5");
	} else if (obj.userData.type === "generic") {
		materialColor = new THREE.Color("#7a5270");
	}
	return materialColor;
}

const noEmitColor = new THREE.Color(0, 0, 0);
export const findMaterial = (obj: any, materials: Record<string, THREE.MeshStandardMaterial>) => {
	let objMaterial = null;
	if (obj.type === "Mesh") {
		for (const materialName in materials) {
			if (materials[materialName].uuid === obj.material.uuid) {
				objMaterial = materials[materialName].clone();
				objMaterial.transparent = true;
				objMaterial.opacity = 1;
				// Both faces, except for the glass and liquids of glTF (KHR_materials_transmission): with
				// both faces their back walls are refracted too, and they look milky. They keep the
				// side of the model (doubleSided).
				if (!((objMaterial as THREE.MeshPhysicalMaterial).transmission > 0)) objMaterial.side = 2;
				if (objMaterial.name === "") {
					objMaterial.name = `${obj.name}_material`;
				}
				break;
			}
		}
	}

	if (!objMaterial) {
		const materialColor = giveDefaultObjectMaterialColor(obj);
		objMaterial = new THREE.MeshLambertMaterial({
			color: materialColor,
			emissive: noEmitColor,
			transparent: true,
			opacity: 1,
			side: 2
		});
	}

	return objMaterial;
}

const setQuaternionIniRecursively = (obj: IThreeMesh) => {
	obj.quaternionIni = new THREE.Quaternion().copy(obj.quaternion);
	for (let node of obj.children) {
		if (node.userData.animationType === "custom")
			setQuaternionIniRecursively(node as IThreeMesh)
	}
}

// Cada objeto de primer nivel recibe sus propias copias de los materiales de sus descendientes: en glTF los
// materiales se comparten entre objetos, y al resaltar uno (emissive/opacidad) se iluminaban también los demás.
// Las texturas siguen compartidas (Material.clone no las duplica).
// Material original (el del glTF) de cada malla: si el visor se vuelve a montar con el mismo modelo, los
// materiales se vuelven a preparar a partir de los originales y no de las copias ya modificadas.
const originalMaterialOf = new WeakMap<THREE.Object3D, THREE.Material | THREE.Material[]>();
const originalMaterial = (obj: any) => {
	if (!originalMaterialOf.has(obj)) originalMaterialOf.set(obj, obj.material);
	return originalMaterialOf.get(obj);
};

const cloneDescendantMaterials = (obj: THREE.Object3D) => {
	const clones = new Map<THREE.Material, THREE.Material>();
	const cloneOf = (material: THREE.Material) => {
		let clone = clones.get(material);
		if (!clone) {
			clone = material.clone();
			clones.set(material, clone);
		}
		return clone;
	};
	obj.traverse((child: any) => {
		if (child === obj || !child.material) return;
		const base = originalMaterial(child) as any;
		child.material = Array.isArray(base) ? base.map(cloneOf) : cloneOf(base);
	});
}

// Objetos de primer nivel de cada modelo (ver sortObjects). WeakMap y no userData: Object3D.copy serializa
// userData con JSON y estos objetos tienen referencias circulares.
const topLevelObjectsByRoot = new WeakMap<THREE.Object3D, THREE.Object3D[]>();

// The positions of a FEM mesh as the file has them, read once and kept on the mesh: the viewer draws the results
// (the deformed shape, the bars) on its geometry, and a model parsed earlier comes back from memory (slideModel.ts)
// with the last ones drawn; read again, the deformed shape would be taken for the mesh
export const FEM_ORIGINAL_POSITIONS = "femOriginalPositions";
export const femOriginalGeometry = (obj: THREE.Mesh): Float32Array => {
	const kept = obj.userData[FEM_ORIGINAL_POSITIONS];
	if (kept instanceof Float32Array) return kept;
	const position = obj.geometry.attributes.position;
	const original = new Float32Array(3 * position.count);
	for (let i = 0; i < position.count; i++) {
		original[3 * i] = position.getX(i);
		original[3 * i + 1] = position.getY(i);
		original[3 * i + 2] = position.getZ(i);
	}
	obj.userData[FEM_ORIGINAL_POSITIONS] = original;
	return original;
};

// The surface of a FEM mesh is drawn a little behind its lines (the wireframe of "Show mesh"): they lie in its plane,
// at its depth, and the surface hid them (a flat model seen from the front did not show its mesh at all)
export const behindFemMesh = (material: THREE.Material | THREE.Material[] | undefined): void => {
	for (const m of Array.isArray(material) ? material : material ? [material] : []) {
		m.polygonOffset = true;
		m.polygonOffsetFactor = 1;
		m.polygonOffsetUnits = 1;
	}
};

export const sortObjects: (
	nodes: any,
	materials: Record<string, THREE.MeshStandardMaterial>,
	animations: THREE.AnimationClip[],
	scene?: THREE.Object3D
) => {
	sensorObjects: ISensorObject[],
	assetObjects: IAssetObject[],
	genericObjects: IGenericObject[],
	femSimulationObjects: IFemSimulationObject[],
	sensorsCollectionNames: string[],
	assetsCollectionNames: string[],
	genericObjectsCollectionNames: string[],
	femSimObjectCollectionNames: string[],

} = function (nodes: any, materials: Record<string, THREE.MeshStandardMaterial>, animations: THREE.AnimationClip[], scene?: THREE.Object3D) {
	const sensorObjects: ISensorObject[] = [];
	const assetObjects: IAssetObject[] = [];
	const genericObjects: IGenericObject[] = [];
	const femSimulationObjects: IFemSimulationObject[] = [];
	const genericObjectsCollectionNames: string[] = [];
	const sensorsCollectionNames: string[] = [];
	const assetsCollectionNames: string[] = [];
	const femSimObjectCollectionNames: string[] = [];

	setMeshList(nodes);
	// Raíz del modelo: la escena del glTF (puede no llamarse "Scene" o no tener nombre).
	let root: THREE.Object3D | undefined = scene;
	if (!root) {
		for (const prop in nodes) {
			if (nodes[prop].parent === null) {
				root = nodes[prop];
				break;
			}
		}
	}
	// copia: los objetos se reubican en la escena de R3F al renderizarse. La lista original se guarda en la
	// raíz para que, si el visor se vuelve a montar con el mismo modelo (al volver de otra capa), se encuentren
	// los mismos objetos aunque ya no cuelguen de ella.
	if (root && !topLevelObjectsByRoot.has(root)) topLevelObjectsByRoot.set(root, [...root.children]);
	const objectList: any[] = [...(root ? topLevelObjectsByRoot.get(root)! : [])];
	for (let imesh = 0; imesh < objectList.length; imesh++) {
		const obj = objectList[imesh];
		if (obj.material) obj.material = originalMaterial(obj);
		obj.material = findMaterial(obj, materials);
		if (obj.userData.type !== "femObject") cloneDescendantMaterials(obj);
		setQuaternionIniRecursively(obj);
		switch (obj.userData.type) {
			case "sensor":
				{
					let collectionName = "General";
					if (obj.userData.collectionName) {
						collectionName = obj.userData.collectionName;
					}
					const sensorObject: ISensorObject = {
						node: obj,
						collectionName,
					}
					sensorObjects.push(sensorObject);
					break;
				}
			case "asset":
				{
					let collectionName = "General";
					if (obj.userData.collectionName) {
						collectionName = obj.userData.collectionName;
					}
					const assestObject: IAssetObject = {
						node: obj,
						collectionName,
					}
					assetObjects.push(assestObject);
					break;
				}
			case "femObject":
				{
					const collectionName = obj.name;
					const originalGeometry = femOriginalGeometry(obj);
					const wireframeGeometry = new THREE.WireframeGeometry(obj.geometry);

					const wireFrameMaterial = new THREE.LineBasicMaterial({
						color: 0xffffff,
						linewidth: 1.5,
					});
					const wireFrameMesh = new THREE.LineSegments(wireframeGeometry, wireFrameMaterial);
					wireFrameMesh.scale.set(obj.scale.x, obj.scale.y, obj.scale.z);
					wireFrameMesh.rotation.set(obj.rotation.x, obj.rotation.y, obj.rotation.z);
					wireFrameMesh.position.set(obj.position.x, obj.position.y, obj.position.z);
					const originalMaterial = Object.assign(obj.material);
					// the colours of the results, looked up in the table of the legend at each pixel (femResultMaterial.ts)
					const femResultMaterial = new FemResultMaterial(new Lut("rainbow", 256).lut);
					behindFemMesh(originalMaterial);
					behindFemMesh(femResultMaterial);
					const femSimulationObject: IFemSimulationObject = {
						node: obj,
						originalGeometry,
						wireFrameMesh,
						collectionName,
						femResultMaterial,
						originalMaterial
					}
					femSimulationObjects.push(femSimulationObject);
					break;
				}
			default:
				{
					let collectionName = "General";
					if (obj.userData.collectionName) {
						collectionName = obj.userData.collectionName;
					}
					const genericObject: IGenericObject = {
						node: obj,
						collectionName,
					}
					genericObjects.push(genericObject);
				}
		}
	}

	sensorObjects.forEach((obj: ISensorObject) => {
		const collectionName = obj.collectionName
		if (sensorsCollectionNames.findIndex(name => name === collectionName) === -1) {
			sensorsCollectionNames.push(collectionName);
		}
		nodeAnimations(obj.node, animations);
	})

	assetObjects.forEach((obj: IAssetObject) => {
		const collectionName = obj.collectionName
		if (assetsCollectionNames.findIndex(name => name === collectionName) === -1) {
			assetsCollectionNames.push(collectionName);
		}
		nodeAnimations(obj.node, animations);
	})

	genericObjects.forEach((obj: IGenericObject) => {
		const collectionName = obj.collectionName
		if (genericObjectsCollectionNames.findIndex(name => name === collectionName) === -1) {
			genericObjectsCollectionNames.push(collectionName);
		}
		nodeAnimations(obj.node, animations);
	})

	femSimulationObjects.forEach((obj: IFemSimulationObject) => {
		const collectionName = obj.collectionName
		if (femSimObjectCollectionNames.findIndex(name => name === collectionName) === -1) {
			femSimObjectCollectionNames.push(collectionName);
		}
		nodeAnimations(obj.node, animations);
	})

	assignUnclaimedAnimations(
		[...sensorObjects, ...assetObjects, ...genericObjects].map(obj => obj.node),
		femSimulationObjects.map(obj => obj.node),
		animations
	);

	return {
		sensorObjects,
		assetObjects,
		genericObjects,
		femSimulationObjects,
		sensorsCollectionNames,
		assetsCollectionNames,
		genericObjectsCollectionNames,
		femSimObjectCollectionNames
	}
}

// Clips del glTF que ningún nodo declara (userData.clipName): como en cualquier visor glTF de referencia,
// se reproducen en bucle. Cada pista se asigna al objeto de primer nivel que contiene su nodo (si un clip
// anima varios objetos se reparte entre ellos, con la misma duración para que sigan sincronizados).
// No se tocan las mallas FEM ni los nodos que la plataforma anima con datos (userData.animationType).
const assignUnclaimedAnimations = (
	topLevelNodes: any[],
	femNodes: any[],
	animations: THREE.AnimationClip[]
) => {
	const claimed = new Set<THREE.AnimationClip>();
	[...topLevelNodes, ...femNodes].forEach(node => (node.animations || []).forEach((clip: THREE.AnimationClip) => claimed.add(clip)));
	const ownerByName = new Map<string, any>();
	const excludedNames = new Set<string>();
	topLevelNodes.forEach(top => top.traverse((child: THREE.Object3D) => {
		ownerByName.set(child.name, top);
		if (child.userData?.animationType !== undefined) excludedNames.add(child.name);
	}));
	femNodes.forEach(top => top.traverse((child: THREE.Object3D) => excludedNames.add(child.name)));
	for (const clip of animations) {
		if (claimed.has(clip) || clip.tracks.length === 0) continue;
		const tracksByOwner = new Map<any, THREE.KeyframeTrack[]>();
		for (const track of clip.tracks) {
			const nodeName = THREE.PropertyBinding.parseTrackName(track.name).nodeName;
			const owner = ownerByName.get(nodeName);
			if (!owner || excludedNames.has(nodeName)) continue;
			tracksByOwner.set(owner, [...(tracksByOwner.get(owner) || []), track]);
		}
		for (const [owner, tracks] of tracksByOwner) {
			const ownerClip = tracks.length === clip.tracks.length ? clip : new THREE.AnimationClip(clip.name, clip.duration, tracks);
			owner.animations = [...(owner.animations || []), ownerClip];
			if (!owner.blenderAnimationTypes.includes("blenderEndless")) owner.blenderAnimationTypes.push("blenderEndless");
		}
	}
}

const nodeAnimations = (node: any, animations: THREE.AnimationClip[]) => {
	const nodeAnimations: THREE.AnimationClip[] = [];
	const blenderAnimationTypes: string[] = [];
	const customAnimationObjectNames: string[] = [];
	const onOffObjectNames: string[] = [];
	setNodeAnimationRecursively(
		node,
		0, //Level
		nodeAnimations,
		blenderAnimationTypes,
		customAnimationObjectNames,
		onOffObjectNames,
		animations
	);
	node.animations = nodeAnimations;
	node.blenderAnimationTypes = blenderAnimationTypes;
	node.customAnimationObjectNames = customAnimationObjectNames;
	node.onOffObjectNames = onOffObjectNames;
}

// Busca el clip de animación de un nodo. Blender puede exportar el clip como "<Acción>_<Objeto>"
// (p. ej. "SPARKS_01Action_SPARKS_01") aunque en userData.clipName figure solo "SPARKS_01Action".
const findNodeAnimationClip = (node: any, clipName: string, animations: THREE.AnimationClip[]) => {
	const exact = animations.find(clip => clip.name === clipName);
	if (exact) return exact;
	const withObjectName = animations.find(clip => clip.name === `${clipName}_${node.name}`);
	if (withObjectName) return withObjectName;
	const nodeTrackName = THREE.PropertyBinding.sanitizeNodeName(node.name);
	return animations.find(clip =>
		clip.name.startsWith(clipName) &&
		clip.tracks.length !== 0 &&
		clip.tracks.every(track => THREE.PropertyBinding.parseTrackName(track.name).nodeName === nodeTrackName)
	);
}

const setNodeAnimationRecursively = (
	node: any,
	level: number,
	nodeAnimations: THREE.AnimationClip[],
	blenderAnimationTypes: string[],
	customAnimationObjectNames: string[],
	onOffObjectNames: string[],
	animations: THREE.AnimationClip[]
) => {
	if (node.userData !== undefined) {
		if (node.userData.animationType !== undefined) {
			if (node.userData.clipName !== undefined) {
				const objAnimation = findNodeAnimationClip(node, node.userData.clipName, animations);
				if (objAnimation) {
					nodeAnimations.push(objAnimation);
					if (node.userData.animationType === "blenderTemporary") {
						if (level === 0) blenderAnimationTypes.push("blenderTemporary")
					} else if (node.userData.animationType === "blenderEndless") {
						if (!blenderAnimationTypes.includes("blenderEndless")) {
							blenderAnimationTypes.push("blenderEndless");
						}
					}
				}
			}
			if (node.userData.animationType === "custom") {
				customAnimationObjectNames.push(node.name);
			}
		}
		if (node.userData.objectOnOff === "yes") {
			onOffObjectNames.push(node.name);
		}
	}

	for (const node_child of node.children) {
		setNodeAnimationRecursively(
			node_child,
			level + 1,
			nodeAnimations,
			blenderAnimationTypes,
			customAnimationObjectNames,
			onOffObjectNames,
			animations
		);
	}
}

function sendCustomEvent(eventName: string, data: any) {
	var event = new CustomEvent(eventName, { detail: data });
	window.dispatchEvent(event);
}

function findSelectableHit(intersects: THREE.Intersection<THREE.Object3D>[]) {
	for (let i = 0; i < intersects.length; i++) {
		const obj = intersects[i].object;
		if (obj.parent && obj.parent.userData.selectable === "false") {
			continue
		}
		if (obj.userData.selectable === undefined || obj.userData.selectable === "true") {
			return intersects[i];
		}
	}
}

// The value of an internal force diagram under the pointer, in a tooltip by it: a strip is not an object for the
// user, so it does not show its name nor lights up (femProbe.ts).
let probeTip: HTMLDivElement | null = null;
const showProbe = (text: string, clientX: number, clientY: number) => {
	const host = container?.parentElement;
	if (!host) return;
	if (!probeTip || probeTip.parentElement !== host) {
		probeTip?.remove();
		probeTip = document.createElement("div");
		probeTip.setAttribute("role", "tooltip");
		probeTip.dataset.testid = "fem-probe";
		Object.assign(probeTip.style, {
			position: "absolute",
			pointerEvents: "none",
			zIndex: "20",
			padding: "4px 8px",
			borderRadius: "4px",
			background: "rgba(17, 24, 39, 0.92)",
			color: "#f9fafb",
			font: "13px system-ui, sans-serif",
			whiteSpace: "nowrap",
			boxShadow: "0 2px 6px rgba(0, 0, 0, 0.4)",
		});
		host.appendChild(probeTip);
	}
	const rect = host.getBoundingClientRect();
	probeTip.textContent = text;
	probeTip.style.left = `${clientX - rect.left + 14}px`;
	probeTip.style.top = `${clientY - rect.top + 14}px`;
	probeTip.style.display = "block";
};
export const hideProbe = () => {
	if (probeTip) probeTip.style.display = "none";
};

export const get_mesh_intersect = (lx: number, ly: number) => {
	let objName = "";
	let type = "";
	let collectionName = "";
	let selectable = true;
	let sensorDashboardUrl = "";

	if (container && meshList && meshList.length) {
		const rect = container.getBoundingClientRect();
		pointer.x = ((lx - rect.left) / rect.width) * 2 - 1;
		pointer.y = - ((ly - rect.top) / rect.height) * 2 + 1;
		camera.projectionMatrixInverse = new THREE.Matrix4();
		camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
		raycaster.setFromCamera(pointer, camera);
		const intersects = raycaster.intersectObjects(meshList);
		const hit = findSelectableHit(intersects);
		const probe = femProbeOf(hit?.object);
		const probed = probe && hit ? femProbeValue(probe, hit) : undefined;
		if (probe && probed !== undefined && Number.isFinite(probed)) showProbe(femProbeLabel(probe, probed), lx, ly);
		else hideProbe();
		const selectedObj = probe && !probe.selectable ? undefined : hit?.object;
		if (selectedObj !== undefined) {
			objName = selectedObj.name;
			if (selectedObj.userData.type) {
				type = selectedObj.userData.type;
			} else {
				type = "generic";
			}
			if (type === "femObject") collectionName = objName;
			else {
				if (selectedObj.userData.collectionName) {
					collectionName = selectedObj.userData.collectionName;
				} else collectionName = "General";
			}

			const isSelectable = selectedObj.userData.selectable;
			if (isSelectable !== undefined && isSelectable === "false") {
				selectable = false;
			}
			if (type === "sensor") {
				const sensorRef = selectedObj.userData.sensorRef;
				if (sensorRef && sensorsDashboards.length !== 0) {
					const sensorDashboard = sensorsDashboards.filter(sensor => sensor.sensorRef === sensorRef)[0];
					sensorDashboardUrl = sensorDashboard.dashboardUrl;
				}
			}
		}
	}
	return [objName, type, collectionName, selectable, sensorDashboardUrl];
}


const processMouseEvent = (
	event_name: string,
	event: MouseEvent
) => {
	event.preventDefault();

	const [
		objName,
		type,
		collectionName,
		selectable,
		sensorDashboardUrl
	] = get_mesh_intersect(event.clientX, event.clientY);

	if (selectable) {
		if (objName !== "" && type) {
			if ((mouse.objName !== "") && (mouse.objName !== objName)) {
				//jump from object to object, exist last one
				mouse.isInsideObject = false;
				mouse.type = "";
				mouse.collectionName = "";
			}
			mouse.objName = objName as string;
			mouse.collectionName = collectionName as string;
			if (!mouse.isInsideObject) {
				sendCustomEvent("mesh_mouse_enter", { type, name: mouse.objName, collectionName: mouse.collectionName });
			}
			mouse.isInsideObject = true;
			mouse.type = type as string;
			mouse.objSelectable = true;
			if (type === "sensor" && sensorDashboardUrl !== "") {
				mouse.sensorDashboardUrl = sensorDashboardUrl as string;
			}

			sendCustomEvent(event_name, { type, name: mouse.objName, collectionName: mouse.collectionName });
		}
		else {
			if (mouse.isInsideObject) {
				sendCustomEvent("mesh_mouse_exit", { type: mouse.type, name: mouse.objName });
				mouse.isInsideObject = false;
				mouse.type = "";
				mouse.objSelectable = false;
			}
		}
	} else {
		if (mouse.isInsideObject) {
			sendCustomEvent("mesh_mouse_exit", { type: mouse.type, name: mouse.objName });
			mouse.isInsideObject = false;
			mouse.type = "";
		}
		mouse.collectionName = "";
		mouse.objSelectable = false;
	}
}

export const onTouch = (event: TouchEvent) => {
	event.preventDefault();
	if (event.type === "touchstart") {
		const [objName, type] = get_mesh_intersect(event.targetTouches[0].clientX, event.targetTouches[0].clientY);
		if (objName !== "") {
			sendCustomEvent("mesh_touch_start", { type, name: objName });
		}
	}
}

export const onMouseDown = (event: MouseEvent) => {
	processMouseEvent("mesh_mouse_down", event)
}


export const onMouseClick = (event: any) => {
	processMouseEvent("mesh_mouse_down", event);
	if (mouse.type === "sensor" && mouse.objName !== "" && mouse.objSelectable) {
		if (mouse.sensorDashboardUrl === "") {
			toast.warning("Sensor dashboard url not defined");
		} else {
			;
			openDashboardTab(mouse.sensorDashboardUrl);
		}
	}
}

export const onMouseMove = (event: MouseEvent) => {
	processMouseEvent("mesh_mouse_move", event)
}

// Leaving the canvas ends the hover of the object under the pointer too: otherwise it stays highlighted (and
// named in the panel) until the pointer comes back over the empty background
export const onMouseLeave = () => {
	hideProbe();
	if (mouse.isInsideObject) sendCustomEvent("mesh_mouse_exit", { type: mouse.type, name: mouse.objName });
	mouse.isInsideObject = false;
	mouse.objName = "";
	mouse.type = "";
	mouse.collectionName = "";
	mouse.objSelectable = false;
	mouse.sensorDashboardUrl = "";
};

export const onMeshMouseEnter = (e: any) => {
	if (container) container.style.cursor = "pointer";
	const objName = e.detail.name;
	const type = e.detail.type;
	const collectionName = e.detail.collectionName;
	changeObjectHighlight(type, objName, true);
	if (selectedObjNameRef?.current) selectedObjNameRef.current.innerHTML = `Name: ${objName}`;
	if (selectedObjTypeRef?.current) selectedObjTypeRef.current.innerHTML = `Type: ${type}`;
	if (selectedObjCollectionNameRef?.current) selectedObjCollectionNameRef.current.innerHTML = `Collection: ${collectionName}`;
}

export const onMeshMouseExit = (e: any) => {
	if (container) container.style.cursor = "default";
	const objName = e.detail.name;
	const type = e.detail.type;
	changeObjectHighlight(type, objName, false);
	if (selectedObjNameRef?.current) selectedObjNameRef.current.innerHTML = "Name: -";
	if (selectedObjTypeRef?.current) selectedObjTypeRef.current.innerHTML = "Type: -";
	if (selectedObjCollectionNameRef?.current) selectedObjCollectionNameRef.current.innerHTML = "Collection: -";
}


export const createUrl = (gltfData: any) => {
	let gltfUrl: string;
	if (typeof gltfData === 'string') {
		const binaryDataGltf = [];
		binaryDataGltf.push(gltfData);
		gltfUrl = URL.createObjectURL(new Blob(binaryDataGltf));
	} else {
		gltfUrl = URL.createObjectURL(gltfData);
	}

	return gltfUrl;
}

export const defaultVisibility = (
	obj: THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.MeshLambertMaterial | THREE.Material[]>
) => {
	let defVisibility = true;
	if (obj.userData.visible !== undefined && obj.userData.visible === "false") defVisibility = false;
	return defVisibility;
}

export const defaultOpacity = (
	obj: THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.MeshLambertMaterial | THREE.Material[]>
) => {
	let defOpacity = 1;
	if (obj.userData.opacity !== undefined) defOpacity = obj.userData.opacity;
	return defOpacity;
}


export const readFemSimulationInfo = (
	legendRenderer: THREE.WebGLRenderer,
	femResultData: any,
	setFemSimulationGeneralInfo: (femSimulationGeneralInfo: Record<string, IResultRenderInfo>) => void,
) => {
	setFemSimulationGeneralInfo(createFemSimulationInfo(legendRenderer, femResultData));
}

// The colours and the legend of each result. A legend is made when it is first shown: a model that is updated by
// messages (femUpdate.ts) has new ones each time.
export const createFemSimulationInfo = (legendRenderer: THREE.WebGLRenderer, femResultData: any): Record<string, IResultRenderInfo> => {
	const colorMap = 'rainbow';
	const numberOfColors = 256; //512;
	const legendLayout: string = 'vertical';
	legendRenderer.autoClear = false;
	legendRenderer.setPixelRatio(window.devicePixelRatio);
	// (it would clear the legend on each update)
	if (legendRenderer.domElement.style.width !== "180px") legendRenderer.setSize(180, 360);

	const femSimulationGeneralInfo: Record<string, IResultRenderInfo> = {};
	const resultFields: any[] = femResultData?.metadata?.resultFields ?? [];

	for (let ires = 0; ires < resultFields.length; ires++) {
		const legendCamera = new THREE.PerspectiveCamera(20, 0.5, 1, 10000);
		legendCamera.position.set(11, 9.5, 40);
		const resultLut = new Lut(colorMap, numberOfColors);
		let maxValue = resultFields[ires].maxValue;
		if (resultFields[ires].maxValue === resultFields[ires].minValue) maxValue += 1.0e-5;
		resultLut.setMax(maxValue);
		resultLut.setMin(resultFields[ires].minValue);

		const createLegendScene = () => {
			const legendScene = new THREE.Scene();
			legendScene.background = new THREE.Color("#141619");
			let legend: THREE.Mesh;

			if (legendLayout === 'horizontal') {
				legend = resultLut.setLegendOn({ 'layout': 'horizontal', 'position': { 'x': 21, 'y': 6, 'z': 5 } });
			}
			else {
				legend = resultLut.setLegendOn();
			}
			legendScene.add(legend);
			const title = resultFields[ires].resultName;
			const um = resultFields[ires].units;
			var labels = resultLut.setLegendLabels({ title, um, ticks: 5 }) as ILegendLabels;
			if (labels) {
				legendScene.add(labels.title);
				for (var ilabel = 0; ilabel < Object.keys(labels['ticks']).length; ilabel++) {
					legendScene.add(labels['ticks'][ilabel]);
					legendScene.add(labels['lines'][ilabel]);
				}
			}
			return legendScene;
		};

		let made: THREE.Scene | null = null;
		const resultRenderInfo = {
			resultLut,
			legendCamera,
			get legendScene() {
				return (made ??= createLegendScene());
			},
			legendRenderer,
			dispose: () => {
				made?.traverse((obj: any) => {
					obj.geometry?.dispose();
					obj.material?.map?.dispose();
					obj.material?.dispose();
				});
				made = null;
			},
		};
		femSimulationGeneralInfo[resultFields[ires].resultName] = resultRenderInfo;
	}

	return femSimulationGeneralInfo;
}


export const setAnimationMixerRecursively = (
	obj: IThreeMesh,
	meshRef: any,
	mixer: THREE.AnimationMixer | null = null,
	setMixer: (value: React.SetStateAction<THREE.AnimationMixer | null>) => void,
	clipsDuration: number | null = null,
	setClipsDuration: (value: React.SetStateAction<number>) => void
) => {
	if (obj.animations.length !== 0 && !(obj.animations as any).includes(undefined)) {
		if (obj.userData.clipName) {
			const clip = obj.animations[0];
			if (!mixer) mixer = new THREE.AnimationMixer(meshRef);
			const action = mixer.clipAction(clip);
			action.play();
			if (!clipsDuration) {
				clipsDuration = obj.animations[0].duration - 0.00001;
				setClipsDuration(clipsDuration);
			}
			setMixer(mixer);
		}
	}
	for (const node_child of obj.children) {
		setAnimationMixerRecursively(node_child as any, meshRef, mixer, setMixer, clipsDuration, setClipsDuration)
	}
}
