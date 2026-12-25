import natsClient from "../../config/natsConfig";
import { nanoid } from "nanoid";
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

// Función auxiliar para generar un UID único basado en el nombre
const generateUid = (): string => {
	const uid = nanoid(20).replace(/-/g, "x").replace(/_/g, "X");
	return uid;
};

export const createDigitalTwinPipeline = async (
	digitalTwinId: number,
	pipelineData: PipelineDto,
	groupId: number,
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

	// Primer paso: procesar todos los nodos y generar UIDs si es necesario
	pipelineNodes.forEach((node) => {
		if (!node.nodeUid) {
			node.nodeUid = generateUid();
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
	digitalTwinId: number,
	pipelineData: PipelineDto,
	groupId: number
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

	pipelineData.nodes.forEach((node) => {
		if (!node.nodeUid) {
			node.nodeUid = generateUid();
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

export const deleteDigitalTwinPipeline = async (digitalTwinId: number, groupId: number): Promise<void> => {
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
	groupId: number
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

// The sensor types whose messages carry the position of an asset that moves (latitude, longitude)
export const GEOLOCATION_SENSOR_TYPES = ["Mobile geolocation", "Geolocation"];

export const hasGeolocationSensor = (sensors: { sensorType?: string }[]): boolean =>
	sensors.some((sensor) => GEOLOCATION_SENSOR_TYPES.includes(sensor.sensorType ?? ""));

// The default pipeline of a digital twin: every dev2pdb message of its asset and its subassets stored in the IoT DB and, when the asset
// has a geolocation sensor (withGeolocation), its position kept in the asset state (section geolocation) for the map
// the names of the pipelines a twin is made with (an edited one is saved as pipeline_<uid>.yml or with the name of its file)
export const DEFAULT_PIPELINE_FILE_NAMES = ["pipeline_all_dev2pdb.yml", "-"];

// The Listen node of the measurements of the subassets (pipelines nodes/listenSubassets.go). It is not the one of the
// asset: that one also keeps the position of the asset
const SUBASSETS_TOPIC_REF = "all_dev2pdb_subassets";
const subassetsListener = (functionUid: string): PipelineNodeDto => ({
	nodeUid: generateUid(),
	name: "Listen subassets dev2pdb",
	type: "Listen",
	x: 30,
	// below the node of the position of the asset, if there is one
	y: 250,
	numOutputs: 1,
	settings: JSON.stringify({ listenTo: "Topic reference", topic: SUBASSETS_TOPIC_REF }),
	wires: [[{ nodeEndUid: functionUid }]],
});

// The nodes of a default pipeline of before with that of the subassets; null: it has it, or it is not the default one
export const withSubassetsListener = (nodes: PipelineNodeDto[]): PipelineNodeDto[] | null => {
	const topicOf = (node: PipelineNodeDto): unknown => {
		try {
			return node.type === "Listen" ? JSON.parse(node.settings)?.topic : undefined;
		} catch {
			return undefined;
		}
	};
	if (!Array.isArray(nodes) || nodes.some((node) => topicOf(node) === SUBASSETS_TOPIC_REF)) return null;
	const wired = (nodes.find((node) => topicOf(node) === "all_dev2pdb")?.wires ?? []).flat();
	const store = nodes.find((node) => node.name === "Set sql query" && node.type === "Function" && wired.some((w) => w.nodeEndUid === node.nodeUid));
	return store ? [...nodes, subassetsListener(store.nodeUid)] : null;
};

// The default pipelines of before store also the measurements of the subassets (at start, one replica)
export const migrateDefaultPipelines = async (log: (message: string) => void): Promise<number> => {
	const twins = await pool.query<{ id: string; groupId: string; name: string; data: string }>(
		`SELECT id, group_id AS "groupId", pipeline_file_name AS name, pipeline_file_data AS data
		FROM grafanadb.digital_twin WHERE pipeline_file_name = $1 AND pipeline_file_data NOT LIKE $2 ORDER BY id`,
		[DEFAULT_PIPELINE_FILE_NAMES[0], `%${SUBASSETS_TOPIC_REF}%`]
	);
	let changed = 0;
	for (const twin of twins.rows) {
		try {
			const nodes = withSubassetsListener(JSON.parse(twin.data || "[]"));
			if (!nodes) continue;
			await updateDigitalTwinPipeline(
				Number(twin.id),
				{ pipelineFileName: twin.name, pipelineFileLastModifDate: new Date().toISOString(), nodes },
				Number(twin.groupId)
			);
			changed++;
		} catch (error) {
			log(`The default pipeline of digital twin ${twin.id} was not changed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return changed;
};

export const createDefaultPipelineDataForDigitalTwin = (withGeolocation = false): PipelineDto => {
	const defaultPipeline: PipelineDto = {
		pipelineFileName: "pipeline_all_dev2pdb.yml",
		pipelineFileLastModifDate: new Date().toISOString(),
		nodes: [],
	};

	const nodeCommentUid: string = generateUid();
	const nodeCommentSettings = {
		comment: "Store all dev2pdb topics of the asset and its subassets in IoT DB",
	};

	const nodeListenerUid: string = generateUid();
	const nodeListenerSettings = {
		listenTo: "Topic reference",
		topic: "all_dev2pdb",
	};
	const nodeFunctionUid: string = generateUid();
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

	const nodeIoTDBUid: string = generateUid();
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
		const nodeGeolocationUid: string = generateUid();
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

	const nodeCommentUid: string = generateUid();
	const nodeCommentSettings = {
		comment: "Listen system alerts",
	};

	const nodeListenerUid: string = generateUid();
	const nodeListenerSettings = {
		listenTo: "Topic reference",
		topic: "system_6",
	};
	const nodeFunctionUid: string = generateUid();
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
