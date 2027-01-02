import { IMemberRole, readPermissions } from "../groupRole/groupRole";
import type { Id } from "../../types/id";
import { folderAccessOfRole, levelOf, roleWhereItSees } from "../groupRole/folderAccess";
import crypto from "crypto";
import pool, { readQuery } from "../../config/dbconfig";

// Link between a platform user and its Telegram account. Telegram says who
// pressed a button (its user id), but not who that is in the platform: the
// user asks here for a one-time code and sends it to its organization's bot
// as "/link <code>"; pipelines, which reads the bot, confirms it with
// linkTelegramUser. Approval nodes then take Telegram decisions only from
// linked users who administer the group (getTelegramApprover).

const LINK_CODE_LIFETIME_MINUTES = 10;
// Without 0/O and 1/I/L, so that a code read from the screen is typed right
const LINK_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const LINK_CODE_LENGTH = 8;

export interface ITelegramLinkCode {
	code: string;
	expiresAt: string;
}

export interface ITelegramLink {
	telegramLinked: boolean;
	telegramUsername: string;
}

const newLinkCode = (): string => {
	const bytes = crypto.randomBytes(LINK_CODE_LENGTH);
	let code = "";
	for (const byte of bytes) code += LINK_CODE_ALPHABET[byte % LINK_CODE_ALPHABET.length];
	return code;
};

// A new code for the user (its previous ones stop working).
export const createTelegramLinkCode = async (userId: Id): Promise<ITelegramLinkCode> => {
	await pool.query("DELETE FROM platform.telegram_link_code WHERE user_id = $1 OR expires_at < NOW()", [userId]);
	for (let attempt = 0; attempt < 5; attempt++) {
		const code = newLinkCode();
		const result = await pool.query<{ code: string; expiresAt: Date }>(
			`INSERT INTO platform.telegram_link_code (code, user_id, expires_at)
			VALUES ($1, $2, NOW() + make_interval(mins => $3))
			ON CONFLICT (code) DO NOTHING
			RETURNING code, expires_at AS "expiresAt"`,
			[code, userId, LINK_CODE_LIFETIME_MINUTES]
		);
		if (result.rows.length !== 0) {
			return { code: result.rows[0].code, expiresAt: new Date(result.rows[0].expiresAt).toISOString() };
		}
	}
	throw new Error("A Telegram link code could not be created");
};

// Links the Telegram account to the user of a valid code (once: the code is
// spent). A Telegram account is linked to one user only. Returns the user's
// login, or null for an unknown or expired code.
export const linkTelegramUser = async (
	code: string,
	telegramUserId: number,
	telegramUsername: string
): Promise<string | null> => {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		const spent = await client.query<{ user_id: Id }>(
			"DELETE FROM platform.telegram_link_code WHERE code = $1 AND expires_at > NOW() RETURNING user_id",
			[code.trim().toUpperCase()]
		);
		if (spent.rows.length === 0) {
			await client.query("ROLLBACK");
			return null;
		}
		const userId = spent.rows[0].user_id;
		await client.query(
			"UPDATE platform.user SET telegram_user_id = NULL, telegram_username = '' WHERE telegram_user_id = $1 AND id <> $2",
			[telegramUserId, userId]
		);
		const updated = await client.query<{ login: string }>(
			"UPDATE platform.user SET telegram_user_id = $1, telegram_username = $2 WHERE id = $3 RETURNING login",
			[telegramUserId, telegramUsername.slice(0, 64), userId]
		);
		await client.query("COMMIT");
		return updated.rows.length !== 0 ? updated.rows[0].login : null;
	} catch (err) {
		await client.query("ROLLBACK");
		throw err;
	} finally {
		client.release();
	}
};

export const unlinkTelegramUser = async (userId: Id): Promise<void> => {
	await pool.query("UPDATE platform.user SET telegram_user_id = NULL, telegram_username = '' WHERE id = $1", [userId]);
	await pool.query("DELETE FROM platform.telegram_link_code WHERE user_id = $1", [userId]);
};

export const getTelegramLink = async (userId: Id): Promise<ITelegramLink> => {
	const result = await readQuery<ITelegramLink>(
		`SELECT telegram_user_id IS NOT NULL AS "telegramLinked", telegram_username AS "telegramUsername"
		FROM platform.user WHERE id = $1`,
		[userId]
	);
	if (result.rows.length === 0) return { telegramLinked: false, telegramUsername: "" };
	return result.rows[0];
};

// The login of the enabled user linked to the Telegram account when it may use the chat of the group's
// digital twins: member of the group (any role, as for its NATS chat subjects), administrator of
// the group's organization, or platform administrator. null otherwise (not linked, or no access).
// digitalTwinId: that of the chat, which a role by folders may not see
export const getTelegramGroupMember = async (groupId: Id, telegramUserId: number, digitalTwinId: Id | null): Promise<string | null> => {
	const result = await readQuery<{ login: string }>(
		`SELECT u.login FROM platform.user u, platform.group g
		WHERE u.telegram_user_id = $1 AND g.id = $2 AND NOT u.is_disabled AND (
			u.is_platform_admin
			OR EXISTS (SELECT 1 FROM platform.group_member tm LEFT JOIN platform.group_role r ON r.id = tm.role_id
				WHERE tm.group_id = g.id AND tm.user_id = u.id AND (r.id IS NULL OR (r.permissions->>'chat')::boolean))
			OR EXISTS (SELECT 1 FROM platform.org_admin oa WHERE oa.org_id = g.org_id AND oa.user_id = u.id)
		)`,
		[telegramUserId, groupId]
	);
	if (result.rows.length === 0) return null;
	const { role } = await groupRoleOfLogin(groupId, result.rows[0].login, digitalTwinId);
	return role !== null ? result.rows[0].login : null;
};

// The same for the approvals: an editor or an administrator of the group
export const getTelegramApprover = async (groupId: Id, telegramUserId: number, digitalTwinId: Id | null): Promise<string | null> => {
	const result = await readQuery<{ login: string }>(
		`SELECT u.login FROM platform.user u, platform.group g
		WHERE u.telegram_user_id = $1 AND g.id = $2 AND NOT u.is_disabled AND (
			u.is_platform_admin
			OR EXISTS (SELECT 1 FROM platform.group_member tm
				WHERE tm.group_id = g.id AND tm.user_id = u.id AND tm.role IN ('Editor', 'Admin'))
			OR EXISTS (SELECT 1 FROM platform.org_admin oa WHERE oa.org_id = g.org_id AND oa.user_id = u.id)
		)`,
		[telegramUserId, groupId]
	);
	if (result.rows.length === 0) return null;
	const { role } = await groupRoleOfLogin(groupId, result.rows[0].login, digitalTwinId);
	return role === "Editor" || role === "Admin" ? result.rows[0].login : null;
};
// The role of a platform user (by login) in a group, for pipelines (who may act on the alarms and requests of the
// viewer): "Admin" (platform, organization or group administrator), "Editor", "Viewer", or null when not a member
// and, of who has a role of the group (groupRole.ts), what this allows. With one by folders (groupRole/folderAccess.ts) it is
// its role in the digital twin: null in one that it does not see, and Viewer in one that it only sees
export const groupRoleOfLogin = async (
	groupId: Id,
	login: string,
	digitalTwinId: Id | null
): Promise<{ role: "Admin" | "Editor" | "Viewer" | null; groupRole: IMemberRole | null }> => {
	const member = await roleOfLogin(groupId, login);
	const access = await folderAccessOfRole(member.groupRole);
	if (!access) return member;
	const level = levelOf(access, "twin", digitalTwinId);
	if (level === "hidden") return { role: null, groupRole: null };
	return level === "see" ? { role: "Viewer", groupRole: roleWhereItSees(member.groupRole) } : member;
};

export interface IReach {
	all: boolean; // the whole group
	assetIds: string[];
	assetUids: string[];
	topicUids: string[];
	digitalTwinIds: string[];
}

// What a user reaches of a group, for what the agents of pipelines look for in its name
export const reachOfLogin = async (groupId: Id, login: string): Promise<IReach> => {
	const { role, groupRole } = await roleOfLogin(groupId, login);
	const nothing = { assetIds: [], assetUids: [], topicUids: [], digitalTwinIds: [] } as Omit<IReach, "all">;
	if (role === null) return { all: false, ...nothing };
	const access = await folderAccessOfRole(groupRole);
	if (!access) return { all: true, ...nothing };
	const ids = (kind: "asset" | "topic" | "twin"): string[] => [...access.levels[kind].keys()];
	const uids = await pool.query<{ kind: string; uid: string }>(
		`SELECT 'asset' AS kind, asset_uid AS uid FROM platform.asset WHERE id = ANY($1::uuid[])
		UNION ALL SELECT 'topic', topic_uid FROM platform.topic WHERE id = ANY($2::uuid[])`,
		[ids("asset"), ids("topic")]
	);
	const uidsOf = (kind: string): string[] => uids.rows.filter((row) => row.kind === kind).map((row) => row.uid);
	return { all: false, assetIds: ids("asset"), assetUids: uidsOf("asset"), topicUids: uidsOf("topic"), digitalTwinIds: ids("twin") };
};

const roleOfLogin = async (
	groupId: Id,
	login: string
): Promise<{ role: "Admin" | "Editor" | "Viewer" | null; groupRole: IMemberRole | null }> => {
	const result = await readQuery<{
		isAdmin: boolean;
		orgAdmin: boolean;
		role: "Admin" | "Editor" | "Viewer" | null;
		roleId: Id | null;
		roleName: string | null;
		permissions: unknown;
	}>(
		`SELECT u.is_platform_admin AS "isAdmin",
			EXISTS (SELECT 1 FROM platform.org_admin oa WHERE oa.org_id = g.org_id AND oa.user_id = u.id) AS "orgAdmin",
			tm.role, r.id AS "roleId", r.name AS "roleName", r.permissions
		FROM platform.user u CROSS JOIN platform.group g
		LEFT JOIN platform.group_member tm ON tm.group_id = g.id AND tm.user_id = u.id
		LEFT JOIN platform.group_role r ON r.id = tm.role_id
		WHERE u.login = $1 AND g.id = $2 AND NOT u.is_disabled`,
		[login, groupId]
	);
	const row = result.rows[0];
	if (!row) return { role: null, groupRole: null };
	if (row.isAdmin || row.orgAdmin) return { role: "Admin", groupRole: null };
	const groupRole = row.roleId
		? { id: row.roleId, name: row.roleName ?? "", permissions: readPermissions(row.permissions) }
		: null;
	return { role: row.role, groupRole };
};
