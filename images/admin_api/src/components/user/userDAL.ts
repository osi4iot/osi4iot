import pool, { readQuery } from "../../config/dbconfig";
import IMessage from "../../interfaces/message.interface";
import { hashPassword } from "../../utils/helpers/password";
import { QueryResult } from "pg";
import CreateUserDto from "./interfaces/User.dto";
import IUser from "./interfaces/User.interface";
import IUserLoginData from "./interfaces/UserLoginData.inteface";
import IUserInOrg from "./interfaces/UserInOrg.interface";
import UserRegisterDto from "../Authentication/userRegister.dto";
import { sendUserRegistrationInvitationEmail } from "./userEmailFactory";
import { passwordGenerator } from "../../utils/passwordGenerator";
import UserProfileDto from "./interfaces/UserProfile.dto";
import CreateGlobalUserDto from "./interfaces/GlobalUser.dto";
import notify from "../../utils/sendEmail/notify";
import normalizeString from "../../utils/helpers/normalizeString";

export const getUserLoginDatadByEmailOrLogin = async (emailOrLogin: string): Promise<IUserLoginData> => {
	const response: QueryResult = await readQuery(
		`SELECT id, login, email, password_hash AS "passwordHash", is_disabled AS "isDisabled"
		FROM platform.user WHERE lower(email) = lower($1) OR lower(login) = lower($1)`,
		[emailOrLogin]
	);
	return response.rows[0] as IUserLoginData;
};

export const getUsersIdByEmailsArray = async (
	emailArray: string[]
): Promise<(Partial<IUser> | null)[]> => {
	const response: QueryResult = await readQuery(
		"SELECT id, name, login, email FROM platform.user WHERE lower(email) = ANY(SELECT lower(unnest($1::text[])))",
		[emailArray]
	);
	return response.rows as (Partial<IUser> | null)[];
};

export const getUserByProp = async (
	propName: string,
	propValue: string | number
): Promise<IUser> => {
	const response: QueryResult = await readQuery(
		`SELECT id, name, login, email, is_platform_admin as "isPlatformAdmin",
					is_disabled as "isDisabled", last_seen_at as "lastSeenAt",
					AGE(NOW(),last_seen_at) as "lastSeenAtAge"
					FROM platform.user WHERE ${propName} = $1`,
		[propValue]
	);
	return response.rows[0] as IUser;
};

// The users a user may choose from: all, for the administrator of the platform; for the others, those of the accounts they
// administer or have an organization of theirs in. (The lists leave out the service accounts: they are nobody's)
export const getGlobalUsers = async (user: { id: number; isPlatformAdmin?: boolean }): Promise<IUser[]> => {
	const query = `SELECT id, first_name as "firstName", surname, login, email,
					is_platform_admin as "isPlatformAdmin", is_disabled as "isDisabled", last_seen_at as "lastSeenAt",
					AGE(NOW(),last_seen_at) as "lastSeenAtAge"
					FROM platform.user WHERE NOT is_service_account AND ($1 OR id IN (
						SELECT m.user_id FROM platform.account_member m WHERE m.account_id IN (
							SELECT account_id FROM platform.account_member WHERE user_id = $2 AND role = 'Admin'
							UNION
							SELECT account_id FROM platform.org_member WHERE user_id = $2 AND role = 'Admin')))
					ORDER BY id ASC`;
	const result = await readQuery(query, [user.isPlatformAdmin === true, user.id]);
	return result.rows as IUser[];
};

export const getUserdByEmailOrLogin = async (
	emailOrLogin: string
): Promise<IUser> => {
	const response: QueryResult = await readQuery(
		`SELECT id, first_name as "firstName", surname, login, email,
		is_platform_admin as "isPlatformAdmin",
		is_disabled as "isDisabled", last_seen_at as "lastSeenAt",
		AGE(NOW(),last_seen_at) as "lastSeenAtAge", timezone
		FROM platform.user WHERE email = $1 OR login = $1`,
		[emailOrLogin]
	);
	return response.rows[0] as IUser;
};

// What the forms may leave out: the login and the password (the user changes them when it registers)
const completeUserData = (user: CreateUserDto): void => {
	if (!user.name) user.name = `${user.firstName} ${user.surname}`;
	if (!user.login) {
		const username = `${user.firstName}.${user.surname}`.replace(/ /g, ".").toLocaleLowerCase();
		user.login = normalizeString(username);
	}
	if (!user.password) user.password = normalizeString(passwordGenerator(10));
};

export interface IUserOptions {
	orgId?: number; // the organization it is added to, with its roleInOrg
	isPlatformAdmin?: boolean;
	isServiceAccount?: boolean;
}

// A new user, and its place in an organization: both or none
export const createUser = async (user: CreateUserDto, options: IUserOptions = {}): Promise<IMessage> => {
	completeUserData(user);
	const passwordHash = await hashPassword(user.password);
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		const created = await client.query<{ id: number }>(
			`INSERT INTO platform.user (login, email, name, first_name, surname, password_hash, nats_nkey,
				is_platform_admin, is_service_account)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			ON CONFLICT DO NOTHING RETURNING id`,
			[
				user.login,
				user.email,
				user.name,
				user.firstName ?? "",
				user.surname ?? "",
				passwordHash,
				user.natsNkey || null,
				options.isPlatformAdmin === true,
				options.isServiceAccount === true,
			]
		);
		if (created.rows.length === 0) {
			await client.query("ROLLBACK");
			return { message: "User already exists" };
		}
		const { id } = created.rows[0];
		if (options.orgId !== undefined) {
			await client.query("INSERT INTO platform.org_member (org_id, user_id, role) VALUES ($1, $2, $3)", [
				options.orgId,
				id,
				user.roleInOrg || "Viewer",
			]);
		}
		await client.query("COMMIT");
		return { id, message: "User created" };
	} catch (err) {
		await client.query("ROLLBACK");
		throw err;
	} finally {
		client.release();
	}
};

const createUsers = async (usersData: CreateUserDto[], orgId?: number): Promise<IMessage[]> => {
	const messages: IMessage[] = [];
	for (const user of usersData) messages.push(await createUser(user, { orgId }));
	const created = usersData.filter((_, index) => messages[index].message === "User created");
	if (created.length > 0) notify("The invitations of the new users were not sent", sendUserRegistrationInvitationEmail(created));
	return messages;
};

export const createOrganizationUsers = (orgId: number, usersData: CreateUserDto[]): Promise<IMessage[]> =>
	createUsers(usersData, orgId);

export const createGlobalUsers = (usersData: CreateUserDto[]): Promise<IMessage[]> => createUsers(usersData);

export const changeUserPassword = async (userId: number, newPassword: string): Promise<void> => {
	const passwordHash = await hashPassword(newPassword);
	await pool.query("UPDATE platform.user SET password_hash = $1, updated = NOW() WHERE id = $2", [passwordHash, userId]);
};

export const userHasBeenSeen = async (userId: number): Promise<void> => {
	await pool.query("UPDATE platform.user SET last_seen_at = NOW() WHERE id = $1", [userId]);
};

export const deleteGlobalUser = async (userId: number): Promise<void> => {
	await pool.query("DELETE FROM platform.user WHERE id = $1", [userId]);
};

export interface IPlatformStatistics {
	accounts: number;
	orgs: number;
	groups: number;
	users: number;
	activeUsers: number; // seen in the last 30 days
}

export const getPlatformStatistics = async (): Promise<IPlatformStatistics> => {
	const result = await readQuery(`SELECT
		(SELECT count(*)::int FROM platform.account) AS accounts,
		(SELECT count(*)::int FROM platform.org) AS orgs,
		(SELECT count(*)::int FROM platform.group) AS groups,
		(SELECT count(*)::int FROM platform.user WHERE NOT is_service_account) AS users,
		(SELECT count(*)::int FROM platform.user
			WHERE NOT is_service_account AND last_seen_at > NOW() - INTERVAL '30 days') AS "activeUsers"`);
	return result.rows[0] as IPlatformStatistics;
};

// Users that exist, added to an organization: with their id or their email
export const addExistingUsersToOrganization = async (orgId: number, usersData: CreateUserDto[]): Promise<IMessage[]> => {
	const messages: IMessage[] = [];
	for (const user of usersData) {
		const found = await pool.query<{ id: number }>("SELECT id FROM platform.user WHERE lower(email) = lower($1)", [user.email]);
		if (found.rows.length === 0) {
			messages.push({ orgId, message: "User not found" });
			continue;
		}
		const userId = found.rows[0].id;
		const added = await pool.query(
			"INSERT INTO platform.org_member (org_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING user_id",
			[orgId, userId, user.roleInOrg || "Viewer"]
		);
		const message = added.rows.length > 0 ? "User added to organization" : "User is already member of this organization";
		messages.push({ userId, orgId, message });
	}
	return messages;
};

export const changeUserRoleInOrganization = async (orgId: number, userId: number, role: string): Promise<void> => {
	await pool.query("UPDATE platform.org_member SET role = $1, updated = NOW() WHERE org_id = $2 AND user_id = $3", [
		role,
		orgId,
		userId,
	]);
};

// Out of the organization. The users stay in its account, until its administrator takes them out (accountDAL.ts)
export const removeUsersFromOrganization = async (orgId: number, userIds: number[]): Promise<void> => {
	await pool.query("DELETE FROM platform.org_member WHERE org_id = $1 AND user_id = ANY($2::bigint[])", [orgId, userIds]);
};

// (the administrators of its account too: the view org_admin)
export const isThisUserOrgAdmin = async (userId: number, orgId: number): Promise<boolean> => {
	const result = await readQuery("SELECT 1 FROM platform.org_admin WHERE user_id = $1 AND org_id = $2", [userId, orgId]);
	return result.rows.length !== 0;
};

export const isThisUserAdminOfSomeOrg = async (userId: number): Promise<boolean> => {
	// (that of an account, before it has any organization)
	const result = await readQuery(
		`SELECT 1 FROM platform.org_admin WHERE user_id = $1
		UNION ALL SELECT 1 FROM platform.account_member WHERE user_id = $1 AND role = 'Admin' LIMIT 1`,
		[userId]
	);
	return result.rows.length !== 0;
};

export const getOrganizationUsers = async (
	orgId: number
): Promise<IUserInOrg[]> => {
	const query = `SELECT platform.user.id as "userId", first_name AS "firstName", surname, login, email,
					platform.org_member.org_id as "orgId", role as "roleInOrg",
					last_seen_at as "lastSeenAt", AGE(NOW(),last_seen_at) as "lastSeenAtAge"
					FROM platform.user
					INNER JOIN platform.org_member ON platform.org_member.user_id = platform.user.id
					WHERE platform.org_member.org_id = $1 AND NOT is_service_account
					ORDER BY platform.user.id ASC`;
	const result = await readQuery(query, [orgId]);
	return result.rows as IUserInOrg[];
};

export const getOrganizationUsersForOrgIdsArray = async (
	orgIdsArray: number[]
): Promise<IUserInOrg[]> => {
	const query = `SELECT platform.user.id as "userId", first_name AS "firstName", surname, login, email,
					platform.org_member.org_id as "orgId", role as "roleInOrg",
					last_seen_at as "lastSeenAt", AGE(NOW(),last_seen_at) as "lastSeenAtAge"
					FROM platform.user
					INNER JOIN platform.org_member ON platform.org_member.user_id = platform.user.id
					WHERE platform.org_member.org_id = ANY($1::bigint[]) AND NOT is_service_account
					ORDER BY platform.user.id ASC, platform.org_member.org_id ASC`;
	const result = await readQuery(query, [orgIdsArray]);
	return result.rows as IUserInOrg[];
};

export const getOrganizationUsersWithPlatformAdmin = async (
	orgId: number
): Promise<IUserInOrg[]> => {
	const query = `SELECT platform.user.id as "userId", first_name AS "firstName", surname,  login, email,
					platform.org_member.org_id as "orgId", role as "roleInOrg", is_platform_admin as "isPlatformAdmin",
					is_disabled as "isDisabled", last_seen_at as "lastSeenAt",
					AGE(NOW(),last_seen_at) as "lastSeenAtAge"
					FROM platform.user
					INNER JOIN platform.org_member ON platform.org_member.user_id = platform.user.id
					WHERE platform.org_member.org_id = $1 AND NOT is_service_account
					ORDER BY platform.user.id ASC`;
	const result = await readQuery(query, [orgId]);
	return result.rows as IUserInOrg[];
};

export const getOrganizationUserWithPlatformAdminByProp = async (
	orgId: number,
	propName: string,
	propValue: string | number
): Promise<IUserInOrg> => {
	const query = `SELECT platform.user.id as "userId", first_name AS "firstName", surname, login,  email,
					platform.org_member.org_id as "orgId", role as "roleInOrg",  is_platform_admin as "isPlatformAdmin",
					last_seen_at as "lastSeenAt", AGE(NOW(),last_seen_at) as "lastSeenAtAge"
					FROM platform.user
					INNER JOIN platform.org_member ON platform.org_member.user_id = platform.user.id
					WHERE platform.org_member.org_id = $1 AND platform.user.${propName} = $2`;
	const result = await readQuery(query, [orgId, propValue]);
	return result.rows[0] as IUserInOrg;
};

export const getOrganizationUserByProp = async (
	orgId: number,
	propName: string,
	propValue: string | number
): Promise<IUserInOrg> => {
	const query = `SELECT platform.user.id as "userId", first_name AS "firstName", surname, login,  email,
					platform.org_member.org_id as "orgId", role as "roleInOrg",
					platform.user.is_platform_admin as "isPlatformAdmin",
					last_seen_at as "lastSeenAt", AGE(NOW(),last_seen_at) as "lastSeenAtAge"
					FROM platform.user
					INNER JOIN platform.org_member ON platform.org_member.user_id = platform.user.id
					WHERE platform.org_member.org_id = $1 AND platform.user.${propName} = $2 AND NOT is_service_account`;
	const result = await readQuery(query, [orgId, propValue]);
	return result.rows[0] as IUserInOrg;
};

export const getOrganizationUsersByEmailArray = async (
	orgId: number,
	emailsArray: string[]
): Promise<IUserInOrg[]> => {
	const query = `SELECT platform.user.id as "userId", first_name AS "firstName", surname, login, email,
	                platform.org_member.org_id as "orgId", role as "roleInOrg", is_disabled as "isDisabled",
					last_seen_at as "lastSeenAt", AGE(NOW(),last_seen_at) as "lastSeenAtAge"
					FROM platform.user
					INNER JOIN platform.org_member ON platform.org_member.user_id = platform.user.id
					WHERE platform.org_member.org_id = $1 AND platform.user.email =  ANY($2::varchar(190)[]) AND NOT is_service_account`;
	const result = await readQuery(query, [orgId, emailsArray]);
	return result.rows as IUserInOrg[];
};

export const updateOrganizationUser = async (
	userData: IUserInOrg | UserRegisterDto
) => {
	const name = `${userData.firstName} ${userData.surname}`;
	const query = `UPDATE platform.user
                	SET  name = $1, first_name = $2, surname = $3,  login = $4, email = $5
		       		WHERE id = $6`;
	await pool.query(query, [
		name,
		userData.firstName,
		userData.surname,
		userData.login,
		userData.email,
		userData.userId,
	]);
};

export const updateGlobalUser = async (userData: IUser) => {
	const name = `${userData.firstName} ${userData.surname}`;
	const query = `UPDATE platform.user
                	SET  name = $1, first_name = $2, surname = $3, login = $4, email = $5, is_platform_admin = $6
		       		WHERE id = $7`;
	await pool.query(query, [
		name,
		userData.firstName,
		userData.surname,
		userData.login,
		userData.email,
		userData.isPlatformAdmin,
		userData.id,
	]);
};

// The user's default time zone (IANA name; "": the browser's).
export const updateUserTimezoneById = async (userId: number, timezone: string): Promise<void> => {
	await pool.query(`UPDATE platform.user SET timezone = $1 WHERE id = $2`, [timezone, userId]);
};

export const updateUserProfileById = async (userData: CreateUserDto) => {
	const name = `${userData.firstName} ${userData.surname}`;
	const query = `UPDATE platform.user
                	SET  name = $1, first_name = $2, surname = $3, login = $4, email = $5
		       		WHERE id = $6`;
	await pool.query(query, [
		name,
		userData.firstName,
		userData.surname,
		userData.login,
		userData.email,
		userData.id,
	]);
};

// Whether the users can be created: nobody else has the login or the email of any of them (one with both is that user)
export const isUsersDataCorrect = async (usersInputData: (CreateUserDto | CreateGlobalUserDto)[]): Promise<boolean> => {
	for (const user of usersInputData) {
		user.name = `${user.firstName} ${user.surname}`;
		if (!user.login) continue;
		const others = await pool.query(
			"SELECT 1 FROM platform.user WHERE (lower(login) = lower($1)) <> (lower(email) = lower($2)) LIMIT 1",
			[user.login, user.email]
		);
		if (others.rows.length > 0) return false;
	}
	return true;
};

export const isUserProfileDataCorrect = async (userProfileData: UserProfileDto): Promise<boolean> => {
	const others = await pool.query(
		"SELECT 1 FROM platform.user WHERE (lower(login) = lower($1) OR lower(email) = lower($2)) AND id <> $3 LIMIT 1",
		[userProfileData.login, userProfileData.email, userProfileData.userId]
	);
	return others.rows.length === 0;
};
