// What the lists "of the user" (…/user_managed, …/user_viewable) give: the groups and organizations the user reaches. The
// pages of Home and Group admin work in the organization chosen when signing in, and ask only for what is of it (?orgId=);
// without orgId the lists are of all of them, as pipelines asks for them. An organization that the user does not reach
// gives nothing, the same as one that does not exist.
import HttpException from "../../exceptions/HttpException";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import { getOrganizationsManagedByUserId } from "../organization/organizationDAL";
import { getAllGroupsInOrgArray, getGroupsManagedByUserId, getGroupsOfMemberByUserId } from "./groupDAL";

// null: the request does not name an organization
export const orgIdAsked = (req: IRequestWithUser): number | null => {
	const text = req.query.orgId;
	if (text === undefined) return null;
	if (typeof text !== "string" || !/^[1-9]\d{0,14}$/.test(text)) {
		throw new HttpException(req, req.res, 400, "orgId is the id of an organization");
	}
	return Number(text);
};

// Only those of the organization asked for, if there is one
export const ofOrgAsked = <T>(req: IRequestWithUser, rows: T[], orgIdOf: (row: T) => number): T[] => {
	const orgId = orgIdAsked(req);
	return orgId === null ? rows : rows.filter((row) => Number(orgIdOf(row)) === orgId);
};

// The organizations the user administers and those of the groups it is a member of. null: all of them
export const orgIdsOfUser = async (req: IRequestWithUser): Promise<number[] | null> => {
	const orgId = orgIdAsked(req);
	if (req.user.isPlatformAdmin) return orgId === null ? null : [orgId];
	const [organizations, groups] = await Promise.all([
		getOrganizationsManagedByUserId(req.user.id),
		getGroupsOfMemberByUserId(req.user.id),
	]);
	const ids = [...new Set([...organizations.map((org) => Number(org.id)), ...groups.map((group) => Number(group.orgId))])];
	return ofOrgAsked(req, ids, (id) => id);
};

// The groups it is a member of (or only those it edits or administers) and all those of the organizations it
// administers. null: all of them
export const groupIdsOfUser = async (req: IRequestWithUser, onlyManaged = false): Promise<number[] | null> => {
	const orgId = orgIdAsked(req);
	if (req.user.isPlatformAdmin) {
		return orgId === null ? null : (await getAllGroupsInOrgArray([orgId])).map((group) => Number(group.id));
	}
	const [organizations, groups] = await Promise.all([
		getOrganizationsManagedByUserId(req.user.id),
		onlyManaged ? getGroupsManagedByUserId(req.user.id) : getGroupsOfMemberByUserId(req.user.id),
	]);
	const orgIds = ofOrgAsked(req, organizations, (org) => org.id).map((org) => org.id);
	const inOrgs = orgIds.length ? await getAllGroupsInOrgArray(orgIds) : [];
	return [...new Set([...ofOrgAsked(req, groups, (group) => group.orgId), ...inOrgs].map((group) => Number(group.id)))];
};
