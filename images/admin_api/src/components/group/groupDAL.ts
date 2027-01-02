import { newGroupUid } from "../../utils/uid";
import type { Id } from "../../types/id";
import notify from "../../utils/sendEmail/notify";
import { randomUUID } from "crypto";
import { deleteAssetStatesOfGroup, moveAssetStatesOfGroup } from "../asset/assetStateDAL";
import { deleteHistoryOfGroup } from "../../utils/eventHistory/eventHistory";
import { canonicalTimeZone } from "../../utils/validators/isTimeZone";
import { logger } from "../../config/winston";
import crypto from "crypto";
import pool, { readQuery } from "../../config/dbconfig";
import { getOrganizationByProp } from "../organization/organizationDAL";
import CreateGroupDto from "./interfaces/group.dto";
import IGroup from "./interfaces/Group.interface";
import {
	sendChangeGroupDataInformationEmail,
	sendGroupAdminInvitationEmail,
	sendGroupMemberInvitationEmail,
	sendRemoveGroupInformationEmail,
	sendRoleInGroupChangeInformationEmail,
} from "./groupEmailFactory";
import { isThisUserOrgAdmin } from "../user/userDAL";
import IGroupMember from "./interfaces/GroupMember.interface";
import CreateGroupMemberDto from "./interfaces/groupMember.dto";
import IMessage from "../../interfaces/message.interface";
import { RoleInGroupOption } from "./interfaces/RoleInGroupOptions";
import UpdateGroupDto from "./interfaces/group_update.dto";
import INotificationChannel, { IEmailChannelSettings, ITelegramChannelSettings } from "./interfaces/NotificationChannel";
import IMembershipInGroups from "./interfaces/MembershipInGroups.interface";
import { findGroupBounds, findGroupGeojsonData } from "../../utils/geolocation.ts/geolocation";
import { derivePlaces, locationOfGroup, setGroupPlaces } from "../place/placeDAL";
import { getBuildingByOrgId, getFloorByOrgIdAndFloorNumber } from "../building/buildingDAL";
import process_env from "../../config/api_config";
import timescaledb_pool from "../../config/timescaledb_config";
import { updateGroupAssetsLocation } from "../asset/assetDAL";
import { nanoid } from "nanoid";
import { passwordGenerator } from "../../utils/passwordGenerator";
import natsClient from "../../config/natsConfig";

export const defaultOrgGroupName = (orgName: string, orgAcronym: string): string => {
	let groupName = `${orgName} general`;
	if (groupName.length > 50) groupName = `${orgAcronym.replace(/"/g, "").toUpperCase()} general`;
	return groupName;
};

export const createGroup = async (
	orgId: Id,
	groupInput: CreateGroupDto,
	orgName: string,
	isOrgDefaultGroup = false,
	isMainOrgDefaultGroup = false
): Promise<IGroup> => {
	const groupUid = newGroupUid();
	if (!groupInput.telegramInvitationLink) groupInput.telegramInvitationLink = "";
	if (!groupInput.telegramChatId) groupInput.telegramChatId = "";
	if (!groupInput.email) groupInput.email = `${groupInput.acronym}@test.com`;
	const telegramInvitationLink = groupInput.telegramInvitationLink;
	const telegramChatId = groupInput.telegramChatId;
	const floorNumber = groupInput.floorNumber ?? 0;
	const featureIndex = groupInput.featureIndex ?? 0;
	const floorData = await getFloorByOrgIdAndFloorNumber(orgId, floorNumber);
	let outerBounds: number[][];
	if (floorData) {
		const geoJsonData = findGroupGeojsonData(floorData, featureIndex);
		outerBounds = findGroupBounds(geoJsonData, floorData);
	} else {
		const building = await getBuildingByOrgId(orgId);
		if (building) {
			outerBounds = building.outerBounds;
		} else {
			outerBounds = [
				[0, 0],
				[0, 0],
			];
		}
	}
	const emailChannel = await insertNotificationChannel(
		orgId,
		`${groupInput.acronym}_email_NC`,
		"email",
		{ addresses: groupInput.groupAdminDataArray.map((admin) => admin.email).join(";") },
		isMainOrgDefaultGroup
	);
	const telegramChannel = await insertNotificationChannel(
		orgId,
		`${groupInput.acronym}_telegram_NC`,
		"telegram",
		{ bottoken: process_env.TELEGRAM_BOTTOKEN, chatid: telegramChatId },
		isMainOrgDefaultGroup
	);
	const emailNotificationChannelId = emailChannel.id;
	const telegramNotificationChannelId = telegramChannel.id;

	const natsAccessControl = groupInput.natsAccessControl ?? "Pub & Sub";
	const mqttSalt = nanoid(16).replace(/-/g, "x").replace(/_/g, "X");
	const password = passwordGenerator(20);
	const iterations = 10000;
	const mqttPassword = crypto.pbkdf2Sync(password, mqttSalt, iterations, 50, "sha256").toString("hex");

	const llmEnabled = groupInput.llmEnabled;
	const gpuUsageEnabled = groupInput.gpuUsageEnabled;
	const ragEnabled = groupInput.ragEnabled === true;
	const cfdEnabled = groupInput.cfdEnabled === true;
	const chatAttachmentsEnabled = groupInput.chatAttachmentsEnabled === true;
	const timezone = canonicalTimeZone(groupInput.timezone ?? "") ?? "";
	const isAdminGroup = isMainOrgDefaultGroup;

	const group: IGroup = {
		orgId,
		name: groupInput.name,
		acronym: groupInput.acronym,
		groupUid,
		telegramInvitationLink,
		telegramChatId,
		emailNotificationChannelId,
		telegramNotificationChannelId,
		isOrgDefaultGroup,
		isAdminGroup,
		floorNumber,
		featureIndex,
		outerBounds,
		natsAccessControl,
		mqttPassword,
		mqttSalt,
		llmEnabled,
		gpuUsageEnabled,
		ragEnabled,
		cfdEnabled,
		chatAttachmentsEnabled,
		timezone,
	};

	await createView(groupUid);
	const groupResponse = await insertGroup(group);
	group.id = groupResponse.id;
	groupInput.groupAdminDataArray.forEach((admin) => (admin.roleInGroup = "Admin"));
	await insertGroupMembers(group.id, groupInput.groupAdminDataArray as CreateGroupMemberDto[]);
	if (!isMainOrgDefaultGroup) {
		await natsClient.jsPublish("group", "create", group.id);
	}
	// its places, or the one of its floor and feature
	if (groupInput.groupPlaces) {
		await setGroupPlaces(group.id, groupInput.groupPlaces, true);
		Object.assign(group, await locationOfGroup(group.id));
	} else await derivePlaces(group.id);
	notify("The administrators of the group were not told", sendGroupAdminInvitationEmail(orgName, group, groupInput.groupAdminDataArray));
	return group;
};

export const updateGroup = async (newGroupData: UpdateGroupDto, existentGroup: IGroup): Promise<void> => {
	if (newGroupData.acronym) newGroupData.acronym = newGroupData.acronym.replace(/ /g, "_").toUpperCase();
	const groupData: IGroup = { ...existentGroup, ...newGroupData };
	const { floorNumber, featureIndex } = groupData;
	const moved = floorNumber !== existentGroup.floorNumber || featureIndex !== existentGroup.featureIndex;
	let geoJsonDataString = "{}";
	if (moved) {
		const floorData = await getFloorByOrgIdAndFloorNumber(groupData.orgId, floorNumber);
		geoJsonDataString = findGroupGeojsonData(floorData, featureIndex);
		if (geoJsonDataString !== "{}") groupData.outerBounds = findGroupBounds(geoJsonDataString, floorData);
	}
	await updateGroupById(groupData);
	await natsClient.jsPublish("group", "update", existentGroup.id);
	// (with the floor and feature of a group: its places, PUT /group_places, do not move its assets)
	if (geoJsonDataString !== "{}") {
		await updateGroupAssetsLocation(geoJsonDataString, groupData);
		await derivePlaces(existentGroup.id);
	}
	let hasGroupChange = false;
	if (groupData.name && groupData.name !== existentGroup.name) hasGroupChange = true;

	if (groupData.acronym && groupData.acronym !== existentGroup.acronym) {
		const emailNotifChannelName = `${groupData.acronym}_email_NC`;
		await updateNotificationChannelName(groupData.emailNotificationChannelId, emailNotifChannelName);

		const telegramNotifChannelName = `${groupData.acronym}_telegram_NC`;
		await updateNotificationChannelName(groupData.telegramNotificationChannelId, telegramNotifChannelName);
		hasGroupChange = true;
	}

	if (groupData.telegramChatId && groupData.telegramChatId !== existentGroup.telegramChatId) {
		const { bottoken } = (await getNotificationChannelSettings(
			groupData.telegramNotificationChannelId
		)) as ITelegramChannelSettings;
		await updateNotificationChannelSettings(groupData.telegramNotificationChannelId, {
			bottoken,
			chatid: groupData.telegramChatId,
		});
		hasGroupChange = true;
	}
	if (hasGroupChange) notify("The members of the group were not told", sendChangeGroupDataInformationEmail(groupData, existentGroup.name));
};

const GROUP_COLUMNS = `platform.group.id, platform.group.org_id AS "orgId", platform.group.account_id AS "accountId",
	name, acronym, group_uid AS "groupUid",
	telegram_invitation_link AS "telegramInvitationLink",
	telegram_chatid AS "telegramChatId",
	email_notification_channel_id AS "emailNotificationChannelId",
	telegram_notification_channel_id AS "telegramNotificationChannelId",
	is_org_default_group AS "isOrgDefaultGroup",
	is_admin_group AS "isAdminGroup",
	floor_number AS "floorNumber",
	feature_index AS "featureIndex",
	outer_bounds AS "outerBounds",
	nats_access_control AS "natsAccessControl",
	llm_enabled AS "llmEnabled",
	gpu_usage_enabled AS "gpuUsageEnabled",
	rag_enabled AS "ragEnabled",
	cfd_enabled AS "cfdEnabled",
	chat_attachments_enabled AS "chatAttachmentsEnabled",
	timezone,
	platform.group.created, platform.group.updated`;

const selectGroups = async (rest: string, values: unknown[] = []): Promise<IGroup[]> => {
	const result = await readQuery(`SELECT ${GROUP_COLUMNS} FROM platform.group ${rest} ORDER BY platform.group.id ASC`, values);
	return result.rows as IGroup[];
};

export const getAllGroups = (): Promise<IGroup[]> => selectGroups("");

export const getNumGroups = async (): Promise<number> => {
	const result = await readQuery("SELECT COUNT(*) FROM platform.group");
	return parseInt(result.rows[0].count, 10);
};

// The groups the user administers or edits, with its role in each (roleInGroup: "Admin" or "Editor")
export const getGroupsManagedByUserId = (userId: Id): Promise<IGroup[]> => groupsOfUserWithRole(userId, ["Editor", "Admin"]);

// The groups the user is a member of, whatever its role (roleInGroup: "Admin", "Editor" or "Viewer"): what the map
// and the viewer show it; what it may change is checked route by route (groupRoleAuth)
export const getGroupsOfMemberByUserId = (userId: Id): Promise<IGroup[]> =>
	groupsOfUserWithRole(userId, ["Viewer", "Editor", "Admin"]);

const groupsOfUserWithRole = async (userId: Id, roles: RoleInGroupOption[]): Promise<IGroup[]> => {
	const result = await readQuery(
		`SELECT ${GROUP_COLUMNS}, platform.group_member.role AS "roleInGroup"
		FROM platform.group INNER JOIN platform.group_member ON platform.group_member.group_id = platform.group.id
		WHERE platform.group_member.user_id = $1 AND platform.group_member.role = ANY($2::text[])
		ORDER BY platform.group.id ASC`,
		[userId, roles]
	);
	return result.rows as IGroup[];
};

export const getOrgsIdArrayForGroupsManagedByUserId = async (userId: Id): Promise<{ orgId: Id }[]> => {
	const result = await readQuery(
		`SELECT DISTINCT platform.group.org_id AS "orgId"
		FROM platform.group INNER JOIN platform.group_member ON platform.group_member.group_id = platform.group.id
		WHERE platform.group_member.user_id = $1 AND platform.group_member.role = 'Admin'
		ORDER BY platform.group.org_id ASC`,
		[userId]
	);
	return result.rows as { orgId: Id }[];
};

export const groupsWhichTheLoggedUserIsMember = async (userId: Id): Promise<IMembershipInGroups[]> => {
	const result = await readQuery(
		`SELECT platform.group.id AS "groupId", platform.group.org_id AS "orgId", name, acronym,
			telegram_invitation_link AS "telegramInvitationLink", telegram_chatid AS "telegramChatId",
			platform.group_member.role AS "roleInGroup"
		FROM platform.group INNER JOIN platform.group_member ON platform.group_member.group_id = platform.group.id
		WHERE platform.group_member.user_id = $1
		ORDER BY platform.group.id ASC`,
		[userId]
	);
	return result.rows as IMembershipInGroups[];
};

export const getGroupsOfOrgIdWhereUserIdIsMember = (orgId: Id, userId: Id): Promise<IGroup[]> =>
	selectGroups("WHERE org_id = $1 AND id IN (SELECT group_id FROM platform.group_member WHERE user_id = $2)", [orgId, userId]);

export const getGroupsWhereUserIdIsMember = (userId: Id): Promise<IGroup[]> =>
	selectGroups("WHERE id IN (SELECT group_id FROM platform.group_member WHERE user_id = $1)", [userId]);

export const getAccountGroupsOfUser = (accountId: Id, userId: Id): Promise<IGroup[]> =>
	selectGroups("WHERE account_id = $1 AND id IN (SELECT group_id FROM platform.group_member WHERE user_id = $2)", [accountId, userId]);

export const getNumGroupsManagedByUserId = async (userId: Id): Promise<number> => {
	const result = await readQuery("SELECT COUNT(*) FROM platform.group_member WHERE user_id = $1 AND role = 'Admin'", [userId]);
	return parseInt(result.rows[0].count, 10);
};

export const getAllGroupsInOrganization = (orgId: Id): Promise<IGroup[]> => selectGroups("WHERE org_id = $1", [orgId]);

export const getAllGroupsInOrgArray = (orgIdsArray: Id[]): Promise<IGroup[]> =>
	selectGroups("WHERE org_id = ANY($1::uuid[])", [orgIdsArray]);

export const getGroupByProp = async (propName: string, propValue: string | number): Promise<IGroup> =>
	(await selectGroups(`WHERE platform.group.${propName} = $1`, [propValue]))[0];

// (the names of the groups are of their account)
export const existsGroupWithName = async (name: string, accountId: Id): Promise<boolean> =>
	(await pool.query("SELECT 1 FROM platform.group WHERE name = $1 AND account_id = $2", [name, accountId])).rows.length !== 0;

// (of that organization: its administrator may name any other group in the path. The names are only unique in an account)
export const getGroupOfOrgByProp = async (orgId: Id, propName: string, propValue: string | number): Promise<IGroup> =>
	(await selectGroups(`WHERE platform.group.org_id = $1 AND platform.group.${propName} = $2`, [orgId, propValue]))[0];

export const getFullGroupDataById = async (groupId: Id): Promise<IGroup> => {
	const result = await readQuery(
		`SELECT ${GROUP_COLUMNS}, mqtt_password AS "mqttPassword", mqtt_salt AS "mqttSalt" FROM platform.group WHERE id = $1`,
		[groupId]
	);
	return result.rows[0] as IGroup;
};

// (in the primary: it is asked for just after it is made, with a new organization)
export const getDefaultOrgGroup = async (orgId: Id): Promise<IGroup> => {
	const result = await pool.query(`SELECT ${GROUP_COLUMNS} FROM platform.group WHERE org_id = $1 AND is_org_default_group`, [
		orgId,
	]);
	return result.rows[0] as IGroup;
};

export const insertGroup = async (group: IGroup): Promise<IGroup> => {
	const response = await pool.query(
		`INSERT INTO platform.group (org_id, name, acronym, group_uid,
					telegram_invitation_link, telegram_chatid,
					email_notification_channel_id,
					telegram_notification_channel_id, is_org_default_group, is_admin_group,
					floor_number, feature_index, outer_bounds,  nats_access_control,
					mqtt_password, mqtt_salt, llm_enabled, gpu_usage_enabled, rag_enabled,
					timezone, chat_attachments_enabled, cfd_enabled, created, updated)
					VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
						    $14, $15, $16, $17, $18, $19, $20, $21, $22, NOW(), NOW())
					RETURNING *`,
		[
			group.orgId,
			group.name,
			group.acronym,
			group.groupUid,
			group.telegramInvitationLink,
			group.telegramChatId,
			group.emailNotificationChannelId,
			group.telegramNotificationChannelId,
			group.isOrgDefaultGroup,
			group.isAdminGroup,
			group.floorNumber,
			group.featureIndex,
			group.outerBounds,
			group.natsAccessControl,
			group.mqttPassword,
			group.mqttSalt,
			group.llmEnabled,
			group.gpuUsageEnabled,
			group.ragEnabled === true,
			canonicalTimeZone(group.timezone ?? "") ?? "",
			group.chatAttachmentsEnabled === true,
			group.cfdEnabled === true,
		]
	);
	return response.rows[0] as IGroup;
};

export const updateGroupById = async (group: IGroup): Promise<void> => {
	const query = `UPDATE platform.group SET name = $1, acronym = $2,
				telegram_invitation_link = $3,
				telegram_chatid = $4,
				floor_number = $5,
				feature_index = $6,
				outer_bounds = $7,
				nats_access_control = $8,
				llm_enabled = $9,
				gpu_usage_enabled = $10,
				rag_enabled = $11,
				timezone = $12,
				chat_attachments_enabled = $13,
				cfd_enabled = $14,
				updated = NOW()
				WHERE platform.group.id = $15;`;
	await pool.query(query, [
		group.name,
		group.acronym,
		group.telegramInvitationLink,
		group.telegramChatId,
		group.floorNumber,
		group.featureIndex,
		group.outerBounds,
		group.natsAccessControl,
		group.llmEnabled,
		group.gpuUsageEnabled,
		group.ragEnabled === true,
		canonicalTimeZone(group.timezone ?? "") ?? "",
		group.chatAttachmentsEnabled === true,
		group.cfdEnabled === true,
		group.id,
	]);
};

// The view of the measurements of the group, which pipelines reads (iot_datasource)
export const createView = async (groupUid: string): Promise<void> => {
	await timescaledb_pool.query(
		`CREATE OR REPLACE VIEW iot_datasource.Table_${groupUid} AS SELECT timestamp, topic, payload FROM iot_data.thingData WHERE group_uid = '${groupUid}';`
	);
};

export const deleteView = async (groupUid: string): Promise<void> => {
	const viewName = `Table_${groupUid}`;
	await timescaledb_pool.query(`DROP VIEW iot_datasource.${viewName};`);
};

export const changeGroupUidByUid = async (group: IGroup): Promise<string> => {
	const oldGroupUid = group.groupUid;
	const uid = newGroupUid();
	await pool.query("UPDATE platform.group SET group_uid = $1 WHERE group_uid = $2", [uid, oldGroupUid]);
	await moveAssetStatesOfGroup(oldGroupUid, uid);
	await deleteView(oldGroupUid);
	await createView(uid);
	return uid;
};

export const deleteGroup = async (group: IGroup): Promise<string> => {
	const response = await pool.query("DELETE FROM platform.group WHERE id = $1 RETURNING *", [group.id]);
	await deleteAssetStatesOfGroup(group.groupUid);
	await deleteHistoryOfGroup(group.id);
	await deleteView(group.groupUid);
	await deleteNotificationChannelById(group.telegramNotificationChannelId);
	await deleteNotificationChannelById(group.emailNotificationChannelId);

	const orgId = group.orgId;
	const org = await getOrganizationByProp("id", orgId);
	const kvName = `org_${org.orgHash}-group_${group.groupUid}`;
	await natsClient.deleteKvStore(kvName);

	let message = "The group could not be deleted";
	if (response.rows[0]) {
		message = "Group deleted successfully";
	}
	await natsClient.jsPublish("group", "delete", group.id);
	return message;
};

// The email and Telegram notification channels of a group: where pipelines sends its alarms (addresses, chat id)
export const insertNotificationChannel = async (
	orgId: Id,
	name: string,
	type: "email" | "telegram",
	settings: IEmailChannelSettings | ITelegramChannelSettings,
	isMainOrgDefaultGroup = false
): Promise<INotificationChannel> => {
	const response = await pool.query(
		`INSERT INTO platform.notification_channel (org_id, uid, name, type, settings) VALUES ($1, $2, $3, $4, $5)
		RETURNING id, org_id AS "orgId", uid, name, type, settings::text AS settings, created, updated`,
		[orgId, randomUUID(), name, type, JSON.stringify(settings)]
	);
	const notificationChannel = response.rows[0] as INotificationChannel;
	if (!isMainOrgDefaultGroup) await natsClient.jsPublish("notification_channel", "create", notificationChannel.id);
	return notificationChannel;
};

export const updateNotificationChannelSettings = async (
	id: Id,
	settings: IEmailChannelSettings | ITelegramChannelSettings,
	isMainOrgDefaultGroup = false
): Promise<void> => {
	await pool.query("UPDATE platform.notification_channel SET settings = $1, updated = NOW() WHERE id = $2", [
		JSON.stringify(settings),
		id,
	]);
	if (!isMainOrgDefaultGroup) await natsClient.jsPublish("notification_channel", "update", id);
};

export const deleteNotificationChannelById = async (id: Id): Promise<void> => {
	await pool.query("DELETE FROM platform.notification_channel WHERE id = $1", [id]);
	await natsClient.jsPublish("notification_channel", "delete", id);
};

export const updateNotificationChannelName = async (id: Id, newName: string): Promise<void> => {
	await pool.query("UPDATE platform.notification_channel SET name = $1, updated = NOW() WHERE id = $2", [newName, id]);
	await natsClient.jsPublish("notification_channel", "update", id);
};

export const getNotificationChannelSettings = async (
	id: Id
): Promise<IEmailChannelSettings | ITelegramChannelSettings> => {
	const result = await pool.query("SELECT settings FROM platform.notification_channel WHERE id = $1", [id]);
	return result.rows[0].settings as IEmailChannelSettings | ITelegramChannelSettings;
};

// (pipelines reads the settings as a text)
const CHANNEL_COLUMNS = `id, org_id AS "orgId", uid, name, type, settings::text AS settings, created, updated`;

export const getNotificationChannelById = async (id: Id): Promise<INotificationChannel> => {
	const result = await readQuery(`SELECT ${CHANNEL_COLUMNS} FROM platform.notification_channel WHERE id = $1`, [id]);
	return result.rows[0] as INotificationChannel;
};

export const getNotificationChannelName = async (id: Id): Promise<string> => (await getNotificationChannelById(id))?.name ?? "";

export const getNotificationAllChannels = async (): Promise<INotificationChannel[]> => {
	const result = await readQuery(`SELECT ${CHANNEL_COLUMNS} FROM platform.notification_channel ORDER BY id ASC`);
	return result.rows as INotificationChannel[];
};

// The addresses of the email channel of a group: those of its members
const changeEmailAddresses = async (
	group: IGroup,
	change: (addresses: string[]) => string[],
	isMainOrgDefaultGroup = false
): Promise<void> => {
	const settings = (await getNotificationChannelSettings(group.emailNotificationChannelId)) as IEmailChannelSettings;
	const addresses = change(settings.addresses.split(";").filter((address) => address !== ""));
	const newSettings = { ...settings, addresses: Array.from(new Set(addresses)).join(";") };
	await updateNotificationChannelSettings(group.emailNotificationChannelId, newSettings, isMainOrgDefaultGroup);
};

// ── Members ──────────────────────────────────────────────────────────────────────────────────────────────────────

// Those that were not members: the ones added
const insertGroupMembers = async (groupId: Id, members: CreateGroupMemberDto[]): Promise<CreateGroupMemberDto[]> => {
	const added = await pool.query<{ user_id: Id }>(
		`INSERT INTO platform.group_member (group_id, user_id, role, role_id)
		SELECT $1, m.user_id, m.role, m.role_id FROM unnest($2::uuid[], $3::text[], $4::uuid[]) AS m(user_id, role, role_id)
		ON CONFLICT DO NOTHING RETURNING user_id`,
		[
			groupId,
			members.map((member) => member.userId),
			members.map((member) => member.roleInGroup),
			members.map((member) => member.roleId ?? null),
		]
	);
	const ids = new Set(added.rows.map((row) => row.user_id));
	return members.filter((member) => ids.has(member.userId));
};

// The role of a user in a group: "Viewer", "Editor", "Admin", or null when not a member
export const userRoleInGroup = async (userId: Id, groupId: Id): Promise<RoleInGroupOption | null> => {
	const result = await readQuery<{ role: RoleInGroupOption }>(
		"SELECT role FROM platform.group_member WHERE group_id = $1 AND user_id = $2",
		[groupId, userId]
	);
	return result.rows[0]?.role ?? null;
};

export const haveThisUserGroupAdminPermissions = async (userId: Id, groupId: Id, orgId: Id): Promise<boolean> =>
	(await userRoleInGroup(userId, groupId)) === "Admin" || (await isThisUserOrgAdmin(userId, orgId));

// A member of the group, with any role (viewer, editor or administrator)
export const isThisUserGroupMember = async (userId: Id, groupId: Id): Promise<boolean> =>
	(await userRoleInGroup(userId, groupId)) !== null;

export const isThisUserGroupAdmin = async (userId: Id, groupId: Id): Promise<boolean> =>
	(await userRoleInGroup(userId, groupId)) === "Admin";

export const getNumberOfGroupMemberWithAdminRole = async (groupId: Id): Promise<number> => {
	const result = await readQuery("SELECT COUNT(*) FROM platform.group_member WHERE group_id = $1 AND role = 'Admin'", [groupId]);
	return parseInt(result.rows[0].count, 10);
};

const selectMembers = async (where: string, values: unknown[]): Promise<IGroupMember[]> => {
	const result = await readQuery(
		`SELECT gm.group_id AS "groupId", u.id AS "userId", u.first_name AS "firstName", u.surname, u.login, u.email,
			gm.role AS "roleInGroup", gm.role_id AS "roleId", r.name AS "roleName"
		FROM platform.group_member gm INNER JOIN platform.user u ON u.id = gm.user_id
		LEFT JOIN platform.group_role r ON r.id = gm.role_id
		WHERE ${where}
		ORDER BY u.id ASC`,
		values
	);
	return result.rows as IGroupMember[];
};

export const getGroupMembers = (group: IGroup): Promise<IGroupMember[]> => selectMembers("gm.group_id = $1", [group.id]);

export const getGroupMembersInGroupIdArray = (groupIds: Id[]): Promise<IGroupMember[]> =>
	selectMembers("gm.group_id = ANY($1::uuid[])", [groupIds]);

export const getGroupMembersByEmailsArray = (group: IGroup, emailsArray: string[]): Promise<IGroupMember[]> =>
	selectMembers("gm.group_id = $1 AND u.email = ANY($2::text[])", [group.id, emailsArray]);

export const getGroupMemberByProp = async (
	group: IGroup,
	propName: string,
	propValue: string | number
): Promise<IGroupMember> => (await selectMembers(`gm.group_id = $1 AND u.${propName} = $2`, [group.id, propValue]))[0];

export const addMembersToGroup = async (
	group: IGroup,
	groupMembersArray: CreateGroupMemberDto[],
	isMainOrgDefaultGroup = false
): Promise<IMessage> => {
	const groupMembersAddedArray = await insertGroupMembers(group.id, groupMembersArray);
	await changeEmailAddresses(
		group,
		(addresses) => [...addresses, ...groupMembersAddedArray.map((member) => member.email)],
		isMainOrgDefaultGroup
	);

	notify("The members of the group were not told", sendGroupMemberInvitationEmail(group, groupMembersAddedArray));
	let message: IMessage;
	if (groupMembersAddedArray.length === 0) {
		if (groupMembersArray.length === 1) {
			message = { message: `The user indicated are already member of the group` };
		} else if (groupMembersArray.length > 1) {
			message = { message: `All the users indicated are already members of the group` };
		}
	} else if (groupMembersAddedArray.length === 1) {
		message = { message: `A new member has been added to the group` };
	} else if (groupMembersAddedArray.length > 1) {
		message = { message: `Have been added ${groupMembersAddedArray.length} new members to the group` };
	}
	return message;
};

export const udpateRoleMemberInGroup = async (
	group: IGroup,
	groupMembersArray: CreateGroupMemberDto[],
	existentGroupMemberArray: IGroupMember[]
): Promise<IMessage> => {
	const groupMembersToUpdate = groupMembersArray.filter(
		(member, index) =>
			member.roleInGroup !== existentGroupMemberArray[index].roleInGroup ||
			(member.roleId ?? null) !== (existentGroupMemberArray[index].roleId ?? null)
	);
	for (const member of groupMembersToUpdate) {
		await pool.query("UPDATE platform.group_member SET role = $1, role_id = $4, updated = NOW() WHERE group_id = $2 AND user_id = $3", [
			member.roleInGroup,
			group.id,
			member.userId,
			member.roleId ?? null,
		]);
	}
	notify("The members of the group were not told", sendRoleInGroupChangeInformationEmail(group, groupMembersToUpdate));
	let message: IMessage;
	if (groupMembersToUpdate.length === 0) {
		message = { message: `The group member roles indicated are identical to the existing ones` };
	} else if (groupMembersToUpdate.length === 1) {
		message = { message: `The role of the member in the group has been changed` };
	} else if (groupMembersToUpdate.length > 1) {
		message = { message: `The rol of ${groupMembersToUpdate.length} group members has been changed` };
	}
	return message;
};

export const removeMembersInGroupsArray = async (
	groupsArray: IGroup[],
	groupMembersToRemove: IGroupMember[]
): Promise<IMessage[]> => {
	const queriesArray = [];
	for (let i = 0; i < groupsArray.length; i++) {
		queriesArray[i] = removeMembersInGroup(groupsArray[i], groupMembersToRemove);
	}

	return await Promise.all(queriesArray).then((messages) => messages);
};

export const removeMembersInGroup = async (group: IGroup, groupMembersToRemove: IGroupMember[]): Promise<IMessage> => {
	if (groupMembersToRemove.length === 0)
		return { message: "All non admin members has been already removed of the group" };
	const removed = await pool.query("DELETE FROM platform.group_member WHERE group_id = $1 AND user_id = ANY($2::uuid[])", [
		group.id,
		groupMembersToRemove.map((member) => member.userId),
	]);
	const numGroupMembersRemoved = removed.rowCount ?? 0;
	notify("The members of the group were not told", sendRemoveGroupInformationEmail(group, groupMembersToRemove));
	const emails = groupMembersToRemove.map((member) => member.email);
	await changeEmailAddresses(group, (addresses) => addresses.filter((address) => !emails.includes(address)));

	let message: string;
	if (numGroupMembersRemoved === 0) message = "No one member has been removed of the group";
	else if (numGroupMembersRemoved === 1) message = "Has been removed one member of the group";
	else if (numGroupMembersRemoved > 1) message = `Have been removed ${numGroupMembersRemoved} member of the group`;
	return { message };
};

export const cleanEmailNotificationChannelForGroup = (userEmail: string, group: IGroup): Promise<void> =>
	changeEmailAddresses(group, (addresses) => addresses.filter((address) => address !== userEmail));

export const cleanEmailNotificationChannelForGroupsArray = async (
	userEmail: string,
	groupsArray: IGroup[]
): Promise<void> => {
	const queriesArray = [];
	for (let i = 0; i < groupsArray.length; i++) {
		queriesArray[i] = cleanEmailNotificationChannelForGroup(userEmail, groupsArray[i]);
	}

	await Promise.all(queriesArray);
};

export const updateMqttPasswordOfGroupById = async (groupId: Id, newMqttPassword: string): Promise<void> => {
	const iterations = 10000;

	const response = await readQuery(
		`SELECT platform.group.mqtt_salt AS "mqttSalt"
			FROM platform.group WHERE platform.group.id = $1`,
		[groupId]
	);
	const mqttSalt = response.rows[0].mqttSalt;
	const mqttPasswordHashed = crypto.pbkdf2Sync(newMqttPassword, mqttSalt, iterations, 50, "sha256").toString("hex");
	const query = `UPDATE platform.group SET mqtt_password = $1, updated = NOW()
				WHERE platform.group.id = $2;`;
	await pool.query(query, [mqttPasswordHashed, groupId]);
};

