// The asset graph of each group (docs/grafo_assets.md): its nodes (folders and assets since stage G1; devices, topics
// and sensors since G2, made here from the topics and sensors of each asset) and its edges ("contains": the tree; "measures": a sensor and the asset it measures, G2). The graph is
// the structure: the data of each thing stays in its own table (grafanadb.asset…), which the node points to. Every
// asset has its node (created with it, and here for the assets of before the graph); a node without a parent is a root
// asset or a folder of the group, which classifies root assets (§18). The rules are in graphRules.ts; the writes take a lock of the group's graph, check them and tell pipelines.
import crypto from "crypto";
import { nanoid } from "nanoid";
import { PoolClient } from "pg";
import pool from "../../config/dbconfig";
import natsClient from "../../config/natsConfig";
import { timescaledbReadQuery } from "../../config/timescaledb_config";
import { logger } from "../../config/winston";
import { createTopic, getTopicByProp, updateTopicById } from "../topic/topicDAL";
import { isMessageSchemaEditable, messageSchemaError } from "../topic/messageSchema";
import { createAssetTopic } from "../asset/assetDAL";
import { assetTopicDescription, assetTopicRefPrefix } from "../asset/assetTopicRefs";
import { passwordGenerator } from "../../utils/passwordGenerator";
import {
	EdgeRelation,
	folderNameProblem,
	measuresProblem,
	moveProblem,
	newFolderProblem,
	NodeKind,
	propsProblem,
	RuleGraph,
	RuleNode,
	subtreeOf,
} from "./graphRules";

export class AssetGraphRefused extends Error {
	constructor(
		public status: number,
		message: string,
		// the twins a move would remove, which the user must confirm (stage G4b)
		public twins?: string[]
	) {
		super(message);
	}
}

// The tables (every replica, before serving: they can run again). The foreign key of the devices comes with their
// table, in stage G2.
export const ensureAssetGraphTables = async (): Promise<void> => {
	// physical (a thing in a place) or conceptual (the frame of a content, without position): docs/grafo_assets.md §18
	await pool.query(`ALTER TABLE grafanadb.asset ADD COLUMN IF NOT EXISTS nature varchar(16) NOT NULL DEFAULT 'physical'`);
	await pool.query(`DO $$ BEGIN
		IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_asset_nature') THEN
			ALTER TABLE grafanadb.asset ADD CONSTRAINT chk_asset_nature CHECK (nature IN ('physical', 'conceptual'));
		END IF;
	END $$`);
	// the devices (docs/grafo_assets.md §11): in stage G2a made here for the device topics of each asset, without
	// credentials (they come in G2b)
	await pool.query(`CREATE TABLE IF NOT EXISTS grafanadb.device (
		id            bigserial    PRIMARY KEY,
		group_id      bigint       NOT NULL REFERENCES grafanadb.group(id) ON DELETE CASCADE,
		device_uid    varchar(40)  NOT NULL UNIQUE,
		name          varchar(190) NOT NULL,
		description   text         NOT NULL DEFAULT '',
		secret_hash   text,
		secret_salt   text,
		is_disabled   boolean      NOT NULL DEFAULT false,
		props         jsonb        NOT NULL DEFAULT '{}'::jsonb,
		created       timestamptz  NOT NULL DEFAULT now(),
		updated       timestamptz  NOT NULL DEFAULT now(),
		UNIQUE (group_id, name)
	)`);
	await pool.query(`CREATE TABLE IF NOT EXISTS grafanadb.asset_graph_node (
		id          bigserial    PRIMARY KEY,
		group_id    bigint       NOT NULL REFERENCES grafanadb.group(id) ON DELETE CASCADE,
		node_uid    varchar(40)  NOT NULL UNIQUE,
		kind        varchar(16)  NOT NULL CHECK (kind IN ('folder', 'asset', 'device', 'topic', 'sensor')),
		asset_id    bigint       REFERENCES grafanadb.asset(id)  ON DELETE CASCADE,
		device_id   bigint,
		topic_id    bigint       REFERENCES grafanadb.topic(id)  ON DELETE CASCADE,
		sensor_id   bigint       REFERENCES grafanadb.sensor(id) ON DELETE CASCADE,
		name        varchar(190),
		props       jsonb        NOT NULL DEFAULT '{}'::jsonb,
		created     timestamptz  NOT NULL DEFAULT now(),
		updated     timestamptz  NOT NULL DEFAULT now(),
		CONSTRAINT chk_graph_node_ref CHECK (
			(kind = 'folder' AND name IS NOT NULL AND num_nonnulls(asset_id, device_id, topic_id, sensor_id) = 0) OR
			(kind = 'asset'  AND asset_id  IS NOT NULL AND num_nonnulls(device_id, topic_id, sensor_id) = 0) OR
			(kind = 'device' AND device_id IS NOT NULL AND num_nonnulls(asset_id, topic_id, sensor_id) = 0) OR
			(kind = 'topic'  AND topic_id  IS NOT NULL AND num_nonnulls(asset_id, device_id, sensor_id) = 0) OR
			(kind = 'sensor' AND sensor_id IS NOT NULL AND num_nonnulls(asset_id, device_id, topic_id) = 0))
	)`);
	for (const column of ["asset_id", "device_id", "topic_id", "sensor_id"]) {
		await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_node_${column}
			ON grafanadb.asset_graph_node (${column}) WHERE ${column} IS NOT NULL`);
	}
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_graph_node_group ON grafanadb.asset_graph_node (group_id, kind)`);
	// the foreign key of the devices, now that their table is there
	await pool.query(`DO $$ BEGIN
		IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_graph_node_device') THEN
			ALTER TABLE grafanadb.asset_graph_node ADD CONSTRAINT fk_graph_node_device
				FOREIGN KEY (device_id) REFERENCES grafanadb.device(id) ON DELETE CASCADE;
		END IF;
	END $$`);
	await pool.query(`CREATE TABLE IF NOT EXISTS grafanadb.asset_graph_edge (
		id          bigserial    PRIMARY KEY,
		group_id    bigint       NOT NULL REFERENCES grafanadb.group(id) ON DELETE CASCADE,
		parent_id   bigint       NOT NULL REFERENCES grafanadb.asset_graph_node(id) ON DELETE CASCADE,
		child_id    bigint       NOT NULL REFERENCES grafanadb.asset_graph_node(id) ON DELETE CASCADE,
		relation    varchar(32)  NOT NULL DEFAULT 'contains',
		position    integer      NOT NULL DEFAULT 0,
		created     timestamptz  NOT NULL DEFAULT now(),
		CONSTRAINT chk_graph_edge_not_self CHECK (parent_id <> child_id),
		UNIQUE (parent_id, child_id, relation)
	)`);
	// today: one parent "contains" (the tree) and one asset measured by each sensor (measures: parent the sensor, child
	// the asset; the API gives it the other way round, asset → sensor)
	await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_edge_one_parent
		ON grafanadb.asset_graph_edge (child_id) WHERE relation = 'contains'`);
	await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_edge_one_measures
		ON grafanadb.asset_graph_edge (parent_id) WHERE relation = 'measures'`);
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_graph_edge_child ON grafanadb.asset_graph_edge (child_id, relation)`);
	// the asset above each subasset, through its folders (their names from the top: its path); a root asset has no row
	await pool.query(`CREATE OR REPLACE VIEW grafanadb.asset_graph_parent AS
		WITH RECURSIVE up (asset_id, cur, path, depth) AS (
			SELECT n.asset_id, e.parent_id, ARRAY[]::text[], 1
			FROM grafanadb.asset_graph_node n
			JOIN grafanadb.asset_graph_edge e ON e.child_id = n.id AND e.relation = 'contains'
			WHERE n.kind = 'asset'
			UNION ALL
			SELECT up.asset_id, e.parent_id, ARRAY[f.name::text] || up.path, up.depth + 1
			FROM up
			JOIN grafanadb.asset_graph_node f ON f.id = up.cur AND f.kind = 'folder'
			JOIN grafanadb.asset_graph_edge e ON e.child_id = f.id AND e.relation = 'contains'
			WHERE up.depth < 64
		)
		SELECT up.asset_id, p.asset_id AS parent_asset_id, up.path
		FROM up JOIN grafanadb.asset_graph_node p ON p.id = up.cur AND p.kind = 'asset'`);
};

const NEW_NODE_UID = `'nd_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 24)`;

// The node of every asset that has none (the assets of before the graph; one group, or all); how many were created
export const createMissingAssetNodes = async (groupId: number | null = null): Promise<number> => {
	const result = await pool.query(
		`INSERT INTO grafanadb.asset_graph_node (group_id, node_uid, kind, asset_id)
		SELECT a.group_id, ${NEW_NODE_UID}, 'asset', a.id FROM grafanadb.asset a
		WHERE ($1::bigint IS NULL OR a.group_id = $1)
		AND NOT EXISTS (SELECT 1 FROM grafanadb.asset_graph_node n WHERE n.asset_id = a.id)
		ON CONFLICT DO NOTHING`,
		[groupId]
	);
	return result.rowCount ?? 0;
};

// The node of a new asset (a root)
export const createAssetNode = async (groupId: number, assetId: number): Promise<void> => {
	await pool.query(
		`INSERT INTO grafanadb.asset_graph_node (group_id, node_uid, kind, asset_id)
		VALUES ($1, ${NEW_NODE_UID}, 'asset', $2) ON CONFLICT DO NOTHING`,
		[groupId, assetId]
	);
};

// The topics a device publishes or receives: under the device of their asset; the others (of the digital twin), under
// the asset itself (§3.4)
export const DEVICE_TOPIC_TYPES = ["dev2pdb", "dev2pdb_wt", "dev2pdb_ma", "dev2dtm", "dev2sim", "dtm2dev"];

// the topics of each asset: those it was created with (asset_topic) first, then those of its digital twins; the topics
// of no asset nor twin (made in the old Topics page) go under the control room of their group (G4c, §22.5)
const ASSET_TOPICS_SQL = `SELECT at.topic_id, at.asset_id, 0 AS pri FROM grafanadb.asset_topic at
	UNION ALL
	SELECT dtt.topic_id, dt.asset_id, 1 AS pri FROM grafanadb.digital_twin_topic dtt
	JOIN grafanadb.digital_twin dt ON dt.id = dtt.digital_twin_id
	UNION ALL
	SELECT tp.id, cr.id, 2 AS pri FROM grafanadb.topic tp
	JOIN grafanadb.asset cr ON cr.group_id = tp.group_id AND cr.context = 'group'
	WHERE NOT EXISTS (SELECT 1 FROM grafanadb.asset_topic at WHERE at.topic_id = tp.id)
	AND NOT EXISTS (SELECT 1 FROM grafanadb.digital_twin_topic dtt WHERE dtt.topic_id = tp.id)`;

// the groups whose graph lacks something: a topic or sensor without node, a node of a device, topic or sensor without
// parent (its asset or device went), a device without node
const GROUPS_TO_SYNC_SQL = `
	SELECT a.group_id AS "groupId" FROM (${ASSET_TOPICS_SQL}) t
	JOIN grafanadb.asset a ON a.id = t.asset_id
	WHERE ($1::bigint IS NULL OR a.group_id = $1)
	AND NOT EXISTS (SELECT 1 FROM grafanadb.asset_graph_node n WHERE n.topic_id = t.topic_id)
	UNION
	SELECT a.group_id FROM grafanadb.sensor s JOIN grafanadb.asset a ON a.id = s.asset_id
	WHERE ($1::bigint IS NULL OR a.group_id = $1)
	AND NOT EXISTS (SELECT 1 FROM grafanadb.asset_graph_node n WHERE n.sensor_id = s.id)
	AND EXISTS (SELECT 1 FROM grafanadb.asset_graph_node n WHERE n.topic_id = s.topic_id)
	UNION
	SELECT n.group_id FROM grafanadb.asset_graph_node n
	WHERE ($1::bigint IS NULL OR n.group_id = $1) AND n.kind IN ('device', 'topic', 'sensor')
	AND NOT EXISTS (SELECT 1 FROM grafanadb.asset_graph_edge e WHERE e.child_id = n.id AND e.relation = 'contains')
	UNION
	SELECT d.group_id FROM grafanadb.device d
	WHERE ($1::bigint IS NULL OR d.group_id = $1)
	AND NOT EXISTS (SELECT 1 FROM grafanadb.asset_graph_node n WHERE n.device_id = d.id)`;

// a contains edge at the end of the parent's children
const appendChild = async (client: PoolClient, groupId: number, parentId: number, childId: number): Promise<void> => {
	await client.query(
		`INSERT INTO grafanadb.asset_graph_edge (group_id, parent_id, child_id, relation, position)
		VALUES ($1, $2, $3, 'contains',
			(SELECT COALESCE(max(position) + 1, 0) FROM grafanadb.asset_graph_edge WHERE parent_id = $2 AND relation = 'contains'))`,
		[groupId, parentId, childId]
	);
};

// the device node of an asset node: its first one, or a new device without credentials ("<asset> · device")
const deviceNodeOf = async (client: PoolClient, groupId: number, assetNodeId: number, assetName: string): Promise<number> => {
	const existing = await client.query<{ id: string }>(
		`SELECT n.id FROM grafanadb.asset_graph_edge e JOIN grafanadb.asset_graph_node n ON n.id = e.child_id
		WHERE e.parent_id = $1 AND e.relation = 'contains' AND n.kind = 'device' ORDER BY e.position, n.id LIMIT 1`,
		[assetNodeId]
	);
	if (existing.rows[0]) return Number(existing.rows[0].id);
	const base = `${assetName} · device`.slice(0, 180);
	let deviceId: number | null = null;
	for (let n = 1; deviceId === null && n < 100; n++) {
		const name = n === 1 ? base : `${base} (${n})`;
		const created = await client.query<{ id: string }>(
			`INSERT INTO grafanadb.device (group_id, device_uid, name)
			VALUES ($1, substr(replace(gen_random_uuid()::text, '-', ''), 1, 20), $2)
			ON CONFLICT (group_id, name) DO NOTHING RETURNING id`,
			[groupId, name]
		);
		if (created.rows[0]) deviceId = Number(created.rows[0].id);
	}
	if (deviceId === null) throw new Error(`No name left for the device of ${assetName}`);
	const node = await client.query<{ id: string }>(
		`INSERT INTO grafanadb.asset_graph_node (group_id, node_uid, kind, device_id)
		VALUES ($1, ${NEW_NODE_UID}, 'device', $2) RETURNING id`,
		[groupId, deviceId]
	);
	const nodeId = Number(node.rows[0].id);
	await appendChild(client, groupId, assetNodeId, nodeId);
	return nodeId;
};

// Puts in the graph of a group what it lacks, under its lock (docs/grafo_assets.md §14, G2): the device of each asset
// with device topics, the topics under their device or asset, the sensors under their topic with their measures edge;
// what lost its parent (its asset or device was deleted) goes first, and is made again if it is still there
const syncGroupNodes = async (client: PoolClient, groupId: number): Promise<void> => {
	for (let pass = 0; pass < 8; pass++) {
		const gone = await client.query(
			`DELETE FROM grafanadb.asset_graph_node n WHERE n.group_id = $1 AND n.kind IN ('device', 'topic', 'sensor')
			AND NOT EXISTS (SELECT 1 FROM grafanadb.asset_graph_edge e WHERE e.child_id = n.id AND e.relation = 'contains')`,
			[groupId]
		);
		if (!gone.rowCount) break;
	}
	await client.query(
		`DELETE FROM grafanadb.device d WHERE d.group_id = $1
		AND NOT EXISTS (SELECT 1 FROM grafanadb.asset_graph_node n WHERE n.device_id = d.id)`,
		[groupId]
	);
	const topics = await client.query<{ topicId: string; topicType: string; assetNodeId: string; assetName: string }>(
		`SELECT DISTINCT ON (t.topic_id) t.topic_id AS "topicId", tp.topic_type AS "topicType", an.id AS "assetNodeId",
			COALESCE(NULLIF(a.description, ''), a.asset_uid) AS "assetName"
		FROM (${ASSET_TOPICS_SQL}) t
		JOIN grafanadb.topic tp ON tp.id = t.topic_id
		JOIN grafanadb.asset a ON a.id = t.asset_id AND a.group_id = $1
		JOIN grafanadb.asset_graph_node an ON an.asset_id = a.id
		WHERE NOT EXISTS (SELECT 1 FROM grafanadb.asset_graph_node n WHERE n.topic_id = t.topic_id)
		ORDER BY t.topic_id, t.pri, t.asset_id`,
		[groupId]
	);
	for (const t of topics.rows) {
		const assetNodeId = Number(t.assetNodeId);
		const parent = DEVICE_TOPIC_TYPES.includes(t.topicType)
			? await deviceNodeOf(client, groupId, assetNodeId, t.assetName)
			: assetNodeId;
		const node = await client.query<{ id: string }>(
			`INSERT INTO grafanadb.asset_graph_node (group_id, node_uid, kind, topic_id)
			VALUES ($1, ${NEW_NODE_UID}, 'topic', $2) RETURNING id`,
			[groupId, Number(t.topicId)]
		);
		await appendChild(client, groupId, parent, Number(node.rows[0].id));
	}
	const sensors = await client.query<{ sensorId: string; topicNodeId: string; assetNodeId: string | null }>(
		`SELECT s.id AS "sensorId", tn.id AS "topicNodeId", an.id AS "assetNodeId"
		FROM grafanadb.sensor s
		JOIN grafanadb.asset a ON a.id = s.asset_id AND a.group_id = $1
		JOIN grafanadb.asset_graph_node tn ON tn.topic_id = s.topic_id
		LEFT JOIN grafanadb.asset_graph_node an ON an.asset_id = s.asset_id
		WHERE NOT EXISTS (SELECT 1 FROM grafanadb.asset_graph_node n WHERE n.sensor_id = s.id)
		ORDER BY s.sensor_ref, s.id`,
		[groupId]
	);
	for (const s of sensors.rows) {
		const node = await client.query<{ id: string }>(
			`INSERT INTO grafanadb.asset_graph_node (group_id, node_uid, kind, sensor_id)
			VALUES ($1, ${NEW_NODE_UID}, 'sensor', $2) RETURNING id`,
			[groupId, Number(s.sensorId)]
		);
		const nodeId = Number(node.rows[0].id);
		await appendChild(client, groupId, Number(s.topicNodeId), nodeId);
		if (s.assetNodeId !== null) {
			await client.query(
				`INSERT INTO grafanadb.asset_graph_edge (group_id, parent_id, child_id, relation)
				VALUES ($1, $2, $3, 'measures') ON CONFLICT DO NOTHING`,
				[groupId, nodeId, Number(s.assetNodeId)]
			);
		}
	}
};

// The nodes of the graph that are missing (one group, or all): those of the assets, then the devices, topics and
// sensors. Cheap when nothing is missing. How many groups were completed.
export const createMissingGraphNodes = async (groupId: number | null = null): Promise<number> => {
	await createMissingAssetNodes(groupId);
	const groups = await pool.query<{ groupId: string }>(GROUPS_TO_SYNC_SQL, [groupId]);
	let done = 0;
	for (const row of groups.rows) {
		const id = Number(row.groupId);
		const client = await pool.connect();
		try {
			await client.query("BEGIN");
			await client.query(`SELECT pg_advisory_xact_lock(hashtext('asset_graph'), $1::int)`, [id]);
			await syncGroupNodes(client, id);
			await client.query("COMMIT");
			done++;
		} catch (error) {
			await client.query("ROLLBACK").catch((): void => undefined);
			logger.log("error", `The asset graph of group ${id} could not be completed: %O`, error);
		} finally {
			client.release();
		}
	}
	return done;
};

// Completes the graph of a group after a change of its assets, topics or sensors and tells who follows it
export const syncAssetGraph = async (groupId: number): Promise<void> => {
	if ((await createMissingGraphNodes(groupId)) > 0) await announceAssetGraph(groupId);
};

// The folders of an asset (under it, through folders), before it is deleted: those left empty go with it
export const foldersOfAsset = async (assetId: number): Promise<number[]> => {
	const result = await pool.query<{ id: string }>(
		`WITH RECURSIVE down (id) AS (
			SELECT e.child_id FROM grafanadb.asset_graph_node a
			JOIN grafanadb.asset_graph_edge e ON e.parent_id = a.id AND e.relation = 'contains'
			JOIN grafanadb.asset_graph_node f ON f.id = e.child_id AND f.kind = 'folder'
			WHERE a.asset_id = $1
			UNION
			SELECT e.child_id FROM down
			JOIN grafanadb.asset_graph_edge e ON e.parent_id = down.id AND e.relation = 'contains'
			JOIN grafanadb.asset_graph_node f ON f.id = e.child_id AND f.kind = 'folder'
		)
		SELECT id FROM down`,
		[assetId]
	);
	return result.rows.map((row) => Number(row.id));
};

// Deletes the empty ones among some folders (the inner first, so that a folder holding only empty folders goes too);
// those that still hold assets stay, as folders of the group (docs/grafo_assets.md, 4.3 and §18). How many went.
export const removeEmptyFolders = async (folderIds: number[]): Promise<number> => {
	let removed = 0;
	for (let pass = 0; pass < 64 && folderIds.length > 0; pass++) {
		const result = await pool.query(
			`DELETE FROM grafanadb.asset_graph_node n WHERE n.id = ANY($1::bigint[]) AND n.kind = 'folder'
			AND NOT EXISTS (SELECT 1 FROM grafanadb.asset_graph_edge e WHERE e.parent_id = n.id AND e.relation = 'contains')`,
			[folderIds]
		);
		if (!result.rowCount) break;
		removed += result.rowCount;
	}
	return removed;
};

// Tells pipelines (the Listen nodes of subassets) and whoever follows the admin messages that a graph changed
// (the admin message), and the members of the group and the Listen nodes of subassets on its subject
// (assetgraph.Group_<uid>, auth_callout's AssetGraphSubject)
export const announceAssetGraph = async (groupId: number): Promise<void> => {
	try {
		await natsClient.jsPublish("assetGraph", "update", groupId, { groupId });
	} catch (error) {
		logger.log("error", `Pipelines was not told of the change of the asset graph of group ${groupId}: %O`, error);
	}
	try {
		const group = await pool.query<{ groupUid: string }>(
			`SELECT group_uid AS "groupUid" FROM grafanadb.group WHERE id = $1`,
			[groupId]
		);
		const groupUid = group.rows[0]?.groupUid;
		if (groupUid) {
			natsClient.publish(assetGraphSubject(groupUid), JSON.stringify({ groupId, at: new Date().toISOString() }));
		}
	} catch (error) {
		logger.log("warn", `The change of the asset graph of group ${groupId} was not announced: %O`, error);
	}
};

export const assetGraphSubject = (groupUid: string): string => `assetgraph.Group_${groupUid}`;

// ---------------------------------------------------------------------------------------------------------------
// Reading

export interface IGraphNode {
	nodeUid: string;
	kind: NodeKind;
	name: string;
	props: Record<string, unknown>;
	parentUid: string | null;
	position: number;
	// an asset
	assetId?: number;
	assetUid?: string;
	assetType?: string;
	iconSvgString?: string;
	context?: string;
	nature?: string;
	geolocationMode?: string;
	longitude?: number;
	latitude?: number;
	digitalTwinIds?: number[];
	isSubasset?: boolean;
	// a device: it connects as dev_<deviceUid> once it has a password (auth_callout, device.go)
	deviceUid?: string;
	deviceDescription?: string;
	deviceDisabled?: boolean;
	deviceHasCredentials?: boolean;
	// a topic
	topicUid?: string;
	topicType?: string;
	topicRef?: string;
	// a sensor
	sensorUid?: string;
	sensorRef?: string;
	sensorType?: string;
}

export interface IGraphEdge {
	parentUid: string;
	childUid: string;
	relation: EdgeRelation;
	position: number;
}

export interface IAssetGraph {
	groupId: number;
	nodes: IGraphNode[];
	edges: IGraphEdge[];
}

interface NodeRow {
	id: string;
	nodeUid: string;
	kind: NodeKind;
	name: string | null;
	props: Record<string, unknown> | null;
	assetId: string | null;
	assetUid: string | null;
	description: string | null;
	assetType: string | null;
	iconSvgString: string | null;
	context: string | null;
	nature: string | null;
	geolocationMode: string | null;
	longitude: number | null;
	latitude: number | null;
	digitalTwinIds: string[] | null;
	deviceUid: string | null;
	deviceName: string | null;
	deviceDescription: string | null;
	deviceDisabled: boolean | null;
	deviceHasCredentials: boolean | null;
	topicUid: string | null;
	topicType: string | null;
	topicRef: string | null;
	topicDescription: string | null;
	sensorUid: string | null;
	sensorRef: string | null;
	sensorType: string | null;
	sensorDescription: string | null;
}

interface EdgeRow {
	parentId: string;
	childId: string;
	relation: EdgeRelation;
	position: number;
}

interface LoadedGraph {
	rows: NodeRow[];
	edges: EdgeRow[];
	rules: RuleGraph;
	byUid: Map<string, NodeRow>;
}

const loadGraph = async (groupId: number, client: PoolClient | null = null): Promise<LoadedGraph> => {
	const db = client ?? pool;
	const nodes = await db.query<NodeRow>(
		`SELECT n.id, n.node_uid AS "nodeUid", n.kind, n.name, n.props,
			n.asset_id AS "assetId", a.asset_uid AS "assetUid", a.description, a.type_name AS "assetType",
			a.icon_svg_string AS "iconSvgString", a.context, a.nature, a.geolocation_mode AS "geolocationMode",
			a.geolocation[0] AS longitude, a.geolocation[1] AS latitude,
			(SELECT array_agg(d.id ORDER BY d.id) FROM grafanadb.digital_twin d WHERE d.asset_id = n.asset_id) AS "digitalTwinIds",
			dv.device_uid AS "deviceUid", dv.name AS "deviceName", dv.description AS "deviceDescription",
			dv.is_disabled AS "deviceDisabled", (dv.secret_hash IS NOT NULL) AS "deviceHasCredentials",
			tp.topic_uid AS "topicUid", tp.topic_type AS "topicType", tp.description AS "topicDescription",
			COALESCE((SELECT at.topic_ref FROM grafanadb.asset_topic at WHERE at.topic_id = n.topic_id ORDER BY at.asset_id LIMIT 1),
				(SELECT dtt.topic_ref FROM grafanadb.digital_twin_topic dtt WHERE dtt.topic_id = n.topic_id LIMIT 1)) AS "topicRef",
			s.sensor_uid AS "sensorUid", s.sensor_ref AS "sensorRef", s.type_name AS "sensorType", s.description AS "sensorDescription"
		FROM grafanadb.asset_graph_node n
		LEFT JOIN grafanadb.asset a ON a.id = n.asset_id
		LEFT JOIN grafanadb.device dv ON dv.id = n.device_id
		LEFT JOIN grafanadb.topic tp ON tp.id = n.topic_id
		LEFT JOIN grafanadb.sensor s ON s.id = n.sensor_id
		WHERE n.group_id = $1
		ORDER BY n.id`,
		[groupId]
	);
	const edges = await db.query<EdgeRow>(
		`SELECT parent_id AS "parentId", child_id AS "childId", relation, position
		FROM grafanadb.asset_graph_edge WHERE group_id = $1 ORDER BY position, id`,
		[groupId]
	);
	const rules: RuleGraph = { nodes: new Map(), parentOf: new Map() };
	const byUid = new Map<string, NodeRow>();
	for (const row of nodes.rows) {
		const node: RuleNode = {
			id: Number(row.id),
			kind: row.kind,
			label: labelOf(row),
			hasTwin: (row.digitalTwinIds?.length ?? 0) > 0,
			virtual: row.kind === "asset" && row.context !== null && row.context !== "asset",
			nature: row.nature === "conceptual" ? "conceptual" : "physical",
			deviceTopic: row.kind === "topic" && DEVICE_TOPIC_TYPES.includes(row.topicType ?? ""),
		};
		rules.nodes.set(node.id, node);
		byUid.set(row.nodeUid, row);
	}
	for (const edge of edges.rows) {
		if (edge.relation === "contains") rules.parentOf.set(Number(edge.childId), Number(edge.parentId));
	}
	return { rows: nodes.rows, edges: edges.rows, rules, byUid };
};

const labelOf = (row: NodeRow): string => {
	switch (row.kind) {
		case "folder":
			return row.name ?? "";
		case "asset":
			return row.description || row.assetUid || "";
		case "device":
			return row.deviceName || row.deviceUid || "device";
		case "topic":
			// its reference in the asset (dev2pdb_1) and what it is
			return [row.topicRef || row.topicType, row.topicDescription].filter(Boolean).join(" · ") || "topic";
		case "sensor":
			return row.sensorDescription || row.sensorRef || "sensor";
		default:
			return row.kind;
	}
};

// The graph of a group: all of it, or the tree of a root asset (its node and what is under it)
export const getAssetGraph = async (groupId: number, rootAssetId: number | null = null): Promise<IAssetGraph> => {
	await createMissingGraphNodes(groupId);
	const graph = await loadGraph(groupId);
	const uidOf = new Map(graph.rows.map((row) => [Number(row.id), row.nodeUid]));
	const positionOf = new Map<number, number>();
	for (const edge of graph.edges) if (edge.relation === "contains") positionOf.set(Number(edge.childId), edge.position);
	let keep: Set<number> | null = null;
	if (rootAssetId !== null) {
		const root = graph.rows.find((row) => row.kind === "asset" && Number(row.assetId) === rootAssetId);
		keep = new Set<number>();
		if (root) {
			const stack = [Number(root.id)];
			while (stack.length > 0) {
				const id = stack.pop() ;
				keep.add(id);
				for (const [child, parent] of graph.rules.parentOf) if (parent === id) stack.push(child);
			}
		}
	}
	const nodes: IGraphNode[] = [];
	for (const row of graph.rows) {
		const id = Number(row.id);
		if (keep && !keep.has(id)) continue;
		const parent = graph.rules.parentOf.get(id);
		const node: IGraphNode = {
			nodeUid: row.nodeUid,
			kind: row.kind,
			name: labelOf(row),
			props: row.props ?? {},
			parentUid: parent === undefined ? null : (uidOf.get(parent) ?? null),
			position: positionOf.get(id) ?? 0,
		};
		if (row.kind === "asset") {
			let above = graph.rules.parentOf.get(id);
			let isSub = false;
			for (let guard = 0; above !== undefined && guard < 64; guard++) {
				if (graph.rules.nodes.get(above)?.kind === "asset") {
					isSub = true;
					break;
				}
				above = graph.rules.parentOf.get(above);
			}
			Object.assign(node, {
				assetId: Number(row.assetId),
				assetUid: row.assetUid ?? "",
				assetType: row.assetType ?? "",
				iconSvgString: row.iconSvgString ?? "",
				context: row.context ?? "asset",
				nature: row.nature ?? "physical",
				geolocationMode: row.geolocationMode ?? "static",
				longitude: row.longitude ?? 0,
				latitude: row.latitude ?? 0,
				digitalTwinIds: (row.digitalTwinIds ?? []).map(Number),
				isSubasset: isSub,
			});
		}
		if (row.kind === "device") {
			Object.assign(node, {
				deviceUid: row.deviceUid ?? "",
				deviceDescription: row.deviceDescription ?? "",
				deviceDisabled: row.deviceDisabled === true,
				deviceHasCredentials: row.deviceHasCredentials === true,
			});
		}
		if (row.kind === "topic") {
			Object.assign(node, { topicUid: row.topicUid ?? "", topicType: row.topicType ?? "", topicRef: row.topicRef ?? "" });
		}
		if (row.kind === "sensor") {
			Object.assign(node, { sensorUid: row.sensorUid ?? "", sensorRef: row.sensorRef ?? "", sensorType: row.sensorType ?? "" });
		}
		nodes.push(node);
	}
	const edges: IGraphEdge[] = [];
	for (const edge of graph.edges) {
		// measures is stored sensor → asset (one asset per sensor) and given asset → sensor
		const measures = edge.relation === "measures";
		const p = Number(measures ? edge.childId : edge.parentId);
		const c = Number(measures ? edge.parentId : edge.childId);
		if (keep && (!keep.has(p) || !keep.has(c))) continue;
		edges.push({
			parentUid: uidOf.get(p) ?? "",
			childUid: uidOf.get(c) ?? "",
			relation: edge.relation,
			position: edge.position,
		});
	}
	return { groupId, nodes, edges };
};

// The asset above an asset (null: a root asset) and its path of folders
export const parentOfAsset = async (assetId: number): Promise<{ parentAssetId: number; path: string[] } | null> => {
	const result = await pool.query<{ parentAssetId: string; path: string[] }>(
		`SELECT parent_asset_id AS "parentAssetId", path FROM grafanadb.asset_graph_parent WHERE asset_id = $1`,
		[assetId]
	);
	const row = result.rows[0];
	return row ? { parentAssetId: Number(row.parentAssetId), path: row.path ?? [] } : null;
};

// The subassets among some assets (they are left out of the Geolocation page)
export const subassetIdsAmong = async (assetIds: number[]): Promise<Set<number>> => {
	if (assetIds.length === 0) return new Set();
	const result = await pool.query<{ assetId: string }>(
		`SELECT asset_id AS "assetId" FROM grafanadb.asset_graph_parent WHERE asset_id = ANY($1::bigint[])`,
		[assetIds]
	);
	return new Set(result.rows.map((row) => Number(row.assetId)));
};

export interface ISubasset {
	assetId: number;
	assetUid: string;
	description: string;
	assetType: string;
	iconSvgString: string;
	geolocationMode: string;
	// its fixed position (its base)
	longitude: number;
	latitude: number;
	path: string[];
}

// The subassets of an asset, with their path of folders (in the order of the tree)
export const getSubassets = async (assetId: number): Promise<ISubasset[]> => {
	const result = await pool.query<ISubasset & { assetId: string }>(
		`SELECT a.id AS "assetId", a.asset_uid AS "assetUid", a.description, a.type_name AS "assetType",
			a.icon_svg_string AS "iconSvgString", a.geolocation_mode AS "geolocationMode",
			COALESCE(a.geolocation[0], 0) AS longitude, COALESCE(a.geolocation[1], 0) AS latitude, p.path
		FROM grafanadb.asset_graph_parent p
		JOIN grafanadb.asset a ON a.id = p.asset_id
		WHERE p.parent_asset_id = $1
		ORDER BY p.path, a.description`,
		[assetId]
	);
	return result.rows.map((row) => ({ ...row, assetId: Number(row.assetId), path: row.path ?? [] }));
};

// ---------------------------------------------------------------------------------------------------------------
// Writing: in a transaction with the lock of the group's graph

const withGraphLock = async <T>(groupId: number, fn: (client: PoolClient, graph: LoadedGraph) => Promise<T>): Promise<T> => {
	await createMissingGraphNodes(groupId);
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query(`SELECT pg_advisory_xact_lock(hashtext('asset_graph'), $1::int)`, [groupId]);
		const graph = await loadGraph(groupId, client);
		const out = await fn(client, graph);
		await client.query("COMMIT");
		await announceAssetGraph(groupId);
		return out;
	} catch (error) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw error;
	} finally {
		client.release();
	}
};

const nodeOf = (graph: LoadedGraph, nodeUid: unknown, what = "The node"): NodeRow => {
	const row = typeof nodeUid === "string" ? graph.byUid.get(nodeUid) : undefined;
	if (!row) throw new AssetGraphRefused(404, `${what} is not in this group`);
	return row;
};

// puts a node under a parent at a position among its brothers (the others move to make room)
const placeUnder = async (
	client: PoolClient,
	groupId: number,
	childId: number,
	parentId: number | null,
	position: number | null
): Promise<void> => {
	await client.query(`DELETE FROM grafanadb.asset_graph_edge WHERE child_id = $1 AND relation = 'contains'`, [childId]);
	if (parentId === null) return;
	const brothers = await client.query<{ childId: string }>(
		`SELECT child_id AS "childId" FROM grafanadb.asset_graph_edge
		WHERE parent_id = $1 AND relation = 'contains' ORDER BY position, id`,
		[parentId]
	);
	const order = brothers.rows.map((row) => Number(row.childId));
	const at = position === null || position < 0 || position > order.length ? order.length : position;
	order.splice(at, 0, childId);
	await client.query(
		`INSERT INTO grafanadb.asset_graph_edge (group_id, parent_id, child_id, relation, position)
		VALUES ($1, $2, $3, 'contains', $4)`,
		[groupId, parentId, childId, at]
	);
	for (let i = 0; i < order.length; i++) {
		await client.query(
			`UPDATE grafanadb.asset_graph_edge SET position = $3 WHERE parent_id = $1 AND child_id = $2 AND relation = 'contains'`,
			[parentId, order[i], i]
		);
	}
};

export const createFolder = async (
	groupId: number,
	parentNodeUid: unknown,
	name: unknown,
	props: unknown,
	position: number | null
): Promise<string> => {
	const propsWrong = propsProblem(props);
	if (propsWrong) throw new AssetGraphRefused(400, propsWrong);
	return withGraphLock(groupId, async (client, graph) => {
		// no parent: a folder of the group, at the top
		const parent = parentNodeUid === null || parentNodeUid === undefined ? null : nodeOf(graph, parentNodeUid, "The parent");
		const problem = newFolderProblem(graph.rules, parent === null ? null : Number(parent.id), name as string);
		if (problem) throw new AssetGraphRefused(problem.startsWith("The name") ? 400 : 409, problem);
		const created = await client.query<{ id: string; nodeUid: string }>(
			`INSERT INTO grafanadb.asset_graph_node (group_id, node_uid, kind, name, props)
			VALUES ($1, ${NEW_NODE_UID}, 'folder', $2, $3::jsonb) RETURNING id, node_uid AS "nodeUid"`,
			[groupId, (name as string).trim(), JSON.stringify(props ?? {})]
		);
		await placeUnder(client, groupId, Number(created.rows[0].id), parent === null ? null : Number(parent.id), position);
		return created.rows[0].nodeUid;
	});
};

// Renames a folder or changes the props of a node (byAdmin: only an Admin renames)
export const updateNode = async (groupId: number, nodeUid: string, name: unknown, props: unknown): Promise<void> => {
	const propsWrong = propsProblem(props);
	if (propsWrong) throw new AssetGraphRefused(400, propsWrong);
	await withGraphLock(groupId, async (client, graph) => {
		const node = nodeOf(graph, nodeUid);
		if (name !== undefined) {
			if (node.kind !== "folder") throw new AssetGraphRefused(400, "Only a folder is renamed here: the others, in their own page");
			const wrong = folderNameProblem(name);
			if (wrong) throw new AssetGraphRefused(400, wrong);
			await client.query(`UPDATE grafanadb.asset_graph_node SET name = $2, updated = now() WHERE id = $1`, [
				node.id,
				(name as string).trim(),
			]);
		}
		if (props !== undefined) {
			await client.query(`UPDATE grafanadb.asset_graph_node SET props = $2::jsonb, updated = now() WHERE id = $1`, [
				node.id,
				JSON.stringify(props),
			]);
		}
	});
};

// What a move does to the digital twins (stage G4b): the root assets it makes subassets lose theirs, the subassets it
// makes root assets get one
export interface MoveTwins {
	// the assets whose twin goes (they become subassets)
	losing: { assetId: number; label: string }[];
	// the assets that become root assets without a twin
	gaining: number[];
}

const twinsOfMove = (graph: LoadedGraph, nodeId: number, parentId: number | null): MoveTwins => {
	const after = new Map(graph.rules.parentOf);
	if (parentId === null) after.delete(nodeId);
	else after.set(nodeId, parentId);
	const out: MoveTwins = { losing: [], gaining: [] };
	const assetsAbove = (parentOf: Map<number, number>, id: number) => {
		let n = 0;
		const seen = new Set<number>([id]);
		let p = parentOf.get(id);
		while (p !== undefined && !seen.has(p)) {
			seen.add(p);
			if (graph.rules.nodes.get(p)?.kind === "asset") n++;
			p = parentOf.get(p);
		}
		return n;
	};
	for (const id of subtreeOf(graph.rules, nodeId)) {
		const n = graph.rules.nodes.get(id);
		if (n?.kind !== "asset" || n.virtual) continue;
		const row = graph.rows.find((r) => Number(r.id) === id);
		const before = assetsAbove(graph.rules.parentOf, id);
		const now = assetsAbove(after, id);
		if (now > 0 && n.hasTwin) out.losing.push({ assetId: Number(row?.assetId), label: n.label });
		if (now === 0 && before > 0 && !n.hasTwin) out.gaining.push(Number(row?.assetId));
	}
	return out;
};

// Moves a node under another one (null: to the top, a root asset or a folder of the group) at a position among its
// brothers. A root asset made a subasset loses its digital twin: by itself when it was never touched, else only with
// dropTwins (409 with the twins, to confirm). Returns what the caller does to the twins after the move.
export const moveNode = async (
	groupId: number,
	nodeUid: unknown,
	parentNodeUid: unknown,
	position: number | null,
	dropTwins = false,
	untouched: (assetId: number) => Promise<boolean> = () => Promise.resolve(false)
): Promise<MoveTwins> => {
	return withGraphLock(groupId, async (client, graph) => {
		const node = nodeOf(graph, nodeUid);
		const parent = parentNodeUid === null ? null : nodeOf(graph, parentNodeUid, "The new parent");
		const parentId = parent === null ? null : Number(parent.id);
		const twins = twinsOfMove(graph, Number(node.id), parentId);
		if (twins.losing.length && !dropTwins) {
			const kept: string[] = [];
			for (const a of twins.losing) if (!(await untouched(a.assetId))) kept.push(a.label);
			if (kept.length) {
				throw new AssetGraphRefused(
					409,
					kept.length === 1
						? `${kept[0]} has a digital twin with work in it: a subasset has none. Confirm to delete it`
						: `${kept.join(", ")} have digital twins with work in them: a subasset has none. Confirm to delete them`,
					kept
				);
			}
		}
		// the rules see them without twin: they go after the move
		for (const a of twins.losing) {
			const row = graph.rows.find((r) => Number(r.assetId) === a.assetId);
			const ruleNode = row ? graph.rules.nodes.get(Number(row.id)) : undefined;
			if (ruleNode) ruleNode.hasTwin = false;
		}
		const problem = moveProblem(graph.rules, Number(node.id), parentId);
		if (problem) throw new AssetGraphRefused(409, problem);
		await placeUnder(client, groupId, Number(node.id), parentId, position);
		return twins;
	});
};

// Where a new asset goes (stage G4b): at the top (null), in a folder or under an asset of the group. Returns its parent
// node and the asset it would be a subasset of (null: a root asset), or why it cannot go there.
export const newAssetPlace = async (
	groupId: number,
	parentNodeUid: unknown,
	nature: "physical" | "conceptual"
): Promise<{ parentUid: string | null; rootAssetId: number | null; rootNature: "physical" | "conceptual" | null }> => {
	if (parentNodeUid === null || parentNodeUid === undefined) return { parentUid: null, rootAssetId: null, rootNature: null };
	const graph = await loadGraph(groupId);
	const parent = nodeOf(graph, parentNodeUid, "The place of the asset");
	const parentId = Number(parent.id);
	// the asset above the place (the place itself when it is an asset)
	let root: NodeRow | undefined;
	for (let id: number | undefined = parentId; id !== undefined; id = graph.rules.parentOf.get(id)) {
		const row = graph.rows.find((r) => Number(r.id) === id);
		if (row?.kind === "asset") root = row;
		if (root) break;
	}
	const rootNature = root ? (root.nature === "conceptual" ? "conceptual" : "physical") : null;
	// a new node, as the rules see it
	const NEW = -1;
	graph.rules.nodes.set(NEW, { id: NEW, kind: "asset", label: "The new asset", hasTwin: false, nature: rootNature ?? nature });
	const problem = moveProblem(graph.rules, NEW, parentId);
	if (problem) throw new AssetGraphRefused(409, problem);
	return { parentUid: parent.nodeUid, rootAssetId: root ? Number(root.assetId) : null, rootNature };
};

// The node of an asset
export const nodeUidOfAsset = async (assetId: number): Promise<string | null> => {
	const r = await pool.query<{ nodeUid: string }>(`SELECT node_uid AS "nodeUid" FROM grafanadb.asset_graph_node WHERE asset_id = $1`, [assetId]);
	return r.rows[0]?.nodeUid ?? null;
};

// Deletes a folder: empty, or lifting its children to its parent
export const deleteFolder = async (groupId: number, nodeUid: string, liftChildren: boolean): Promise<void> => {
	await withGraphLock(groupId, async (client, graph) => {
		const node = nodeOf(graph, nodeUid);
		if (node.kind !== "folder") {
			throw new AssetGraphRefused(400, "Only a folder is deleted here: the others are deleted with what they are");
		}
		const id = Number(node.id);
		const children = [...graph.rules.parentOf].filter(([, parent]) => parent === id).map(([child]) => child);
		if (children.length > 0 && !liftChildren) {
			throw new AssetGraphRefused(409, "The folder is not empty: move its contents, or lift them to its parent");
		}
		const parentId = graph.rules.parentOf.get(id) ?? null;
		const rules: RuleGraph = { nodes: graph.rules.nodes, parentOf: new Map(graph.rules.parentOf) };
		rules.parentOf.delete(id);
		for (const child of children) {
			const problem = moveProblem({ nodes: rules.nodes, parentOf: rules.parentOf }, child, parentId);
			if (problem) throw new AssetGraphRefused(409, problem);
			if (parentId === null) rules.parentOf.delete(child);
			else rules.parentOf.set(child, parentId);
		}
		await client.query(`DELETE FROM grafanadb.asset_graph_node WHERE id = $1`, [id]);
		for (const child of children) await placeUnder(client, groupId, child, parentId, null);
	});
};

// The asset a sensor measures (stage G2d): by default its own, set when its node is made; an administrator may give
// another asset of its tree (a sensor of the fleet's root that measures a taxi, a sensor of a taxi that measures the
// fleet)
export const setMeasures = async (groupId: number, sensorNodeUid: unknown, assetNodeUid: unknown): Promise<void> => {
	await withGraphLock(groupId, async (client, graph) => {
		const sensor = nodeOf(graph, sensorNodeUid, "The sensor");
		const asset = nodeOf(graph, assetNodeUid, "The asset");
		const problem = measuresProblem(graph.rules, Number(sensor.id), Number(asset.id));
		if (problem) throw new AssetGraphRefused(409, problem);
		await client.query(`DELETE FROM grafanadb.asset_graph_edge WHERE parent_id = $1 AND relation = 'measures'`, [
			Number(sensor.id),
		]);
		await client.query(
			`INSERT INTO grafanadb.asset_graph_edge (group_id, parent_id, child_id, relation) VALUES ($1, $2, $3, 'measures')`,
			[groupId, Number(sensor.id), Number(asset.id)]
		);
	});
};

// ---------------------------------------------------------------------------------------------------------------
// The devices (stage G2b, docs/grafo_assets.md §11): one is made for each asset with device topics; an administrator
// adds others under an asset, moves the device topics among the devices of their asset, gives a device its password
// (it then connects as dev_<deviceUid>, by NATS or MQTT, and only to its own topics), disables or renames it.

export const DEVICE_NAME_MAX = 180;
export const DEVICE_DESCRIPTION_MAX = 1000;

const deviceNodeRow = (graph: LoadedGraph, nodeUid: unknown): NodeRow => {
	const row = nodeOf(graph, nodeUid, "The device");
	if (row.kind !== "device") throw new AssetGraphRefused(400, "The node is not a device");
	return row;
};

const deviceNameProblem = (name: unknown): string | null => {
	if (typeof name !== "string" || name.trim() === "") return "name is the name of the device";
	if (name.trim().length > DEVICE_NAME_MAX) return `The name of a device has at most ${DEVICE_NAME_MAX} characters`;
	return null;
};

const descriptionOf = (description: unknown): string => {
	if (description === undefined || description === null) return "";
	if (typeof description !== "string" || description.length > DEVICE_DESCRIPTION_MAX) {
		throw new AssetGraphRefused(400, `description is a text of at most ${DEVICE_DESCRIPTION_MAX} characters`);
	}
	return description;
};

// A new device without password under an asset. Answers its node uid.
export const createDevice = async (
	groupId: number,
	assetNodeUid: unknown,
	name: unknown,
	description: unknown
): Promise<string> => {
	const problem = deviceNameProblem(name);
	if (problem) throw new AssetGraphRefused(400, problem);
	const text = descriptionOf(description);
	return withGraphLock(groupId, async (client, graph) => {
		const asset = nodeOf(graph, assetNodeUid, "The asset");
		if (asset.kind !== "asset") throw new AssetGraphRefused(400, "A device goes under an asset");
		const created = await client.query<{ id: string }>(
			`INSERT INTO grafanadb.device (group_id, device_uid, name, description)
			VALUES ($1, substr(replace(gen_random_uuid()::text, '-', ''), 1, 20), $2, $3)
			ON CONFLICT (group_id, name) DO NOTHING RETURNING id`,
			[groupId, (name as string).trim(), text]
		);
		if (!created.rows[0]) throw new AssetGraphRefused(409, `The group already has a device called "${(name as string).trim()}"`);
		const node = await client.query<{ id: string; nodeUid: string }>(
			`INSERT INTO grafanadb.asset_graph_node (group_id, node_uid, kind, device_id)
			VALUES ($1, ${NEW_NODE_UID}, 'device', $2) RETURNING id, node_uid AS "nodeUid"`,
			[groupId, Number(created.rows[0].id)]
		);
		await appendChild(client, groupId, Number(asset.id), Number(node.rows[0].id));
		return node.rows[0].nodeUid;
	});
};

// Renames a device, changes its description or disables it (a disabled device cannot connect)
export const updateDevice = async (
	groupId: number,
	nodeUid: unknown,
	changes: { name?: unknown; description?: unknown; isDisabled?: unknown }
): Promise<void> => {
	if (changes.name !== undefined) {
		const problem = deviceNameProblem(changes.name);
		if (problem) throw new AssetGraphRefused(400, problem);
	}
	if (changes.isDisabled !== undefined && typeof changes.isDisabled !== "boolean") {
		throw new AssetGraphRefused(400, "isDisabled is true or false");
	}
	const description = changes.description === undefined ? undefined : descriptionOf(changes.description);
	await withGraphLock(groupId, async (client, graph) => {
		const row = deviceNodeRow(graph, nodeUid);
		const result = await client.query(
			`UPDATE grafanadb.device SET name = COALESCE($2, name), description = COALESCE($3, description),
				is_disabled = COALESCE($4, is_disabled), updated = NOW()
			WHERE device_uid = $1 AND group_id = $5
			AND NOT EXISTS (SELECT 1 FROM grafanadb.device o WHERE o.group_id = $5 AND o.name = $2 AND o.device_uid <> $1)`,
			[
				row.deviceUid,
				typeof changes.name === "string" ? changes.name.trim() : null,
				description ?? null,
				changes.isDisabled ?? null,
				groupId,
			]
		);
		if (!result.rowCount) throw new AssetGraphRefused(409, `The group already has a device called "${String(changes.name)}"`);
	});
};

// A new password for a device (the earlier one stops working). Answers the username and the password, which is not
// kept: it is shown once.
export const newDevicePassword = async (
	groupId: number,
	nodeUid: unknown
): Promise<{ username: string; password: string }> => {
	return withGraphLock(groupId, async (client, graph) => {
		const row = deviceNodeRow(graph, nodeUid);
		const password = passwordGenerator(24);
		const salt = nanoid(16).replace(/-/g, "x").replace(/_/g, "X");
		const hash = crypto.pbkdf2Sync(password, salt, 10000, 50, "sha256").toString("hex");
		await client.query(
			`UPDATE grafanadb.device SET secret_hash = $2, secret_salt = $3, updated = NOW() WHERE device_uid = $1 AND group_id = $4`,
			[row.deviceUid, hash, salt, groupId]
		);
		return { username: `dev_${row.deviceUid ?? ""}`, password };
	});
};

// Deletes a device without topics (its topics go first to another device of its asset)
export const deleteDevice = async (groupId: number, nodeUid: unknown): Promise<void> => {
	await withGraphLock(groupId, async (client, graph) => {
		const row = deviceNodeRow(graph, nodeUid);
		const id = Number(row.id);
		if ([...graph.rules.parentOf.values()].includes(id)) {
			throw new AssetGraphRefused(409, "The device has topics: move them to another device of its asset first");
		}
		await client.query(`DELETE FROM grafanadb.device WHERE device_uid = $1 AND group_id = $2`, [row.deviceUid, groupId]);
	});
};

// ---------------------------------------------------------------------------------------------------------------
// The routes of the subassets (asset_state_history, cause "geolocation": kept when the root asset says so)

export const ROUTE_MAX_HOURS = 168;
export const ROUTE_MAX_POINTS = 1000;

// [longitude, latitude, time in ms] of each position of a route
export type RoutePoint = [number, number, number];

// at most `max` points: every k-th one, the last one always kept
export const thinRoute = (points: RoutePoint[], max: number): RoutePoint[] => {
	if (points.length <= max) return points;
	const step = points.length / max;
	const out: RoutePoint[] = [];
	for (let i = 0; i < max - 1; i++) out.push(points[Math.floor(i * step)]);
	out.push(points[points.length - 1]);
	return out;
};

// The routes of the last hours of some assets of a group: by asset uid, oldest first
export const getRoutes = async (
	groupUid: string,
	assetUids: string[],
	hours: number
): Promise<Record<string, RoutePoint[]>> => {
	const routes: Record<string, RoutePoint[]> = {};
	if (assetUids.length === 0) return routes;
	const result = await timescaledbReadQuery<{ assetUid: string; lon: number | null; lat: number | null; t: string }>(
		`SELECT asset_uid AS "assetUid", (state->>'longitude')::double precision AS lon,
			(state->>'latitude')::double precision AS lat, (extract(epoch FROM time) * 1000)::bigint AS t
		FROM iot_data.asset_state_history
		WHERE group_uid = $1 AND asset_uid = ANY($2::text[]) AND cause = 'geolocation'
		AND time > now() - make_interval(hours => $3)
		ORDER BY asset_uid, time`,
		[groupUid, assetUids, hours]
	);
	for (const row of result.rows) {
		if (row.lon === null || row.lat === null || !Number.isFinite(row.lon) || !Number.isFinite(row.lat)) continue;
		(routes[row.assetUid] ??= []).push([row.lon, row.lat, Number(row.t)]);
	}
	for (const uid of Object.keys(routes)) routes[uid] = thinRoute(routes[uid], ROUTE_MAX_POINTS);
	return routes;
};

// ---------------------------------------------------------------------------------------------------------------
// The topics (stage G4c, docs/grafo_assets.md §22.2): made in a device (the topics a device publishes or receives) or
// in an asset (those of its digital twin), with the reference the asset's pipeline finds them by (dev2pdb_3), the next
// free one of their type in the asset; changed and deleted from the graph's panel.

// the topics of the digital twin (under an asset); the device topics are DEVICE_TOPIC_TYPES
export const TWIN_TOPIC_TYPES = ["dtm2pdb", "dtm2sim", "sim2dtm", "sim2llm", "llm2sim", "test"];
export const NATS_ACCESS_CONTROLS = ["Pub & Sub", "Sub", "Pub", "None"];
export const TOPIC_DESCRIPTION_MAX = 190;

export interface GraphTopicInput {
	topicType?: unknown;
	description?: unknown;
	natsAccessControl?: unknown;
	messageSchema?: unknown;
}

// what is wrong in a topic's fields (null: nothing); creating, the type is needed
const topicInputProblem = (input: GraphTopicInput, creating: boolean): string | null => {
	if (creating && typeof input.topicType !== "string") return "topicType is the type of the topic";
	if (typeof input.description !== "string" || !input.description.trim()) return "description is the name of the topic";
	if (input.description.trim().length > TOPIC_DESCRIPTION_MAX) return `At most ${TOPIC_DESCRIPTION_MAX} characters in a topic's name`;
	if (input.natsAccessControl !== undefined && !NATS_ACCESS_CONTROLS.includes(input.natsAccessControl as string)) {
		return `natsAccessControl is one of ${NATS_ACCESS_CONTROLS.join(", ")}`;
	}
	if (input.messageSchema !== undefined && typeof input.messageSchema !== "string") return "messageSchema is a JSON schema in a string";
	return null;
};

// the next free reference of a type in an asset: dev2pdb_1, dev2pdb_2…
export const nextTopicRef = (taken: string[], topicType: string): string => {
	const prefix = assetTopicRefPrefix(topicType) ?? topicType;
	const pattern = new RegExp(`^${prefix}_(\\d+)$`);
	const used = new Set(taken.map((ref) => pattern.exec(ref)?.[1]).filter(Boolean).map(Number));
	let n = 1;
	while (used.has(n)) n++;
	return `${prefix}_${n}`;
};

// A topic in a device or an asset node. Answers its node uid, its reference and its id.
export const createGraphTopic = async (
	groupId: number,
	parentNodeUid: unknown,
	input: GraphTopicInput
): Promise<{ nodeUid: string; topicRef: string; topicId: number }> => {
	const problem = topicInputProblem(input, true);
	if (problem) throw new AssetGraphRefused(400, problem);
	const topicType = input.topicType as string;
	if (![...DEVICE_TOPIC_TYPES, ...TWIN_TOPIC_TYPES].includes(topicType)) {
		throw new AssetGraphRefused(400, `A topic of the graph is of one of the types ${[...DEVICE_TOPIC_TYPES, ...TWIN_TOPIC_TYPES].join(", ")}`);
	}
	if (isMessageSchemaEditable(topicType) && input.messageSchema !== undefined) {
		const error = messageSchemaError(input.messageSchema);
		if (error) throw new AssetGraphRefused(400, error);
	}
	return withGraphLock(groupId, async (client, graph) => {
		const parent = nodeOf(graph, parentNodeUid, "The device or asset");
		let asset: NodeRow | undefined;
		if (parent.kind === "device") {
			if (!DEVICE_TOPIC_TYPES.includes(topicType)) {
				throw new AssetGraphRefused(400, `A device publishes or receives topics of the types ${DEVICE_TOPIC_TYPES.join(", ")}`);
			}
			const assetNodeId = graph.rules.parentOf.get(Number(parent.id));
			asset = graph.rows.find((row) => Number(row.id) === assetNodeId);
		} else if (parent.kind === "asset") {
			if (!TWIN_TOPIC_TYPES.includes(topicType)) {
				throw new AssetGraphRefused(400, `A topic of the types ${DEVICE_TOPIC_TYPES.join(", ")} goes in a device of the asset`);
			}
			asset = parent;
		} else throw new AssetGraphRefused(400, "A topic goes in a device or in an asset");
		if (!asset || asset.kind !== "asset" || asset.assetId === null) throw new AssetGraphRefused(409, "The device is not under an asset");
		const assetId = Number(asset.assetId);
		const refs = await client.query<{ topicRef: string }>(
			`SELECT topic_ref AS "topicRef" FROM grafanadb.asset_topic WHERE asset_id = $1`,
			[assetId]
		);
		const topicRef = nextTopicRef(
			refs.rows.map((r) => r.topicRef),
			topicType
		);
		const description = assetTopicDescription(topicType, topicRef, (input.description as string).trim(), asset.assetUid ?? "");
		const topic = await createTopic(groupId, {
			topicType,
			description,
			natsAccessControl: (input.natsAccessControl as string | undefined) ?? "Pub & Sub",
			...(isMessageSchemaEditable(topicType) && input.messageSchema !== undefined ? { messageSchema: input.messageSchema as string } : {}),
		});
		await createAssetTopic(assetId, topic.id, topicRef);
		const node = await client.query<{ id: string; nodeUid: string }>(
			`INSERT INTO grafanadb.asset_graph_node (group_id, node_uid, kind, topic_id)
			VALUES ($1, ${NEW_NODE_UID}, 'topic', $2) RETURNING id, node_uid AS "nodeUid"`,
			[groupId, topic.id]
		);
		await appendChild(client, groupId, Number(parent.id), Number(node.rows[0].id));
		return { nodeUid: node.rows[0].nodeUid, topicRef, topicId: topic.id };
	});
};

// The topic of a node of the group (its id, type, reference and asset)
export const topicOfNode = async (
	groupId: number,
	nodeUid: unknown
): Promise<{ topicId: number; topicType: string; topicRef: string | null; assetUid: string | null }> => {
	const result = await pool.query<{ topicId: string; topicType: string; topicRef: string | null; assetUid: string | null }>(
		`SELECT n.topic_id AS "topicId", tp.topic_type AS "topicType", at.topic_ref AS "topicRef", a.asset_uid AS "assetUid"
		FROM grafanadb.asset_graph_node n
		JOIN grafanadb.topic tp ON tp.id = n.topic_id
		LEFT JOIN LATERAL (SELECT topic_ref, asset_id FROM grafanadb.asset_topic WHERE topic_id = n.topic_id ORDER BY asset_id LIMIT 1) at ON true
		LEFT JOIN grafanadb.asset a ON a.id = at.asset_id
		WHERE n.group_id = $1 AND n.node_uid = $2 AND n.kind = 'topic'`,
		[groupId, typeof nodeUid === "string" ? nodeUid : ""]
	);
	const row = result.rows[0];
	if (!row) throw new AssetGraphRefused(404, "The topic is not in this group");
	return { ...row, topicId: Number(row.topicId) };
};

// Changes the name, access control or message schema of a topic of the graph (its type and reference stay: the
// pipelines find it by them); the name of a device or computed topic keeps its trace (" · dev2dtm_2 for Asset_<uid>")
export const updateGraphTopic = async (groupId: number, nodeUid: unknown, input: GraphTopicInput): Promise<void> => {
	const problem = topicInputProblem(input, false);
	if (problem) throw new AssetGraphRefused(400, problem);
	const found = await topicOfNode(groupId, nodeUid);
	const topic = await getTopicByProp("id", found.topicId);
	if (!topic) throw new AssetGraphRefused(404, "The topic is not in this group");
	if (isMessageSchemaEditable(topic.topicType) && input.messageSchema !== undefined) {
		const error = messageSchemaError(input.messageSchema);
		if (error) throw new AssetGraphRefused(400, error);
	}
	const own = (input.description as string).trim();
	const description = found.topicRef && found.assetUid ? assetTopicDescription(topic.topicType, found.topicRef, own, found.assetUid) : own;
	await updateTopicById(groupId, found.topicId, {
		...topic,
		description,
		natsAccessControl: (input.natsAccessControl as string | undefined) ?? topic.natsAccessControl,
		...(isMessageSchemaEditable(topic.topicType) && input.messageSchema !== undefined ? { messageSchema: input.messageSchema } : {}),
	} as never);
	await announceAssetGraph(groupId);
};
