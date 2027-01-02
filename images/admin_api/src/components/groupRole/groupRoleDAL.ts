import type { Id } from "../../types/id";
import pool from "../../config/dbconfig";
import { readQuery } from "../../config/dbconfig";
import { RoleInGroupOption } from "../group/interfaces/RoleInGroupOptions";
import { nodesOfPipeline } from "../digitalTwin/pipelineTabs";
import type { PoolClient } from "pg";
import { IGroupRole, IMemberRole, IRoleFolder, readPermissions, RoleData } from "./groupRole";

const COLUMNS = `r.id, r.group_id AS "groupId", r.name, r.description, r.base, r.permissions,
	COALESCE((SELECT json_agg(json_build_object('nodeUid', n.node_uid, 'level', f.level) ORDER BY n.node_uid)
		FROM platform.group_role_folder f INNER JOIN platform.asset_graph_node n ON n.id = f.node_id WHERE f.role_id = r.id), '[]'::json) AS folders`;

const toRole = <T extends IGroupRole>(row: T): T => ({ ...row, permissions: readPermissions(row.permissions) });

export interface IListedRole extends IGroupRole {
	members: string[]; // the logins of who has it
}

export const listGroupRoles = async (groupId: Id): Promise<IListedRole[]> => {
	const result = await pool.query<IListedRole>(
		`SELECT ${COLUMNS}, COALESCE((SELECT json_agg(u.login ORDER BY u.login) FROM platform.group_member gm
			INNER JOIN platform.user u ON u.id = gm.user_id WHERE gm.role_id = r.id), '[]'::json) AS members
		FROM platform.group_role r WHERE r.group_id = $1 ORDER BY lower(r.name)`,
		[groupId]
	);
	return result.rows.map(toRole);
};

export const getGroupRole = async (groupId: Id, roleId: Id): Promise<IGroupRole | null> => {
	const result = await pool.query<IGroupRole>(
		`SELECT ${COLUMNS} FROM platform.group_role r WHERE r.group_id = $1 AND r.id = $2`,
		[groupId, roleId]
	);
	return result.rows[0] ? toRole(result.rows[0]) : null;
};

// A folder that the role names is not in its group
export class UnknownFolder extends Error {}

const inTransaction = async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		const result = await work(client);
		await client.query("COMMIT");
		return result;
	} catch (error) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw error;
	} finally {
		client.release();
	}
};

const writeFolders = async (client: PoolClient, groupId: Id, roleId: Id, folders: IRoleFolder[]): Promise<void> => {
	await client.query("DELETE FROM platform.group_role_folder WHERE role_id = $1", [roleId]);
	const written = await client.query(
		`INSERT INTO platform.group_role_folder (role_id, node_id, level)
		SELECT $1, n.id, f.level FROM unnest($3::text[], $4::text[]) AS f(node_uid, level)
		INNER JOIN platform.asset_graph_node n ON n.node_uid = f.node_uid AND n.group_id = $2 AND n.kind = 'folder'`,
		[roleId, groupId, folders.map((f) => f.nodeUid), folders.map((f) => f.level)]
	);
	if (written.rowCount !== folders.length)
		throw new UnknownFolder("Some folder of the role is not in the asset graph of the group any more: read the role again");
};

// null: the group already has one with this name
export const createGroupRole = async (groupId: Id, role: RoleData): Promise<IGroupRole | null> => {
	const id = await inTransaction(async (client) => {
		const result = await client.query<{ id: Id }>(
			`INSERT INTO platform.group_role (group_id, name, description, base, permissions) VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (group_id, lower(name)) DO NOTHING RETURNING id`,
			[groupId, role.name, role.description, role.base, JSON.stringify(role.permissions)]
		);
		const made = result.rows[0]?.id ?? null;
		if (made) await writeFolders(client, groupId, made, role.folders);
		return made;
	});
	return id ? getGroupRole(groupId, id) : null;
};

const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const codeOf = (error: unknown): string => String((error as { code?: unknown }).code ?? "");

// null: the group already has another one with this name. "base": its members have the other base, which is their role in
// the group, so it does not change while somebody has it
export const updateGroupRole = async (groupId: Id, roleId: Id, role: RoleData): Promise<IGroupRole | "base" | null> => {
	try {
		const done = await inTransaction(async (client) => {
			const result = await client.query(
				`UPDATE platform.group_role AS r SET name = $3, description = $4, base = $5, permissions = $6, updated = NOW()
				WHERE r.group_id = $1 AND r.id = $2
					AND (r.base = $5 OR NOT EXISTS (SELECT 1 FROM platform.group_member gm WHERE gm.role_id = r.id))`,
				[groupId, roleId, role.name, role.description, role.base, JSON.stringify(role.permissions)]
			);
			if (!result.rowCount) return false;
			await writeFolders(client, groupId, roleId, role.folders);
			return true;
		});
		return done ? await getGroupRole(groupId, roleId) : "base";
	} catch (error) {
		if (codeOf(error) === UNIQUE_VIOLATION) return null;
		throw error;
	}
};

// false: some member has it. Its members would otherwise become plain viewers, who see more
export const deleteGroupRole = async (groupId: Id, roleId: Id): Promise<boolean> => {
	try {
		await pool.query("DELETE FROM platform.group_role WHERE group_id = $1 AND id = $2", [groupId, roleId]);
		return true;
	} catch (error) {
		if (codeOf(error) === FOREIGN_KEY_VIOLATION) return false;
		throw error;
	}
};

interface IRoleRow {
	role: RoleInGroupOption;
	roleId: Id | null;
	roleName: string | null;
	permissions: unknown;
}

export interface IMembership {
	role: RoleInGroupOption;
	groupRole: IMemberRole | null;
}

const toMembership = (row: IRoleRow | undefined): IMembership | null =>
	row
		? {
				role: row.role,
				groupRole: row.roleId
					? { id: row.roleId, name: row.roleName ?? "", permissions: readPermissions(row.permissions) }
					: null,
		  }
		: null;

// The role of a user in a group, and the one of the group that it has; null when it is not a member
export const membershipOf = async (userId: Id, groupId: Id): Promise<IMembership | null> => {
	const result = await readQuery<IRoleRow>(
		`SELECT gm.role, gm.role_id AS "roleId", r.name AS "roleName", r.permissions FROM platform.group_member gm
		LEFT JOIN platform.group_role r ON r.id = gm.role_id WHERE gm.group_id = $1 AND gm.user_id = $2`,
		[groupId, userId]
	);
	return toMembership(result.rows[0]);
};

// The roles made by the groups that a user has, by group
export const groupRolesOfUser = async (userId: Id): Promise<Map<Id, IMemberRole>> => {
	const result = await readQuery<{ groupId: Id; id: Id; name: string; permissions: unknown }>(
		`SELECT gm.group_id AS "groupId", r.id, r.name, r.permissions FROM platform.group_member gm
		INNER JOIN platform.group_role r ON r.id = gm.role_id WHERE gm.user_id = $1`,
		[userId]
	);
	return new Map(result.rows.map(({ groupId, id, name, permissions }) => [groupId, { id, name, permissions: readPermissions(permissions) }]));
};

export interface IRoleOptions {
	tags: { tag: string; digitalTwin: string }[];
	actions: { name: string; description: string; minRole: string; digitalTwin: string }[]; // digitalTwin: the name of its asset
}

// What a role of the group may name: the tags of its slides and the actions of its pipelines
export const roleOptions = async (groupId: Id): Promise<IRoleOptions> => {
	const layouts = await readQuery<{ tag: string; asset: string }>(
		`SELECT DISTINCT slide->>'tag' AS tag, a.description AS asset FROM platform.viewer_layout l
			JOIN platform.digital_twin t ON t.id = l.digital_twin_id JOIN platform.asset a ON a.id = t.asset_id,
			jsonb_array_elements(l.layout->'slides') AS slide WHERE l.group_id = $1 AND slide->>'tag' <> '' ORDER BY 2, 1`,
		[groupId]
	);
	const twins = await readQuery<{ asset: string; data: string }>(
		`SELECT a.description AS asset, platform.pipeline_data(t.id) AS data FROM platform.digital_twin t
			JOIN platform.asset a ON a.id = t.asset_id WHERE t.group_id = $1`,
		[groupId]
	);
	const actions = twins.rows.flatMap(({ asset, data }) =>
		(data ? nodesOfPipeline(data) : [])
			.filter((node) => node.type === "Action")
			.map((node) => {
				let settings: Record<string, unknown> = {};
				try {
					settings = (typeof node.settings === "string" ? JSON.parse(node.settings || "{}") : node.settings) as Record<string, unknown>;
				} catch {
					// left without its data
				}
				const text = (value: unknown): string => (typeof value === "string" ? value : "");
				return {
					name: text(settings.actionName) || text(settings.name),
					description: text(settings.description),
					minRole: text(settings.minRole) || "Editor",
					digitalTwin: asset,
				};
			})
			.filter((action) => action.name !== "")
	);
	return { tags: layouts.rows.map(({ tag, asset }) => ({ tag, digitalTwin: asset })), actions };
};
