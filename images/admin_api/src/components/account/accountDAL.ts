// The accounts (docs/arquitectura_cuentas.md §14): each customer of the platform, with its organizations, its sites and its
// users. A user may be of several.
import pool, { readQuery } from "../../config/dbconfig";
import { getAccountGroupsOfUser, removeMembersInGroupsArray } from "../group/groupDAL";
import IGroupMember from "../group/interfaces/GroupMember.interface";
import CreateUserDto from "../user/interfaces/User.dto";
import { createGlobalUsers } from "../user/userDAL";

export type AccountRole = "Admin" | "Member";

export interface IAccount {
	id: number;
	accountUid: string;
	name: string;
	acronym: string;
	isMain: boolean; // that of the main organization of the platform
	numOrganizations: number;
	numSites: number;
	numUsers: number;
	created: string;
}

export interface IAccountUser {
	accountId: number;
	userId: number;
	firstName: string;
	surname: string;
	login: string;
	email: string;
	roleInAccount: AccountRole;
	isPlatformAdmin: boolean;
	numOrganizations: number;
	lastSeenAtAge: string;
}

type WithRole = { id: number; isPlatformAdmin?: boolean };

const idOf = async (sql: string, value: number): Promise<number | null> => {
	const id = (await pool.query<{ id: number | null }>(sql, [value])).rows[0]?.id;
	return id === undefined || id === null ? null : Number(id);
};

// ── whose is it ──────────────────────────────────────────────
export const accountOfOrg = (id: number) => idOf("SELECT account_id AS id FROM platform.org WHERE id = $1", id);
export const accountOfBuilding = (id: number) => idOf("SELECT account_id AS id FROM platform.building WHERE id = $1", id);
export const accountOfFloor = (id: number) => idOf("SELECT account_id AS id FROM platform.floor WHERE id = $1", id);
export const accountOfSpace = (id: number) => idOf("SELECT account_id AS id FROM platform.space WHERE id = $1", id);
// That of the platform: it only has the main organization with its default group, and no sites
export const isMainAccount = async (id: number): Promise<boolean> =>
	(await idOf("SELECT account_id AS id FROM platform.org WHERE role = 'Main' AND account_id = $1", id)) !== null;
export const accountWithId = (id: number) => idOf("SELECT id FROM platform.account WHERE id = $1", id);

// ── who administers it ───────────────────────────────────────
// null: all of them (the administrator of the platform)
export const accountsAdministeredBy = async (user: WithRole): Promise<number[] | null> => {
	if (user.isPlatformAdmin === true) return null;
	const result = await pool.query<{ id: number }>(
		"SELECT account_id AS id FROM platform.account_member WHERE user_id = $1 AND role = 'Admin' ORDER BY account_id",
		[user.id]
	);
	return result.rows.map((row) => Number(row.id));
};

export const administersAccount = async (user: WithRole, accountId: number | null): Promise<boolean> => {
	if (accountId === null) return false;
	const own = await accountsAdministeredBy(user);
	return own === null || own.includes(Number(accountId));
};

// ── the accounts ─────────────────────────────────────────────
const ACCOUNTS = `SELECT a.id, a.account_uid AS "accountUid", a.name, a.acronym, a.created,
		EXISTS (SELECT 1 FROM platform.org o WHERE o.account_id = a.id AND o.role = 'Main') AS "isMain",
		(SELECT count(*)::int FROM platform.org o WHERE o.account_id = a.id) AS "numOrganizations",
		(SELECT count(*)::int FROM platform.building b WHERE b.account_id = a.id) AS "numSites",
		(SELECT count(*)::int FROM platform.account_member m WHERE m.account_id = a.id) AS "numUsers"
	FROM platform.account a`;

export const getAccounts = async (ids: number[] | null): Promise<IAccount[]> =>
	(await pool.query<IAccount>(`${ACCOUNTS} WHERE $1::bigint[] IS NULL OR a.id = ANY($1) ORDER BY a.id`, [ids])).rows;

export const getAccount = async (id: number): Promise<IAccount | undefined> => (await getAccounts([id]))[0];

export const insertAccount = async (accountUid: string, name: string, acronym: string): Promise<number> => {
	const result = await pool.query<{ id: number }>(
		"INSERT INTO platform.account (account_uid, name, acronym) VALUES ($1, $2, $3) RETURNING id",
		[accountUid, name, acronym]
	);
	return Number(result.rows[0].id);
};

export const updateAccount = async (id: number, name: string, acronym: string): Promise<void> => {
	await pool.query("UPDATE platform.account SET name = $2, acronym = $3, updated = NOW() WHERE id = $1", [id, name, acronym]);
};

// (one with organizations or sites is refused by their foreign keys)
export const deleteAccount = async (id: number): Promise<void> => {
	await pool.query("DELETE FROM platform.account WHERE id = $1", [id]);
};

// ── its users ────────────────────────────────────────────────
export const getAccountUsers = async (accountId: number): Promise<IAccountUser[]> => {
	const result = await readQuery(
		`SELECT m.account_id AS "accountId", u.id AS "userId", u.first_name AS "firstName", u.surname, u.login, u.email,
			m.role AS "roleInAccount", u.is_platform_admin AS "isPlatformAdmin",
			(SELECT count(*)::int FROM platform.org_member om WHERE om.account_id = m.account_id AND om.user_id = u.id) AS "numOrganizations",
			AGE(NOW(), u.last_seen_at) AS "lastSeenAtAge"
		FROM platform.account_member m JOIN platform.user u ON u.id = m.user_id
		WHERE m.account_id = $1 AND NOT u.is_service_account ORDER BY u.id`,
		[accountId]
	);
	return result.rows as IAccountUser[];
};

export const getAccountUser = async (accountId: number, userId: number) =>
	(
		await pool.query<{ role: AccountRole; email: string; firstName: string; surname: string; isPlatformAdmin: boolean }>(
			`SELECT m.role, u.email, u.first_name AS "firstName", u.surname, u.is_platform_admin AS "isPlatformAdmin"
			FROM platform.account_member m JOIN platform.user u ON u.id = m.user_id WHERE m.account_id = $1 AND m.user_id = $2`,
			[accountId, userId]
		)
	).rows[0];

// Users into an account: those the platform does not have are made. The role is only raised: nobody stops being its
// administrator by being added again
export const addUsersToAccount = async (accountId: number, users: CreateUserDto[], role: AccountRole): Promise<void> => {
	const emails = users.map((user) => user.email);
	const known = await pool.query<{ email: string }>(
		"SELECT lower(email) AS email FROM platform.user WHERE lower(email) = ANY(SELECT lower(unnest($1::text[])))",
		[emails]
	);
	const exists = new Set(known.rows.map((row) => row.email));
	const created = users.filter((user) => !exists.has(user.email.toLowerCase()));
	if (created.length) await createGlobalUsers(created);
	await pool.query(
		`INSERT INTO platform.account_member AS m (account_id, user_id, role)
		SELECT $1, id, $3 FROM platform.user
		WHERE lower(email) = ANY(SELECT lower(unnest($2::text[]))) AND NOT is_service_account
		ON CONFLICT (account_id, user_id) DO UPDATE SET role = EXCLUDED.role, updated = NOW() WHERE EXCLUDED.role = 'Admin'`,
		[accountId, emails, role]
	);
};

export const setRoleInAccount = async (accountId: number, userId: number, role: AccountRole): Promise<void> => {
	await pool.query("UPDATE platform.account_member SET role = $3, updated = NOW() WHERE account_id = $1 AND user_id = $2", [
		accountId,
		userId,
		role,
	]);
};

// Out of the account, and so of its organizations and groups. The user stays in the platform: it may be of others
export const removeUserFromAccount = async (accountId: number, userId: number): Promise<void> => {
	const user = await getAccountUser(accountId, userId);
	if (!user) return;
	const groups = await getAccountGroupsOfUser(accountId, userId);
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query("DELETE FROM platform.org_member WHERE account_id = $1 AND user_id = $2", [accountId, userId]);
		await client.query("DELETE FROM platform.account_member WHERE account_id = $1 AND user_id = $2", [accountId, userId]);
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	} finally {
		client.release();
	}
	// (its groups with their own function, which also takes its address out of their notifications)
	await removeMembersInGroupsArray(groups, [{ ...user, userId, groupId: 0, roleInGroup: "Viewer" } as IGroupMember]);
};
