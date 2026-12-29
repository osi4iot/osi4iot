import type { Id } from "../../types/id";
import { followMainBuilding } from "../place/placeDAL";
import pool, { readQuery } from "../../config/dbconfig";
import CreateOrganizationDto from "./interfaces/organization.dto";
import IOrganization, { IOrganizationWichTheLoggedUserIsUser } from "./interfaces/organization.interface";
import CreateUserDto from "../user/interfaces/User.dto";
import { addExistingUsersToOrganization, createOrganizationUsers, getUsersIdByEmailsArray } from "../user/userDAL";
import IUser from "../user/interfaces/User.interface";
import { addMembersToGroup, getDefaultOrgGroup, udpateRoleMemberInGroup } from "../group/groupDAL";
import CreateGroupMemberDto from "../group/interfaces/groupMember.dto";
import { RoleInGroupOption } from "../group/interfaces/RoleInGroupOptions";
import IMessage from "../../interfaces/message.interface";
import IUserInOrg from "../user/interfaces/UserInOrg.interface";
import IGroupMember from "../group/interfaces/GroupMember.interface";
import natsClient from "../../config/natsConfig";
import { llmProvidersOfOrgs, setOrgLlmModels } from "../provider/llmProvider";

// llmModels: the models that its account gives it, in the order of the first one that a node takes
const COLUMNS = `platform.org.id, platform.org.account_id AS "accountId", platform.org.name,
	platform.org.acronym, platform.org.role,
	platform.building.city, platform.building.country,
	building_id AS "buildingId", org_hash AS "orgHash",
	nats_access_control AS "natsAccessControl",
	llm_enabled AS "llmEnabled",
	(SELECT COALESCE(json_agg(json_build_object('providerId', m.provider_id, 'model', m.model) ORDER BY m.position), '[]'::json)
		FROM platform.org_llm_model m WHERE m.org_id = platform.org.id) AS "llmModels",
	llm_monthly_token_limit::float8 AS "llmMonthlyTokenLimit",
	llm_token_warning_percent AS "llmTokenWarningPercent",
	geo_providers AS "geoProviders",
	gpu_usage_enabled AS "gpuUsageEnabled",
	rag_enabled AS "ragEnabled",
	telegram_enabled AS "telegramEnabled"`;
const SECRETS = `, hashed_telegram_bot_token AS "hashedTelegramBotToken",
	hashed_telegram_webhook_secret_token AS "hashedTelegramWebhookSecretToken"`;
const FROM = `FROM platform.org LEFT JOIN platform.building ON platform.org.building_id = platform.building.id`;

// The names of the organizations are of their account
export const exitsOrganizationWithName = async (orgName: string, accountId: Id): Promise<boolean> => {
	const result = await pool.query(
		"SELECT 1 FROM platform.org WHERE name = $1 AND account_id = $2",
		[orgName, accountId]
	);
	return result.rows.length !== 0;
};

export const exitsOrganizationWithAcronym = async (orgAcronym: string, accountId: Id): Promise<boolean> => {
	const result = await pool.query(
		"SELECT 1 FROM platform.org WHERE acronym = $1 AND account_id = $2",
		[orgAcronym, accountId]
	);
	return result.rows.length !== 0;
};

export const updateOrganizationByProp = async (
	propName: string,
	propValue: string | number,
	orgData: Partial<CreateOrganizationDto>,
	action = "update"
): Promise<void> => {
	const result = await pool.query(
		`UPDATE platform.org SET name = $1, acronym = $2, role = $3, building_id = $4, nats_access_control = $5, llm_enabled = $6,
			gpu_usage_enabled = $7, telegram_enabled = $8,
			hashed_telegram_bot_token = COALESCE($9, ''), hashed_telegram_webhook_secret_token = COALESCE($10, ''),
			rag_enabled = $11, org_hash = COALESCE($13, org_hash),
			fem_monthly_cpu_seconds = COALESCE($14, fem_monthly_cpu_seconds), fem_max_running_org = COALESCE($15, fem_max_running_org),
			fem_max_running_group = COALESCE($16, fem_max_running_group), fem_pool = COALESCE($17, fem_pool),
			geo_providers = COALESCE($18, geo_providers),
			-- (another limit is told again when it is crossed)
			llm_token_notified = CASE WHEN COALESCE($19, llm_monthly_token_limit) = llm_monthly_token_limit
				AND COALESCE($20, llm_token_warning_percent) = llm_token_warning_percent THEN llm_token_notified ELSE '' END,
			llm_monthly_token_limit = COALESCE($19, llm_monthly_token_limit),
			llm_token_warning_percent = COALESCE($20, llm_token_warning_percent)
		WHERE platform.org.${propName} = $12 RETURNING *;`,
		[
			orgData.name,
			orgData.acronym,
			orgData.role,
			orgData.buildingId,
			orgData.natsAccessControl,
			orgData.llmEnabled,
			orgData.gpuUsageEnabled,
			orgData.telegramEnabled,
			orgData.hashedTelegramBotToken,
			orgData.hashedTelegramWebhookSecretToken,
			orgData.ragEnabled === true,
			propValue,
			// the hash of the organization (names of its NATS KV stores and queues, auth_callout): written when it is
			// created, never changed by an update (a client cannot send another one)
			action === "create" && orgData.orgHash ? orgData.orgHash : null,
			orgData.femMonthlyCpuSeconds ?? null,
			orgData.femMaxRunningOrg ?? null,
			orgData.femMaxRunningGroup ?? null,
			orgData.femPool ?? null,
			orgData.geoProviders ? Array.from(new Set(orgData.geoProviders)) : null,
			orgData.llmMonthlyTokenLimit ?? null,
			orgData.llmTokenWarningPercent ?? null,
		]
	);
	const orgId = result.rows[0].id as Id;
	if (orgData.llmModels) await setOrgLlmModels(orgId, orgData.llmModels);
	await followMainBuilding(orgId);
	if (action === "create") {
		await natsClient.jsPublish("org", "create", orgId);
	} else if (action === "update") {
		await natsClient.jsPublish("org", "update", orgId);
	}
};

// A new organization of an account, with its main site, if it has any. The rest of its data:
// updateOrganizationByProp
type NewOrganization = Pick<CreateOrganizationDto, "name" | "acronym" | "role" | "orgHash"> & { buildingId: Id | null };

export const insertOrganization = async (accountId: Id, orgData: NewOrganization): Promise<Id> => {
	const result = await pool.query<{ id: Id }>(
		`INSERT INTO platform.org (account_id, name, acronym, role, building_id, org_hash)
		VALUES ($6, $1, $2, $3, $5, $4) RETURNING id`,
		[orgData.name, orgData.acronym, orgData.role, orgData.orgHash, orgData.buildingId, accountId]
	);
	return result.rows[0].id;
};

export const deleteOrganizationById = async (orgId: Id): Promise<void> => {
	await pool.query("DELETE FROM platform.org WHERE id = $1", [orgId]);
};

export const updateOrganizationHashById = async (orgId: Id, newOrgHash: string): Promise<void> => {
	const query = `UPDATE platform.org SET org_hash = $1 WHERE id = $2;`;
	const queryArray = [newOrgHash, orgId];
	await pool.query(query, queryArray);
	await natsClient.jsPublish("org", "update", orgId);
};

export const getOrganizations = async (): Promise<IOrganization[]> => {
	const query = `SELECT ${COLUMNS} ${FROM}
					ORDER BY platform.org.id ASC;`;
	const result = await readQuery(query);
	return result.rows as IOrganization[];
};

export const getOrganizationsFullInfo = async (): Promise<IOrganization[]> => {
	const query = `SELECT ${COLUMNS}${SECRETS} ${FROM}
					ORDER BY platform.org.id ASC;`;
	const result = await readQuery(query);
	return result.rows as IOrganization[];
};

export const getOrganizationsOfAccounts = async (accountIds: Id[]): Promise<IOrganization[]> => {
	const result = await pool.query<{ id: Id }>("SELECT id FROM platform.org WHERE account_id = ANY($1::uuid[])", [accountIds]);
	return getOrganizationsWithIdsArray(result.rows.map((row) => row.id));
};

// With what pipelines needs of its LLM providers, their encrypted keys included: only for its service account
export const withLlmProviders = async (organizations: IOrganization[]): Promise<IOrganization[]> => {
	const providers = await llmProvidersOfOrgs(organizations.map((org) => org.id));
	return organizations.map((org) => ({ ...org, llmProviders: org.llmEnabled ? providers.get(org.id) : [] }));
};

export const getOrganizationsWithIdsArray = async (orgIdsArray: Id[]): Promise<IOrganization[]> => {
	const query = `SELECT ${COLUMNS} ${FROM}
					WHERE platform.org.id = ANY($1::uuid[])
					ORDER BY platform.org.id ASC;`;
	const result = await readQuery(query, [orgIdsArray]);
	return result.rows as IOrganization[];
};

export const getNumOrganizations = async (): Promise<number> => {
	const query = `SELECT COUNT(*) FROM platform.org;`;
	const result = await readQuery(query);
	return parseInt(result.rows[0].count, 10);
};

export const getOrganizationByProp = async (propName: string, propValue: string | number): Promise<IOrganization> => {
	const query = `SELECT ${COLUMNS} ${FROM}
					WHERE platform.org.${propName} = $1;`;
	const result = await readQuery(query, [propValue]);
	return result.rows[0] as IOrganization;
};

export const getOrganizationFullInfoByProp = async (
	propName: string,
	propValue: string | number
): Promise<IOrganization> => {
	const query = `SELECT ${COLUMNS}${SECRETS} ${FROM}
					WHERE platform.org.${propName} = $1;`;
	const result = await readQuery(query, [propValue]);
	return result.rows[0] as IOrganization;
};

export const addUsersToOrganizationAndMembersToDefaultOrgGroup = async (
	orgId: Id,
	orgUsersArray: CreateUserDto[]
): Promise<IMessage[]> => {
	const msg_users = await addExistingUsersToOrganization(orgId, orgUsersArray);
	const usersAddedToOrg: CreateUserDto[] = [];
	msg_users.forEach((msg, index) => {
		const orgUser = orgUsersArray[index];
		if (msg.message === "User added to organization") usersAddedToOrg.push(orgUser);
	});
	await addOrgUsersToDefaultOrgGroup(orgId, usersAddedToOrg);
	return msg_users;
};

export const addAdminToOrganization = async (orgId: Id, orgAdminArray: CreateUserDto[]): Promise<Id[]> => {
	orgAdminArray.forEach((user) => (user.roleInOrg = "Admin"));
	const adminIdArray: Id[] = [];
	orgAdminArray.forEach(() => adminIdArray.push(null));
	const usersIdArray = await getUsersIdByEmailsArray(orgAdminArray.map((user) => user.email));
	const emailsArray = usersIdArray.map((user) => user.email);
	const existingUserArray = orgAdminArray.filter((user) => emailsArray.indexOf(user.email) !== -1);
	const nonExistingUserArray = orgAdminArray.filter((user) => emailsArray.indexOf(user.email) === -1);
	if (nonExistingUserArray.length !== 0) {
		const msg_users = await createOrganizationUsers(orgId, nonExistingUserArray);
		orgAdminArray.forEach((user, index) => {
			for (let i = 0; i < nonExistingUserArray.length; i++) {
				if (nonExistingUserArray[i].email === user.email) adminIdArray[index] = msg_users[i].id;
			}
		});
	}

	if (existingUserArray.length !== 0) {
		const msg_users = await addExistingUsersToOrganization(orgId, existingUserArray);
		orgAdminArray.forEach((user, index) => {
			for (let i = 0; i < existingUserArray.length; i++) {
				if (existingUserArray[i].email === user.email) adminIdArray[index] = msg_users[i].userId;
			}
		});
	}
	return adminIdArray;
};

export const getOrganizationAdmin = async (orgId: Id): Promise<Partial<IUser>[]> => {
	const query = `SELECT platform.user.id, name, login, email
					FROM platform.user
					INNER JOIN platform.org_member ON platform.org_member.user_id = platform.user.id
					WHERE platform.org_member.org_id = $1 AND platform.org_member.role = $2`;
	const result = await readQuery(query, [orgId, "Admin"]);
	return result.rows as Partial<IUser>[];
};

export const getOrganizationsManagedByUserId = async (userId: Id): Promise<IOrganization[]> => {
	const query = `SELECT ${COLUMNS} ${FROM}
					INNER JOIN platform.org_admin ON platform.org.id = platform.org_admin.org_id
					WHERE platform.org_admin.user_id = $1
					ORDER BY platform.org.id ASC`;
	const result = await readQuery(query, [userId]);
	return result.rows as IOrganization[];
};

export interface ISessionOrganization {
	id: Id;
	name: string;
	acronym: string;
	isMain: boolean;
	accountId: Id;
	accountName: string;
}

// Where the user may work: the organizations it administers and those of the groups it is a member of (all of them for
// the administrator of the platform), with only what is needed to choose one
export const getSessionOrganizations = async (user: { id: Id; isPlatformAdmin?: boolean }): Promise<ISessionOrganization[]> => {
	const result = await readQuery(
		`SELECT o.id, o.name, o.acronym, o.role = 'Main' AS "isMain", a.id AS "accountId", a.name AS "accountName"
		FROM platform.org o JOIN platform.account a ON a.id = o.account_id
		WHERE $1::boolean
			OR EXISTS (SELECT 1 FROM platform.org_admin oa WHERE oa.org_id = o.id AND oa.user_id = $2)
			OR EXISTS (SELECT 1 FROM platform.group_member m JOIN platform.group g ON g.id = m.group_id WHERE g.org_id = o.id AND m.user_id = $2)
		ORDER BY a.name, o.name, o.id`,
		[user.isPlatformAdmin === true, user.id]
	);
	return result.rows as ISessionOrganization[];
};

export const organizationsWhichTheLoggedUserIsUser = async (
	userId: Id
): Promise<IOrganizationWichTheLoggedUserIsUser[]> => {
	const query = `SELECT ${COLUMNS} ${FROM}
					INNER JOIN platform.org_member ON platform.org.id = platform.org_member.org_id
					WHERE platform.org_member.user_id = $1
					ORDER BY platform.org.id ASC`;
	const result = await readQuery(query, [userId]);
	return result.rows as IOrganizationWichTheLoggedUserIsUser[];
};

export const addOrgUsersToDefaultOrgGroup = async (
	orgId: Id,
	usersAddedToOrg: CreateUserDto[]
): Promise<IMessage> => {
	const group = await getDefaultOrgGroup(orgId);
	const groupMembersArray: CreateGroupMemberDto[] = [];
	usersAddedToOrg.forEach((user) => {
		const groupMember = {
			userId: user.id,
			firstName: user.firstName,
			surname: user.surname,
			email: user.email,
			roleInGroup: user.roleInOrg as RoleInGroupOption,
		};
		groupMembersArray.push(groupMember);
	});
	const message = await addMembersToGroup(group, groupMembersArray);
	return message;
};

export const updateOrgUserRoleInDefaultOrgGroup = async (
	orgId: Id,
	user: IUserInOrg,
	newRoleInOrg: string
): Promise<IMessage> => {
	const group = await getDefaultOrgGroup(orgId);
	const groupMembersArray: CreateGroupMemberDto[] = [
		{
			userId: user.userId,
			firstName: user.firstName,
			surname: user.surname,
			email: user.email,
			roleInGroup: newRoleInOrg as RoleInGroupOption,
		},
	];

	const existentGroupMemberArray: IGroupMember[] = [
		{
			groupId: group.id,
			userId: user.userId,
			firstName: user.firstName,
			surname: user.surname,
			email: user.email,
			roleInGroup: user.roleInOrg as RoleInGroupOption,
		},
	];

	const message = await udpateRoleMemberInGroup(group, groupMembersArray, existentGroupMemberArray);
	return message;
};