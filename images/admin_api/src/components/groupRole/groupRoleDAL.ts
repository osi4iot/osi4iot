import type { Id } from "../../types/id";
import pool from "../../config/dbconfig";
import { readQuery } from "../../config/dbconfig";
import { RoleInGroupOption } from "../group/interfaces/RoleInGroupOptions";
import { nodesOfPipeline } from "../digitalTwin/pipelineTabs";
import { IGroupRole, IMemberRole, readPermissions } from "./groupRole";

const COLUMNS = `r.id, r.group_id AS "groupId", r.name, r.description, r.base, r.permissions`;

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

type RoleData = Pick<IGroupRole, "name" | "description" | "base" | "permissions">;

// null: the group already has one with this name
export const createGroupRole = async (groupId: Id, role: RoleData): Promise<IGroupRole | null> => {
	const result = await pool.query<IGroupRole>(
		`INSERT INTO platform.group_role AS r (group_id, name, description, base, permissions) VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (group_id, lower(name)) DO NOTHING RETURNING ${COLUMNS}`,
		[groupId, role.name, role.description, role.base, JSON.stringify(role.permissions)]
	);
	return result.rows[0] ? toRole(result.rows[0]) : null;
};

const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const codeOf = (error: unknown): string => String((error as { code?: unknown }).code ?? "");

// null: the group already has another one with this name. "base": its members have the other base, which is their role in
// the group, so it does not change while somebody has it
export const updateGroupRole = async (groupId: Id, roleId: Id, role: RoleData): Promise<IGroupRole | "base" | null> => {
	try {
		const result = await pool.query<IGroupRole>(
			`UPDATE platform.group_role AS r SET name = $3, description = $4, base = $5, permissions = $6, updated = NOW()
			WHERE r.group_id = $1 AND r.id = $2
				AND (r.base = $5 OR NOT EXISTS (SELECT 1 FROM platform.group_member gm WHERE gm.role_id = r.id)) RETURNING ${COLUMNS}`,
			[groupId, roleId, role.name, role.description, role.base, JSON.stringify(role.permissions)]
		);
		return result.rows[0] ? toRole(result.rows[0]) : "base";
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
	tags: string[];
	actions: { name: string; description: string; minRole: string; digitalTwin: string }[];
}

// What a role of the group may name: the tags of its slides and the actions of its pipelines
export const roleOptions = async (groupId: Id): Promise<IRoleOptions> => {
	const layouts = await readQuery<{ tags: string[] | null }>(
		`SELECT json_agg(DISTINCT slide->>'tag') AS tags FROM platform.viewer_layout l,
			jsonb_array_elements(l.layout::jsonb->'slides') AS slide WHERE l.group_id = $1`,
		[groupId]
	);
	const twins = await readQuery<{ uid: string; data: string }>(
		`SELECT digital_twin_uid AS uid, platform.pipeline_data(id) AS data FROM platform.digital_twin WHERE group_id = $1`,
		[groupId]
	);
	const actions = twins.rows.flatMap(({ uid, data }) =>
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
					digitalTwin: uid,
				};
			})
			.filter((action) => action.name !== "")
	);
	return { tags: (layouts.rows[0]?.tags ?? []).filter(Boolean).sort(), actions };
};
