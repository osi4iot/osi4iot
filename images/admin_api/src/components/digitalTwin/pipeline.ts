import { newUid } from "../../utils/uid";
import type { Id } from "../../types/id";
import { measuresPosition } from "../../utils/sensorLook";
import natsClient from "../../config/natsConfig";
import pool from "../../config/dbconfig";
import PipelineDto from "./pipeline.dto";
import PipelineNodeDto from "./pipelineNode.dto";
import {
	ensureDigitalTwinPipelineTopics,
	getDigitalTwinByProp,
	updateDigitalTwinPipelineFileDataById,
} from "./digitalTwinDAL";
import PipelineFileDataDto from "./pipelineFileData.dto";
import { areCyclesInPipeline, areThereInjectTopicsInPublish } from "./pipeline_cycles_detection";
import IDigitalTwin from "./digitalTwin.interface";
import { getGroupByProp } from "../group/groupDAL";
import { getOrganizationByProp } from "../organization/organizationDAL";
import { pipelineModelsProblem } from "../provider/llmProvider";

// Función auxiliar para generar un UID único basado en el nombre
export const createDigitalTwinPipeline = async (
	digitalTwinId: Id,
	pipelineData: PipelineDto,
	groupId: Id,
	isDefault = false
): Promise<void> => {
	const pipelineNodes = pipelineData.nodes;
	const group = await getGroupByProp("id", groupId);
	const org = await getOrganizationByProp("id", group.orgId);
	const digitalTwin = await getDigitalTwinByProp("id", digitalTwinId);

	const hasInjectNodesInPublish = areThereInjectTopicsInPublish(pipelineNodes);
	if (hasInjectNodesInPublish) {
		throw new Error("The pipeline contains 'inject' or 'approval' topics in 'Publish' nodes, which is not allowed.");
	}

	const hasCycles = await areCyclesInPipeline(digitalTwin, pipelineNodes, group);
	if (hasCycles) {
		throw new Error("The pipeline contains cycles, which is not allowed.");
	}

	for (const node of pipelineNodes) {
		if (node.type === "AiAgent") {
			const orgLlmEnabled = org?.llmEnabled || false;
			const groupLlmEnabled = group?.llmEnabled || false;

			if (!orgLlmEnabled) {
				throw new Error("LLM is not enabled for this organization.");
			}

			if (!groupLlmEnabled) {
				throw new Error("LLM is not enabled for this group.");
			}
		}
	}
	const modelsProblem = await pipelineModelsProblem(group.orgId, pipelineNodes);
	if (modelsProblem) throw new Error(modelsProblem);

	// Primer paso: procesar todos los nodos y generar UIDs si es necesario
	pipelineNodes.forEach((node) => {
		if (!node.nodeUid) {
			node.nodeUid = newUid();
		}
	});

	const updatePipelineDto: PipelineFileDataDto = {
		pipelineFileName: pipelineData.pipelineFileName,
		pipelineFileLastModifDate: pipelineData.pipelineFileLastModifDate,
		pipelineFileData: JSON.stringify(pipelineData.nodes),
	};
	await updateDigitalTwinPipelineFileDataById(digitalTwinId, groupId, updatePipelineDto, isDefault);

	if (!isDefault) {
		// Digital twins from older versions get their pipeline topics here; their admin events
		// go before the pipeline's on the same subject, so the pipeline finds them.
		await ensureDigitalTwinPipelineTopics(groupId, digitalTwinId, digitalTwin.digitalTwinUid);
		const context = {
			digitalTwinId,
			groupId,
		};
		await natsClient.jsPublish("pipeline_action", "create", digitalTwinId, context);
	}
};

export const updateDigitalTwinPipeline = async (
	digitalTwinId: Id,
	pipelineData: PipelineDto,
	groupId: Id
): Promise<void> => {
	const group = await getGroupByProp("id", groupId);
	const org = await getOrganizationByProp("id", group.orgId);
	const digitalTwin = await getDigitalTwinByProp("id", digitalTwinId);
	const hasInjectNodesInPublish = areThereInjectTopicsInPublish(pipelineData.nodes);
	if (hasInjectNodesInPublish) {
		throw new Error("The pipeline contains 'inject' or 'approval' topics in 'Publish' nodes, which is not allowed.");
	}

	const hasCycles = await areCyclesInPipeline(digitalTwin, pipelineData.nodes, group);
	if (hasCycles) {
		throw new Error("The pipeline contains cycles, which is not allowed.");
	}

	for (const node of pipelineData.nodes) {
		if (node.type === "AiAgent") {
			const orgLlmEnabled = org?.llmEnabled || false;
			const groupLlmEnabled = group?.llmEnabled || false;

			if (!orgLlmEnabled) {
				throw new Error("LLM is not enabled for this organization.");
			}

			if (!groupLlmEnabled) {
				throw new Error("LLM is not enabled for this group.");
			}
		}
	}
	const modelsProblem = await pipelineModelsProblem(group.orgId, pipelineData.nodes);
	if (modelsProblem) throw new Error(modelsProblem);

	pipelineData.nodes.forEach((node) => {
		if (!node.nodeUid) {
			node.nodeUid = newUid();
		}
	});

	const updatePipelineDto: PipelineFileDataDto = {
		pipelineFileName: pipelineData.pipelineFileName,
		pipelineFileLastModifDate: pipelineData.pipelineFileLastModifDate,
		pipelineFileData: JSON.stringify(pipelineData.nodes),
	};
	await updateDigitalTwinPipelineFileDataById(digitalTwinId, groupId, updatePipelineDto);

	// Digital twins from older versions get their pipeline topics here; their admin events
	// go before the pipeline's on the same subject, so the pipeline finds them.
	await ensureDigitalTwinPipelineTopics(groupId, digitalTwinId, digitalTwin.digitalTwinUid);

	const reinitialize = pipelineData.reinitialize || false;
	const context = {
		groupId,
		reinitialize,
	};
	await natsClient.jsPublish("pipeline_action", "update", digitalTwinId, context);
};

export const deleteDigitalTwinPipeline = async (digitalTwinId: Id, groupId: Id): Promise<void> => {
	const updatePipelineDto: PipelineFileDataDto = {
		pipelineFileName: "-",
		pipelineFileLastModifDate: "-",
		pipelineFileData: "",
	};

	const context = {
		groupId,
	};
	await natsClient.jsPublish("pipeline_action", "delete", digitalTwinId, context);

	await updateDigitalTwinPipelineFileDataById(digitalTwinId, groupId, updatePipelineDto);
};

export const applyPipelineAction = async (
	digitalTwin: IDigitalTwin,
	action: string,
	reinitialize: boolean,
	groupId: Id
): Promise<void> => {
	if (!["start", "stop", "restart"].includes(action)) {
		throw new Error("Invalid action. Allowed actions are: start, stop, restart.");
	}

	const digitalTwinId = digitalTwin.id;

	const context = {
		groupId,
		reinitialize,
	};
	await natsClient.jsPublish("pipeline_action", action, digitalTwinId, context);
};

// Whether some sensor gives the position of its asset
export const hasGeolocationSensor = (sensors: { measurements?: unknown }[]): boolean =>
	sensors.some((sensor) => measuresPosition(sensor.measurements));

// The default pipeline of a digital twin: every dev2pdb message of its asset and its subassets stored in the IoT DB and, when the asset
// has a geolocation sensor (withGeolocation), its position kept in the asset state (section geolocation) for the map
// the names of the pipelines a twin is made with (an edited one is saved as pipeline_<uid>.yml or with the name of its file)
export const DEFAULT_PIPELINE_FILE_NAMES = ["pipeline_all_dev2pdb.yml", "-"];

// The Listen node of the measurements of the subassets (pipelines nodes/listenSubassets.go). It is not the one of the
// asset: that one also keeps the position of the asset
const SUBASSETS_TOPIC_REF = "all_dev2pdb_subassets";
const subassetsListener = (functionUid: string): PipelineNodeDto => ({
	nodeUid: newUid(),
	name: "Listen subassets dev2pdb",
	type: "Listen",
	x: 30,
	// below the node of the position of the asset, if there is one
	y: 250,
	numOutputs: 1,
	settings: JSON.stringify({ listenTo: "Topic reference", topic: SUBASSETS_TOPIC_REF }),
	wires: [[{ nodeEndUid: functionUid }]],
});

export const createDefaultPipelineDataForDigitalTwin = (withGeolocation = false): PipelineDto => {
	const defaultPipeline: PipelineDto = {
		pipelineFileName: "pipeline_all_dev2pdb.yml",
		pipelineFileLastModifDate: new Date().toISOString(),
		nodes: [],
	};

	const nodeCommentUid: string = newUid();
	const nodeCommentSettings = {
		comment: "Store all dev2pdb topics of the asset and its subassets in IoT DB",
	};

	const nodeListenerUid: string = newUid();
	const nodeListenerSettings = {
		listenTo: "Topic reference",
		topic: "all_dev2pdb",
	};
	const nodeFunctionUid: string = newUid();
	const nodeFunctionSettings = {
		onMessageScript: `function process(msg) {
    const go = Go();
    const { log, utils } = go.All();

    const topic = utils.GetTopicFromMessage(msg);
    msg.payload.sql = {
        "action": "Insert",
        "insertTopic": topic
    };

    return msg;
}`,
		onInitializationScript: `function init() {
    const go = Go();
    const { log, time } = go.All();

    // Your code here
}`,
		onStartScript: `function start() {
    const go = Go();
    const { log, time } = go.All();

    // Your code here
}`,
		debugEnabled: false,
	};

	const nodeIoTDBUid: string = newUid();
	const nodeIoTDBSettings = {
		paramOptions: "query_from_payload",
		action: "Insert",
		topicRef: "dev2pdb_2",
		sqlQuery: "SELECT * FROM iot_table WHERE topic = $topic",
		startTime: "now-25s",
		endTime: "now",
		queryMode: "query_from_payload",
	};

	defaultPipeline.nodes.push(
		{
			nodeUid: nodeCommentUid,
			name: "Comment 1",
			type: "Comment",
			x: 30,
			y: 40,
			numOutputs: 0,
			settings: JSON.stringify(nodeCommentSettings),
			wires: [],
		},
		{
			nodeUid: nodeListenerUid,
			name: "Listen all dev2pdb",
			type: "Listen",
			x: 30,
			y: 90,
			numOutputs: 1,
			settings: JSON.stringify(nodeListenerSettings),
			wires: [[{ nodeEndUid: nodeFunctionUid }]],
		},
		{
			nodeUid: nodeFunctionUid,
			name: "Set sql query",
			type: "Function",
			x: 180,
			y: 90,
			numOutputs: 1,
			settings: JSON.stringify(nodeFunctionSettings),
			wires: [[{ nodeEndUid: nodeIoTDBUid }]],
		},
		{
			nodeUid: nodeIoTDBUid,
			name: "Store in IoT DB",
			type: "IoTDb",
			x: 320,
			y: 90,
			numOutputs: 0,
			settings: JSON.stringify(nodeIoTDBSettings),
			wires: [],
		},
		subassetsListener(nodeFunctionUid)
	);

	if (withGeolocation) {
		const nodeGeolocationUid: string = newUid();
		const nodeGeolocationSettings = {
			action: "Update geolocation of current asset",
			setStateMode: "custom_state",
			customState: '{\n    "status": "OK"\n}',
		};
		const listener = defaultPipeline.nodes.find((node) => node.nodeUid === nodeListenerUid);
		if (listener) listener.wires[0].push({ nodeEndUid: nodeGeolocationUid });
		defaultPipeline.nodes.push({
			nodeUid: nodeGeolocationUid,
			name: "Keep the asset position",
			type: "AssetState",
			x: 180,
			y: 170,
			numOutputs: 1,
			settings: JSON.stringify(nodeGeolocationSettings),
			wires: [[]],
		});
		const comment = defaultPipeline.nodes.find((node) => node.nodeUid === nodeCommentUid);
		if (comment) comment.settings = JSON.stringify({ comment: "Store all dev2pdb topics of the asset and its subassets in IoT DB, and the asset position in its state" });
	}

	return defaultPipeline;
};

export const createDefaultPipelineDataForSystemMonitoring = (): PipelineDto => {
	const defaultPipeline: PipelineDto = {
		pipelineFileName: "pipeline_system_monitoring.yml",
		pipelineFileLastModifDate: new Date().toISOString(),
		nodes: [],
	};

	const nodeCommentUid: string = newUid();
	const nodeCommentSettings = {
		comment: "Listen system alerts",
	};

	const nodeListenerUid: string = newUid();
	const nodeListenerSettings = {
		listenTo: "Topic reference",
		topic: "system_6",
	};
	const nodeFunctionUid: string = newUid();
	const nodeFunctionSettings = {
		onMessageScript: `function process(msg) {
    const go = Go();
    const { log, utils } = go.All();

    const payload = msg.payload;
    log.Infof("Payload=%+v", payload);

    return msg;
}`,
		onInitializationScript: `function init() {
    const go = Go();
    const { log, time } = go.All();

    // Your code here
}`,
		onStartScript: `function start() {
    const go = Go();
    const { log, time } = go.All();

    // Your code here
}`,
		debugEnabled: false,
	};

	defaultPipeline.nodes.push(
		{
			nodeUid: nodeCommentUid,
			name: "Comment 1",
			type: "Comment",
			x: 30,
			y: 40,
			numOutputs: 0,
			settings: JSON.stringify(nodeCommentSettings),
			wires: [],
		},
		{
			nodeUid: nodeListenerUid,
			name: "Listen alert",
			type: "Listen",
			x: 30,
			y: 90,
			numOutputs: 1,
			settings: JSON.stringify(nodeListenerSettings),
			wires: [[{ nodeEndUid: nodeFunctionUid }]],
		},
		{
			nodeUid: nodeFunctionUid,
			name: "Log alert",
			type: "Function",
			x: 150,
			y: 90,
			numOutputs: 1,
			settings: JSON.stringify(nodeFunctionSettings),
			wires: [],
		},
	);
	return defaultPipeline;
};
