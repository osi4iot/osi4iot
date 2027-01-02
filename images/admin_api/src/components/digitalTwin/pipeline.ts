import type { PoolClient } from "pg";
import { newUid } from "../../utils/uid";
import type { Id } from "../../types/id";
import { measuresPosition } from "../../utils/sensorLook";
import natsClient from "../../config/natsConfig";
import pool from "../../config/dbconfig";
import PipelineDto from "./pipeline.dto";
import PipelineNodeDto from "./pipelineNode.dto";
import { ensureDigitalTwinPipelineTopics, getDigitalTwinByProp } from "./digitalTwinDAL";
import { areCyclesInPipeline, areThereInjectTopicsInPublish } from "./pipeline_cycles_detection";
import IDigitalTwin from "./digitalTwin.interface";
import { getGroupByProp } from "../group/groupDAL";
import { getOrganizationByProp } from "../organization/organizationDAL";
import { pipelineModelsProblem } from "../provider/llmProvider";
import type { IMemberRole } from "../groupRole/groupRole";
import { changesOfRole, savingProblem } from "./pipelineForRole";
import { pipelineSubjectsProblem } from "./pipelineSubjects";
import {
	IPipelineTab,
	IPipelineTabChange,
	mainTab,
	mergePipelineTabs,
	nodesWithLinks,
	pipelineTabsProblem,
} from "./pipelineTabs";

// A pipeline that cannot be saved: the answer says why
export class PipelineProblem extends Error {
	constructor(
		message: string,
		public status = 400
	) {
		super(message);
	}
}

const TAB_COLUMNS = `tab_uid AS "tabUid", name, class, enabled, limited, nodes, revision, updated_by AS "updatedBy", updated`;

const readTabs = async (digitalTwinId: Id, client: Pick<PoolClient, "query"> = pool): Promise<IPipelineTab[]> => {
	const result = await client.query(
		`SELECT ${TAB_COLUMNS} FROM platform.pipeline_tab WHERE digital_twin_id = $1 ORDER BY position, name`,
		[digitalTwinId]
	);
	return result.rows as IPipelineTab[];
};

// The tabs of the pipeline of a digital twin, as they are now (from the write pool: the editor reads them after a conflict)
export const getPipelineTabs = async (digitalTwinId: Id): Promise<IPipelineTab[]> => readTabs(digitalTwinId);

// What a pipeline needs of its organization and group, and what no pipeline may do
const pipelineProblem = async (digitalTwin: IDigitalTwin, tabs: IPipelineTab[], groupId: Id): Promise<string | null> => {
	const nodes = tabs.flatMap((tab) => tab.nodes);
	const problem = pipelineTabsProblem(tabs);
	if (problem) return problem;
	const group = await getGroupByProp("id", groupId);
	const org = await getOrganizationByProp("id", group.orgId);
	const subjects = pipelineSubjectsProblem(tabs, group);
	if (subjects) return subjects;
	if (areThereInjectTopicsInPublish(nodes)) {
		return "The pipeline contains 'inject' or 'approval' topics in 'Publish' nodes, which is not allowed.";
	}
	if (await areCyclesInPipeline(digitalTwin, nodesWithLinks(tabs), group)) {
		return "The pipeline contains cycles, which is not allowed.";
	}
	if (nodes.some((node) => node.type === "AiAgent")) {
		if (!org?.llmEnabled) return "LLM is not enabled for this organization.";
		if (!group?.llmEnabled) return "LLM is not enabled for this group.";
	}
	return pipelineModelsProblem(group.orgId, nodes);
};

const writeTabs = async (client: PoolClient, digitalTwinId: Id, before: IPipelineTab[], tabs: IPipelineTab[], sent: Set<string>, user: string) => {
	const places = new Map(before.map((tab, i) => [tab.tabUid, i]));
	await client.query(`DELETE FROM platform.pipeline_tab WHERE digital_twin_id = $1 AND NOT (tab_uid = ANY($2::text[]))`, [
		digitalTwinId,
		tabs.map((tab) => tab.tabUid),
	]);
	for (const [position, tab] of tabs.entries()) {
		if (sent.has(tab.tabUid)) {
			await client.query(
				`INSERT INTO platform.pipeline_tab (digital_twin_id, tab_uid, name, class, position, enabled, nodes, updated_by, limited)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
				ON CONFLICT (digital_twin_id, tab_uid) DO UPDATE SET name = EXCLUDED.name, class = EXCLUDED.class,
					position = EXCLUDED.position, enabled = EXCLUDED.enabled, nodes = EXCLUDED.nodes,
					updated_by = EXCLUDED.updated_by, limited = EXCLUDED.limited, updated = now(), revision = platform.pipeline_tab.revision + 1`,
				[digitalTwinId, tab.tabUid, tab.name, tab.class, position, tab.enabled, JSON.stringify(tab.nodes), user, tab.limited === true]
			);
		} else if (places.get(tab.tabUid) !== position) {
			await client.query(`UPDATE platform.pipeline_tab SET position = $3 WHERE digital_twin_id = $1 AND tab_uid = $2`, [
				digitalTwinId,
				tab.tabUid,
				position,
			]);
		}
	}
};

const conflictText = (conflicts: IPipelineTab[]): string =>
	conflicts
		.map((tab) => `${tab.updatedBy || "Somebody"} saved the tab "${tab.name}" at ${new Date(tab.updated).toISOString().slice(0, 16).replace("T", " ")} UTC, after you read it.`)
		.join(" ") + " Discard your changes in it to get theirs, or duplicate it to keep both.";

// Saves tabs of the pipeline of a digital twin and starts those whose flows change: the others go on running. What is not
// sent stays as it was (with replace, or with a list of nodes, everything is replaced). isDefault: the pipeline that a new
// digital twin is made with, which pipelines reads with the twin.
export const savePipeline = async (
	digitalTwinId: Id,
	data: PipelineDto,
	groupId: Id,
	{ user = "", isDefault = false, role = null }: { user?: string; isDefault?: boolean; role?: IMemberRole | null } = {}
): Promise<IPipelineTab[]> => {
	if (!data.tabs && !data.nodes) throw new PipelineProblem("The tabs of the pipeline are needed");
	const digitalTwin = await getDigitalTwinByProp("id", digitalTwinId);
	const replace = data.replace === true || !data.tabs;
	const changes: IPipelineTabChange[] = data.tabs ?? (data.nodes?.length ? [mainTab(data.nodes)] : []);
	for (const node of changes.flatMap((tab) => tab.nodes ?? [])) {
		if (!node.nodeUid) node.nodeUid = newUid();
	}

	const client = await pool.connect();
	let changed: string[];
	let had: boolean;
	let tabs: IPipelineTab[];
	try {
		await client.query("BEGIN");
		// one at a time in each digital twin
		await client.query(`SELECT id FROM platform.digital_twin WHERE id = $1 FOR UPDATE`, [digitalTwinId]);
		const before = await readTabs(digitalTwinId, client);
		const refused = savingProblem(role, before, data);
		if (refused) throw new PipelineProblem(refused, 403);
		const merged = mergePipelineTabs(before, changes, { deleted: data.deletedTabs, order: changesOfRole(role, data).tabOrder, replace, limited: role?.permissions.byFolders });
		if (merged.conflicts.length > 0) throw new PipelineProblem(conflictText(merged.conflicts), 409);
		// without nodes there is no pipeline
		if (merged.tabs.every((tab) => tab.nodes.length === 0)) merged.tabs = [];
		const problem = await pipelineProblem(digitalTwin, merged.tabs, groupId);
		if (problem) throw new PipelineProblem(problem);
		await writeTabs(client, digitalTwinId, before, merged.tabs, new Set(changes.map((tab) => tab.tabUid)), user);
		await client.query(
			`UPDATE platform.digital_twin SET pipeline_file_name = $2, pipeline_file_last_modif_date = $3, updated = now() WHERE id = $1`,
			[digitalTwinId, data.pipelineFileName, data.pipelineFileLastModifDate]
		);
		tabs = await readTabs(digitalTwinId, client);
		await client.query("COMMIT");
		had = before.some((tab) => tab.nodes.length > 0);
		changed = merged.changed;
	} catch (err) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw err;
	} finally {
		client.release();
	}

	if (!isDefault) {
		await natsClient.jsPublish("digitalTwin", "update", digitalTwinId, { groupId, digitalTwinId });
		// Digital twins from older versions get their pipeline topics here; their admin events
		// go before the pipeline's on the same subject, so the pipeline finds them.
		await ensureDigitalTwinPipelineTopics(groupId, digitalTwinId, digitalTwin.digitalTwinUid);
		const has = tabs.some((tab) => tab.nodes.length > 0);
		if (has && !had) await natsClient.jsPublish("pipeline_action", "create", digitalTwinId, { digitalTwinId, groupId });
		else if (!has && had) await natsClient.jsPublish("pipeline_action", "delete", digitalTwinId, { groupId });
		else if (changed.length > 0 && has) {
			await natsClient.jsPublish("pipeline_action", "update", digitalTwinId, {
				groupId,
				reinitialize: data.reinitialize || false,
				// (every tab when all of it is replaced: pipelines makes it again whole)
				...(replace ? {} : { tabs: changed }),
			});
		}
	}
	return tabs;
};

// What savePipeline would say of some tabs, without saving them (null: they can be saved)
export const checkPipeline = async (digitalTwin: IDigitalTwin, data: PipelineDto, groupId: Id, role?: IMemberRole | null): Promise<string | null> => {
	if (!data.tabs) return "The tabs of the pipeline are needed";
	const before = await readTabs(digitalTwin.id);
	const refused = savingProblem(role, before, data);
	if (refused) return refused;
	const merged = mergePipelineTabs(before, data.tabs, { deleted: data.deletedTabs, order: data.tabOrder, replace: data.replace === true });
	if (merged.conflicts.length > 0) return conflictText(merged.conflicts);
	return pipelineProblem(digitalTwin, merged.tabs, groupId);
};

export const deleteDigitalTwinPipeline = async (digitalTwinId: Id, groupId: Id): Promise<void> => {
	await natsClient.jsPublish("pipeline_action", "delete", digitalTwinId, { groupId });
	await pool.query(`DELETE FROM platform.pipeline_tab WHERE digital_twin_id = $1`, [digitalTwinId]);
	await pool.query(
		`UPDATE platform.digital_twin SET pipeline_file_name = '-', pipeline_file_last_modif_date = '-', updated = now() WHERE id = $1`,
		[digitalTwinId]
	);
	await natsClient.jsPublish("digitalTwin", "update", digitalTwinId, { groupId, digitalTwinId });
};

// tabs: the uids of the tabs to start, stop or restart (none: the whole pipeline)
export const applyPipelineAction = async (
	digitalTwin: IDigitalTwin,
	action: string,
	reinitialize: boolean,
	groupId: Id,
	tabs: string[] = []
): Promise<void> => {
	if (!["start", "stop", "restart"].includes(action)) {
		throw new Error("Invalid action. Allowed actions are: start, stop, restart.");
	}

	const digitalTwinId = digitalTwin.id;

	const context = {
		groupId,
		reinitialize,
		...(tabs.length > 0 ? { tabs } : {}),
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
