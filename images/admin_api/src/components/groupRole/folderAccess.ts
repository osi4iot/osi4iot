// What a role by folders of the asset graph reaches (docs/roles_por_carpetas.md). The level of each folder and asset is
// computed by the database (platform.role_nodes, role_assets and role_topics), which auth_callout asks too.
//
// In a request of a group (groupRoleAuth): what it names that is hidden is not found (404); in an asset that the role only
// sees, whoever asks is a Viewer, and in one that it edits, an Editor. What names nothing of the group is a list, which
// its controller filters (seen), or something of the whole group: ROUTES_WITHOUT_ITEM says which, and one that is not
// there is refused to who has folders, so that a new route cannot forget them.
import { type Id, isId } from "../../types/id";
import pool from "../../config/dbconfig";
import type { FolderLevel, IMemberRole, IRolePermissions } from "./groupRole";

type Level = Exclude<FolderLevel, "hidden">;
export type FolderItem = "node" | "asset" | "twin" | "topic";

export interface IFolderAccess {
	rest: FolderLevel; // of the assets outside the folders with a level
	levels: Record<FolderItem, Map<string, Level>>; // what is not here is hidden (a node by its uid, the others by their id)
}

const LEVELS_SQL = `
	WITH roles AS (SELECT r.id FROM platform.group_role r WHERE r.id = ANY($1::uuid[])),
	n AS MATERIALIZED (SELECT x.* FROM roles CROSS JOIN LATERAL platform.role_nodes(roles.id) x)
	SELECT 'node' AS kind, g.node_uid AS id, n.level FROM n JOIN platform.asset_graph_node g ON g.id = n.node_id
	UNION ALL SELECT 'asset', n.asset_id::text, n.level FROM n WHERE n.asset_id IS NOT NULL
	UNION ALL SELECT 'twin', dt.id::text, n.level FROM n JOIN platform.digital_twin dt ON dt.asset_id = n.asset_id
	UNION ALL SELECT 'topic', t.topic_id::text, t.level FROM roles CROSS JOIN LATERAL platform.role_topics(roles.id) t`;

export const folderAccessOfRole = async (role: { id: Id; permissions: IRolePermissions } | null | undefined): Promise<IFolderAccess | null> => {
	if (!role?.permissions.byFolders) return null;
	const result = await pool.query<{ kind: FolderItem; id: string; level: FolderLevel }>(LEVELS_SQL, [[role.id]]);
	const levels: IFolderAccess["levels"] = { node: new Map(), asset: new Map(), twin: new Map(), topic: new Map() };
	for (const row of result.rows) if (row.level !== "hidden") levels[row.kind].set(row.id, row.level);
	return { rest: role.permissions.restOfGroup, levels };
};

export const levelOf = (access: IFolderAccess | null | undefined, kind: FolderItem, id: string | null | undefined): FolderLevel =>
	!access ? "edit" : ((id && access.levels[kind].get(id)) || "hidden");

// The rows of a list of a group that the role sees
export const seen = <T>(access: IFolderAccess | null | undefined, kind: FolderItem, rows: T[], idOf: (row: T) => Id | null | undefined): T[] =>
	access ? rows.filter((row) => levelOf(access, kind, idOf(row)) !== "hidden") : rows;

// The ids that a query must keep (null: those of the whole group)
export const seenIds = (access: IFolderAccess | null | undefined, kind: FolderItem): string[] | null =>
	access ? [...access.levels[kind].keys()] : null;

// The role of who only sees an asset: a Viewer, with what its role allows of the chat, simulators, actions and FEM models
export const roleWhereItSees = (role: IMemberRole): IMemberRole => ({
	...role,
	permissions: { ...role.permissions, viewTabs: "hidden", operateTabs: "hidden", femModelsEdit: false },
});

// ---------------------------------------------------------------- what a request names

interface IFolderRequest {
	params: Record<string, string>;
	query?: Record<string, unknown>;
	body?: unknown;
	method?: string;
	route?: { path?: unknown };
}

interface IItem {
	kind: FolderItem | "sensor" | "femModel" | "femJob" | "graphNode" | "s3Folder";
	column?: string;
	value: string;
	toUse?: boolean; // only to read from it: seeing it is enough
}

// of the path, the query and the body
const ITEM_OF: Record<string, IItem["kind"]> = {
	assetId: "asset",
	rootAssetId: "asset",
	digitalTwinId: "twin",
	topicId: "topic",
	femModelId: "femModel",
	jobId: "femJob",
	sensorId: "sensor",
	nodeUid: "graphNode", // (only of the path: in a body it may be that of a node of a pipeline)
	parentNodeUid: "graphNode",
};

const PROP_ROUTES: Record<string, IItem["kind"]> = {
	"/asset/:groupId/:propName/:propValue": "asset",
	"/digital_twin/:groupId/:propName/:propValue": "twin",
	"/sensor/:groupId/:propName/:propValue": "sensor",
	"/topic/:groupId/:propName/:propValue": "topic",
};
// (fixed texts: never what the request says)
const UID_COLUMN: Partial<Record<IItem["kind"], string>> = {
	asset: "asset_uid",
	twin: "digital_twin_uid",
	sensor: "sensor_uid",
	topic: "topic_uid",
};

const TOPIC_TEXT = /^Topic_([A-Za-z0-9_-]{1,40})$/;

const itemsOf = (req: IFolderRequest): IItem[] => {
	const items: IItem[] = [];
	for (const from of [req.params, req.query, req.body]) {
		if (typeof from !== "object" || from === null) continue;
		for (const [name, kind] of Object.entries(ITEM_OF)) {
			const value = (from as Record<string, unknown>)[name];
			if (value === undefined || value === null || value === "" || (name === "nodeUid" && from !== req.params)) continue;
			// (the topic of a sensor may be of another asset; what is not a text is no id: not found)
			items.push({ kind, value: typeof value === "string" ? value : "", toUse: name === "topicId" && from === req.body });
		}
	}
	const { propName, propValue } = req.params;
	const propKind = PROP_ROUTES[typeof req.route?.path === "string" ? req.route.path : ""];
	if (propKind && propValue !== undefined) {
		items.push({ kind: propKind, value: propValue, column: propName === "id" ? undefined : UID_COLUMN[propKind] });
	}
	// the measurements name the topic by its subject
	const topic = (req.body as { topic?: unknown } | undefined)?.topic;
	const uid = typeof topic === "string" ? TOPIC_TEXT.exec(topic)?.[1] : undefined;
	if (uid) items.push({ kind: "topic", column: "topic_uid", value: uid });
	return items;
};

const first = async (sql: string, value: string): Promise<string | null> => {
	const result = await pool.query<{ id: string | null }>(sql, [value]);
	return result.rows[0]?.id ?? null;
};

// The level of something that is not there is that of what is hidden: both are not found
const levelOfItem = async (access: IFolderAccess, { kind, column, value }: IItem): Promise<FolderLevel> => {
	if (kind === "graphNode") {
		// the node itself, or the asset or folder above a device, a topic or a sensor
		const above = await first(
			`WITH RECURSIVE up (id, kind, depth) AS (
				SELECT n.id, n.kind, 1 FROM platform.asset_graph_node n WHERE n.node_uid = $1
				UNION ALL
				SELECT p.id, p.kind, up.depth + 1 FROM up JOIN platform.asset_graph_edge e ON e.child_id = up.id AND e.relation = 'contains'
				JOIN platform.asset_graph_node p ON p.id = e.parent_id WHERE up.kind NOT IN ('asset', 'folder') AND up.depth < 16
			) SELECT n.node_uid AS id FROM up JOIN platform.asset_graph_node n ON n.id = up.id WHERE up.kind IN ('asset', 'folder') LIMIT 1`,
			value
		);
		return levelOf(access, "node", above);
	}
	if (!column && !isId(value)) return "hidden";
	const by = column ?? "id";
	switch (kind) {
		case "sensor":
			return levelOf(access, "asset", await first(`SELECT asset_id AS id FROM platform.sensor WHERE ${by} = $1`, value));
		case "femModel":
			return levelOf(access, "twin", await first(`SELECT digital_twin_id AS id FROM platform.fem_model WHERE ${by} = $1`, value));
		case "femJob":
			return levelOf(access, "twin", await first(`SELECT digital_twin_id AS id FROM platform.fem_job WHERE ${by} = $1`, value));
		case "asset":
			return levelOf(access, "asset", column ? await first(`SELECT id FROM platform.asset WHERE ${by} = $1`, value) : value);
		case "twin":
			return levelOf(access, "twin", column ? await first(`SELECT id FROM platform.digital_twin WHERE ${by} = $1`, value) : value);
		case "topic":
			return levelOf(access, "topic", column ? await first(`SELECT id FROM platform.topic WHERE ${by} = $1`, value) : value);
		default:
			return "hidden";
	}
};

// ---------------------------------------------------------------- the routes that name nothing of the group

// "seen": its controller gives only what the role sees. "group": of the whole group, with the role that the member has in
// it. "rest": it makes something outside the folders. Any other is refused (docs/roles_por_carpetas.md §3)
type WithoutItem = "seen" | "group" | "rest";
export const ROUTES_WITHOUT_ITEM: Record<string, WithoutItem> = {
	"GET /assets_in_group/:groupId": "seen",
	"GET /sensors_in_group/:groupId": "seen",
	"GET /topics_in_group/:groupId": "seen",
	"GET /digital_twins_in_group/:groupId": "seen",
	"GET /digital_twin_mqtt_topics_in_group/:groupId": "seen",
	"GET /asset_s3_folders_in_group/:groupId": "seen",
	"GET /asset_graph/:groupId": "seen",
	"GET /asset_graph/:groupId/search": "seen",
	"GET /alarm_history/:groupId": "seen",
	"GET /alarm_history_export/:groupId": "seen",
	"GET /alarm_history_active/:groupId": "seen",
	"GET /alarm_history_event/:groupId/:eventId": "seen",
	"GET /approval_history/:groupId": "seen",
	"GET /approval_history_export/:groupId": "seen",
	"GET /approval_history_pending/:groupId": "seen",
	"GET /approval_history_event/:groupId/:eventId": "seen",
	"GET /fem_jobs/:groupId": "seen",
	"GET /time_series/:groupId": "seen",
	"POST /measurements_last_from_topicsid_array/:groupId": "seen",
	"GET /group_access/:groupId": "group",
	"GET /group_places/:groupId": "group",
	"GET /base_maps/:groupId": "group",
	"GET /group_llm_models/:groupId": "group",
	"GET /group_knowledge_file_list/:groupId": "group",
	"GET /group_knowledge_enabled/:groupId": "group",
	"GET /group_knowledge_download_file/:groupId/:fileName": "group",
	"GET /ml_models_in_group/:groupId": "group",
	"GET /ml_model/:groupId/:propName/:propValue": "group",
	"GET /ml_model_download_file/:groupId/:mlModelId/:fileName": "group",
	"GET /ml_model_file_list/:groupId/:mlModelId": "group",
	"GET /group_skills/:groupId": "group",
	"GET /group_skill/:groupId/:skillName": "group",
	"PUT /group_skill/:groupId/:skillName": "group",
	"DELETE /group_skill/:groupId/:skillName": "group",
	"GET /group_available_skills/:groupId": "group",
	"GET /group_platform_skill/:groupId/:skillName": "group",
	"POST /asset/:groupId": "rest",
};

export interface IRequestLevel {
	// "group": the role of the member in the whole group; "refused": not for who has folders
	level: FolderLevel | "group" | "refused";
}

const RANK: Record<FolderLevel, number> = { hidden: 0, see: 1, edit: 2 };

// What the role has in what the request names: the least, when it names several things
export const levelOfRequest = async (access: IFolderAccess, req: IFolderRequest): Promise<IRequestLevel["level"]> => {
	const items = itemsOf(req);
	const route = `${req.method ?? "GET"} ${typeof req.route?.path === "string" ? req.route.path : ""}`;
	if (items.length === 0) {
		const without = ROUTES_WITHOUT_ITEM[route];
		if (!without) return "refused";
		return without === "rest" ? access.rest : "group";
	}
	let least: FolderLevel = "edit";
	for (const item of items) {
		const level = await levelOfItem(access, item);
		if (RANK[level] < RANK[least] && !(item.toUse && level === "see")) least = level;
	}
	return least;
};

// ---------------------------------------------------------------- the lists of a user, of several groups

export type UserLevels = Record<Exclude<FolderItem, "node">, Map<string, FolderLevel>>;

// The level of each asset, digital twin and topic of the groups where the user has a role by folders (what is not here is
// of another group). freeOrgs: those that it administers, whose groups are not limited. null: it has no such role
export const folderLevelsOfUser = async (userId: Id, freeOrgs: Id[]): Promise<UserLevels | null> => {
	const roles = await pool.query<{ groupId: Id; roleId: Id }>(
		`SELECT gm.group_id AS "groupId", r.id AS "roleId" FROM platform.group_member gm
		JOIN platform.group_role r ON r.id = gm.role_id JOIN platform."group" g ON g.id = gm.group_id
		WHERE gm.user_id = $1 AND r.permissions->>'byFolders' = 'true' AND NOT (g.org_id = ANY($2::uuid[]))`,
		[userId, freeOrgs]
	);
	if (roles.rows.length === 0) return null;
	const groupIds = roles.rows.map((row) => row.groupId);
	const levels: UserLevels = { asset: new Map(), twin: new Map(), topic: new Map() };
	const all = await pool.query<{ kind: keyof UserLevels; id: string }>(
		`SELECT 'asset' AS kind, id FROM platform.asset WHERE group_id = ANY($1::uuid[])
		UNION ALL SELECT 'twin', id FROM platform.digital_twin WHERE group_id = ANY($1::uuid[])
		UNION ALL SELECT 'topic', id FROM platform.topic WHERE group_id = ANY($1::uuid[])`,
		[groupIds]
	);
	for (const row of all.rows) levels[row.kind].set(row.id, "hidden");
	const reached = await pool.query<{ kind: FolderItem; id: string; level: FolderLevel }>(LEVELS_SQL, [roles.rows.map((row) => row.roleId)]);
	for (const row of reached.rows) if (row.kind !== "node") levels[row.kind].set(row.id, row.level);
	return levels;
};
