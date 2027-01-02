import { announceAssetGraph } from "../assetGraph/assetGraphDAL";
import { natsSizeWarning } from "../groupRole/natsSize";
import type { Id } from "../../types/id";
import { newRouter } from "../../types/id";
import { NextFunction, Request, Response } from "express";
import IController from "../../interfaces/controller.interface";
import validationMiddleware from "../../middleware/validation.middleware";
import organizationExists from "../../middleware/organizationExists.middleware";
import groupExists from "../../middleware/groupExists.middleware";
import { organizationAdminAuth, groupAdminAuth, userAuth, superAdminAuth } from "../../middleware/auth.middleware";
import IRequestWithOrganization from "../organization/interfaces/requestWithOrganization.interface";
import AlreadyExistingItemException from "../../exceptions/AlreadyExistingItemException";
import CreateGroupDto from "./interfaces/group.dto";
import {
	addMembersToGroup,
	changeGroupUidByUid,
	createGroup,
	deleteGroup,
	getAllGroups,
	getAllGroupsInOrganization,
	getAllGroupsInOrgArray,
	getGroupByProp,
	getGroupOfOrgByProp,
	existsGroupWithName,
	getGroupMemberByProp,
	getGroupMembers,
	getGroupMembersByEmailsArray,
	getGroupMembersInGroupIdArray,
	getGroupsManagedByUserId,
	getGroupsOfMemberByUserId,
	getNotificationAllChannels,
	getNotificationChannelById,
	getNumberOfGroupMemberWithAdminRole,
	groupsWhichTheLoggedUserIsMember,
	removeMembersInGroup,
	udpateRoleMemberInGroup,
	updateGroup,
} from "./groupDAL";
import { ofOrgAsked, orgIdAsked } from "./userScope";
import InvalidPropNameExeception from "../../exceptions/InvalidPropNameExeception";
import ItemNotFoundException from "../../exceptions/ItemNotFoundException";
import { getOrganizationsManagedByUserId } from "../organization/organizationDAL";
import { getOrganizationUserByProp, getOrganizationUsersByEmailArray, isThisUserOrgAdmin } from "../user/userDAL";
import { getGroupRole } from "../groupRole/groupRoleDAL";
import HttpException from "../../exceptions/HttpException";
import { checkPlacesOfOrg, getPlacesOfGroups, PlaceRefused, placesOfBody } from "../place/placeDAL";
import CreateGroupMembersArrayDto from "./interfaces/groupMembersArray.dto";
import IRequestWithGroup from "./interfaces/requestWithGroup.interface";
import CreateGroupMemberDto from "./interfaces/groupMember.dto";
import IRequestWithUserAndGroup from "./interfaces/requestWithUserAndGroup.interface";
import UpdateGroupDto from "./interfaces/group_update.dto";
import UpdateGroupMemberDto from "./interfaces/groupMemberUpdate.dto";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import IGroup from "./interfaces/Group.interface";
import { removeFilesFromBucketFolder } from "../digitalTwin/digitalTwinDAL";
import UpdateGroupManagedDto from "./interfaces/groupManagedUpdate.dto";
import { updateMeasurementsGroupUid } from "../mesurement/measurementDAL";
import sslGroupCerticatesGenerator from "./sslGroupCerticatesGenerator";
import infoLogger from "../../utils/logger/infoLogger";
import { createMobileAssetOfGroup } from "../../initialization/defaultContents";

class GroupController implements IController {
	public path = "/group";

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.get(`${this.path}s/user_managed/`, userAuth, this.getGroupsManagedByUser)
			// the groups of the map and the viewer: every group the user is a member of (any role) or administers
			.get(`${this.path}s/user_viewable/`, userAuth, this.getGroupsViewableByUser)
			// and the places of each one (docs/lugares_y_espacios.md)
			.get("/places_of_groups/user_viewable/", userAuth, this.getPlacesOfGroupsViewableByUser)
			.get(`${this.path}_user_managed/:groupId`, groupExists, groupAdminAuth, this.getGroupManagedByUser)
			.patch(
				`${this.path}_user_managed/:groupId/`,
				groupExists,
				groupAdminAuth,
				validationMiddleware<UpdateGroupManagedDto>(UpdateGroupManagedDto),
				this.updateGroupManagedById
			)
			.get(`/group_members/user_managed/`, userAuth, this.getGroupMembersForGroupsManagedByUser)
			.get(`${this.path}s/which_the_logged_user_is_member/`, userAuth, this.getGroupsWhichTheLoggedUserIsMember);

		this.router
			.get(`${this.path}s/:orgId/`, organizationAdminAuth, organizationExists, this.getAllGroupsInOrg)
			.post(
				`${this.path}/:orgId/`,
				organizationAdminAuth,
				organizationExists,
				validationMiddleware<CreateGroupDto>(CreateGroupDto),
				this.createGroup
			);

		this.router.patch(`${this.path}/:groupId/change_uid/`, groupExists, groupAdminAuth, this.changeGroupUid);

		this.router
			.post(
				`${this.path}/:groupId/members/`,
				groupExists,
				groupAdminAuth,
				validationMiddleware<CreateGroupMembersArrayDto>(CreateGroupMembersArrayDto),
				this.addMembersToGroup
			)
			.get(`${this.path}/:groupId/members/`, groupExists, groupAdminAuth, this.getGroupMembers)
			.get(
				`${this.path}/:groupId/members_editor_or_admin/`,
				groupExists,
				groupAdminAuth,
				this.getGroupMembersWithAdminOrEditorRole
			)
			.patch(
				`${this.path}/:groupId/members/`,
				groupExists,
				groupAdminAuth,
				validationMiddleware<CreateGroupMembersArrayDto>(CreateGroupMembersArrayDto),
				this.updateGroupMembers
			)
			.delete(`${this.path}/:groupId/members/`, groupExists, groupAdminAuth, this.removeGroupMembers);

		this.router
			.post(
				`${this.path}/:groupId/member/`,
				groupExists,
				groupAdminAuth,
				validationMiddleware<CreateGroupMemberDto>(CreateGroupMemberDto),
				this.addMemberToGroup
			)
			.get(
				`${this.path}/:groupId/member/:propName/:propValue`,
				groupExists,
				groupAdminAuth,
				this.getGroupMemberByProp
			)
			.patch(
				`${this.path}/:groupId/member/:propName/:propValue`,
				groupExists,
				groupAdminAuth,
				validationMiddleware<UpdateGroupMemberDto>(UpdateGroupMemberDto),
				this.updateGroupMemberByProp
			)
			.delete(
				`${this.path}/:groupId/member/:propName/:propValue`,
				groupExists,
				groupAdminAuth,
				this.removeGroupMemberByProp
			);

		this.router
			.get(
				`${this.path}/:orgId/:propName/:propValue/`,
				organizationAdminAuth,
				organizationExists,
				this.getGroupByProp
			)
			.patch(
				`${this.path}/:orgId/:propName/:propValue/`,
				organizationAdminAuth,
				organizationExists,
				validationMiddleware<UpdateGroupDto>(UpdateGroupDto, true),
				this.updateGroupByProp
			)
			.delete(
				`${this.path}/:orgId/:propName/:propValue/`,
				organizationAdminAuth,
				organizationExists,
				this.deleteGroupByProp
			);

		this.router.get(`${this.path}_ssl_certs/:groupId`, groupExists, groupAdminAuth, this.getSslCertsByGroupId);

		this.router.get(`/notification_channels`, superAdminAuth, this.getAllNotificationChannels);
		this.router.get(`/notification_channel/:id`, superAdminAuth, this.getNotificationChannel);
	}

	private groupsManagedByUsers = async (req: IRequestWithUser): Promise<IGroup[]> => {
		const { user } = req;
		const orgId = orgIdAsked(req);
		let groups: IGroup[] = [];
		if (user.isPlatformAdmin) {
			groups = (orgId === null ? await getAllGroups() : await getAllGroupsInOrgArray([orgId])).map((group) => ({ ...group, roleInGroup: "Admin" }));
		} else {
			groups = ofOrgAsked(req, await getGroupsManagedByUserId(user.id), (group) => group.orgId);
			const organizations = ofOrgAsked(req, await getOrganizationsManagedByUserId(user.id), (org) => org.id);
			if (organizations.length !== 0) {
				const orgIdsArray = organizations.map((org) => org.id);
				const groupsInOrgs = await getAllGroupsInOrgArray(orgIdsArray);
				// the administrator of an organization is Admin of all its groups
				const orgIds = new Set(orgIdsArray);
				groups = groups.map((group) => (orgIds.has(group.orgId) ? { ...group, roleInGroup: "Admin" } : group));
				const groupsIdArray = groups.map((group) => group.id);
				groupsInOrgs.forEach((groupInOrg) => {
					if (groupsIdArray.indexOf(groupInOrg.id) === -1) groups.push({ ...groupInOrg, roleInGroup: "Admin" });
				});
			}
		}
		return groups;
	};

	// The groups the user sees in the map and the viewer: those it is a member of, with its role, and those of the
	// organizations it administers (Admin); all of them for a platform administrator
	private groupsViewableByUsers = async (req: IRequestWithUser): Promise<IGroup[]> => {
		const managed = await this.groupsManagedByUsers(req);
		if (req.user.isPlatformAdmin) return managed;
		const byId = new Map<Id, IGroup>(managed.map((group) => [group.id, group]));
		for (const group of ofOrgAsked(req, await getGroupsOfMemberByUserId(req.user.id), (one) => one.orgId)) {
			if (!byId.has(group.id)) byId.set(group.id, group);
		}
		return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
	};

	private getGroupsViewableByUser = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			res.status(200).send(await this.groupsViewableByUsers(req));
		} catch (error) {
			next(error);
		}
	};

	private getPlacesOfGroupsViewableByUser = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const groups = await this.groupsViewableByUsers(req);
			res.status(200).send(await getPlacesOfGroups(groups.map((group) => group.id)));
		} catch (error) {
			next(error);
		}
	};

	private getGroupsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const groups = await this.groupsManagedByUsers(req);
			res.status(200).send(groups);
		} catch (error) {
			next(error);
		}
	};

	private getGroupManagedByUser = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { groupId } = req.params;
			const group = await getGroupByProp("id", groupId);
			res.status(200).send(group);
		} catch (error) {
			next(error);
		}
	};

	private getGroupsWhichTheLoggedUserIsMember = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const groups = await groupsWhichTheLoggedUserIsMember(req.user.id);
			res.status(200).send(groups);
		} catch (error) {
			next(error);
		}
	};

	private getGroupMembersForGroupsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const groups = await this.groupsManagedByUsers(req);
			const groupIds = groups.map((group) => group.id);
			const groupMembers = await getGroupMembersInGroupIdArray(groupIds);
			res.status(200).send(groupMembers);
		} catch (error) {
			next(error);
		}
	};

	private createGroup = async (req: IRequestWithOrganization, res: Response, next: NextFunction): Promise<void> => {
		try {
			const groupInput: CreateGroupDto = req.body;
			groupInput.acronym = groupInput.acronym.replace(/ /g, "_").toUpperCase();
			groupInput.email = `${groupInput.acronym.toLocaleLowerCase()}@test.com`;
			const orgId = req.params.orgId;
			if (req.organization.role === "Main") {
				throw new HttpException(req, res, 400, "The main organization of the platform only has its default group");
			}
			if (await existsGroupWithName(groupInput.name, req.organization.accountId))
				throw new AlreadyExistingItemException(req, res, "A", "Group", ["name"], [groupInput.name]);
			const usersArray = await getOrganizationUsersByEmailArray(
				orgId,
				groupInput.groupAdminDataArray.map((user) => user.email)
			);
			if (usersArray.length !== groupInput.groupAdminDataArray.length) {
				throw new HttpException(
					req,
					res,
					404,
					"All the administrators of the group must be members of the organization"
				);
			} else {
				usersArray.forEach((user, index) => {
					groupInput.groupAdminDataArray[index].userId = user.userId;
					groupInput.groupAdminDataArray[index].firstName = user.firstName;
					groupInput.groupAdminDataArray[index].surname = user.surname;
				});
			}
			if (groupInput.groupPlaces) {
				groupInput.groupPlaces = placesOfBody(groupInput.groupPlaces);
				await checkPlacesOfOrg(orgId, groupInput.groupPlaces);
			}
			const groupCreated = await createGroup(orgId, groupInput, req.organization.name);
			// (it is a physical asset: it needs a site)
			if (req.organization.buildingId) await createMobileAssetOfGroup(groupCreated);

			const groupHash = `Group_${groupCreated.groupUid}`;
			const tableHash = `Table_${groupCreated.groupUid}`;
			const isOrgDefaultGroup = false;
			const group = { ...groupInput, isOrgDefaultGroup, groupHash, tableHash };
			const message = { message: `Group created successfully`, group };
			infoLogger(req, res, 200, message.message);
			res.status(201).send(message);
		} catch (error) {
			next(error instanceof PlaceRefused ? new HttpException(req, res, error.status, error.message) : error);
		}
	};

	private getAllGroupsInOrg = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const orgId = req.params.orgId;
			const groups = await getAllGroupsInOrganization(orgId);
			res.status(200).send(groups);
		} catch (error) {
			next(error);
		}
	};

	private getGroupByProp = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidGroupPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const group = await getGroupOfOrgByProp(req.params.orgId, propName, propValue);
			if (!group) throw new ItemNotFoundException(req, res, "The group", propName, propValue);
			res.status(200).send(group);
		} catch (error) {
			next(error);
		}
	};

	private updateGroupByProp = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const groupInput: UpdateGroupDto = req.body;
			const { propName, propValue } = req.params;
			if (!this.isValidGroupPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const existentGroup = await getGroupOfOrgByProp(req.params.orgId, propName, propValue);
			if (!existentGroup) throw new ItemNotFoundException(req, res, "The group", propName, propValue);
			await updateGroup(groupInput, existentGroup);
			const message = { message: "Group updated successfully" };
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private updateGroupManagedById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { groupId } = req.params;
			const groupManagedInput: UpdateGroupManagedDto = req.body;
			const existentGroup = await getGroupByProp("id", groupId);
			if (!existentGroup) throw new ItemNotFoundException(req, res, "The group", "id", groupId);

			const telegramInvitationLink = groupManagedInput.telegramInvitationLink;
			const telegramChatId = groupManagedInput.telegramChatId;
			const groupManagedUpdate = { ...existentGroup, telegramInvitationLink, telegramChatId };
			await updateGroup(groupManagedUpdate, existentGroup);
			const message = { message: "Group managed updated successfully" };
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private deleteGroupByProp = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			const orgId = req.params.orgId;
			if (!this.isValidGroupPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const group = await getGroupOfOrgByProp(req.params.orgId, propName, propValue);
			if (!group) throw new ItemNotFoundException(req, res, "The group", propName, propValue);
			const message = await deleteGroup(group);
			// Everything of the group in the bucket, its knowledge base included.
			const bucketFolder = `org_data/org_${orgId}/group_${group.id}`;
			await removeFilesFromBucketFolder(bucketFolder);
			res.status(200).send({ message });
		} catch (error) {
			next(error);
		}
	};

	private isValidGroupPropName = (propName: string) => {
		const validPropName = ["id", "name", "acronym"];
		return validPropName.indexOf(propName) !== -1;
	};

	private addMembersToGroup = async (
		req: IRequestWithUserAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const orgId = req.group.orgId;
			const groupMembersArray: CreateGroupMemberDto[] = req.body.members;
			const usersArray = await getOrganizationUsersByEmailArray(
				orgId,
				groupMembersArray.map((user) => user.email)
			);
			if (usersArray.length !== groupMembersArray.length) {
				throw new HttpException(
					req,
					res,
					404,
					"All the members of the group must be members of its respective organization"
				);
			} else {
				const isOrgAdminUser = await isThisUserOrgAdmin(req.user.id, req.group.orgId);
				groupMembersArray.forEach((member: CreateGroupMemberDto) => {
					if (member.roleInGroup) {
						if (!isOrgAdminUser && member.roleInGroup === "Admin") {
							throw new HttpException(
								req,
								res,
								401,
								"To assign group admin role to a user, organization administrator privileges are needed."
							);
						}
					}
				});
				usersArray.forEach((user, index) => {
					groupMembersArray[index].userId = user.userId;
					groupMembersArray[index].firstName = user.firstName;
					groupMembersArray[index].surname = user.surname;
				});
			}
			const warning = await this.checkGroupRoles(req, res, groupMembersArray);
			await this.membersChanged(req, res, await addMembersToGroup(req.group, groupMembersArray), warning);
		} catch (error) {
			next(error);
		}
	};

	// the roles of the group given to some members must be of this group, and start from the role that they have
	private checkGroupRoles = async (
		req: IRequestWithUserAndGroup,
		res: Response,
		members: { roleInGroup: string; roleId?: Id | null }[]
	): Promise<string> => {
		const warnings = new Set<string>();
		for (const member of members) {
			if (!member.roleId) continue;
			const role = await getGroupRole(req.group.id, member.roleId);
			if (!role) throw new HttpException(req, res, 404, "The role does not exist in this group");
			if (role.base !== member.roleInGroup)
				throw new HttpException(req, res, 400, `The role "${role.name}" starts from ${role.base}, not from ${member.roleInGroup}`);
			const warning = await natsSizeWarning(role);
			if (warning) warnings.add(`${role.name}: ${warning}`);
		}
		return [...warnings].join(" ");
	};

	// What the change of some members answers. Who got another role connects to NATS again, with its new permissions
	private membersChanged = async (req: IRequestWithUserAndGroup, res: Response, message: { message: string }, warning: string): Promise<void> => {
		await announceAssetGraph(req.group.id);
		infoLogger(req, res, 200, message.message);
		res.status(200).send(warning ? { ...message, warning } : message);
	};

	private updateGroupMembers = async (
		req: IRequestWithUserAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const groupMembersArray: CreateGroupMemberDto[] = req.body.members;
			const existentGroupMemberArray = await getGroupMembersByEmailsArray(
				req.group,
				groupMembersArray.map((user) => user.email)
			);
			if (existentGroupMemberArray.length !== groupMembersArray.length) {
				throw new HttpException(
					req,
					res,
					404,
					"All the members of the group must be members of its respective organization"
				);
			} else {
				const isOrgAdminUser = await isThisUserOrgAdmin(req.user.id, req.group.orgId);
				const numMembersWithAdminRole = await getNumberOfGroupMemberWithAdminRole(req.group.id);
				let numAdminRoleToBeRemoved = 0;
				groupMembersArray.forEach((member: CreateGroupMemberDto, index) => {
					if (member.roleInGroup) {
						if (!isOrgAdminUser && member.roleInGroup === "Admin") {
							throw new HttpException(
								req,
								res,
								401,
								"To assign group admin role to a user, organization administrator privileges are needed."
							);
						}
						if (existentGroupMemberArray[index].roleInGroup === "Admin" && member.roleInGroup !== "Admin") {
							numAdminRoleToBeRemoved++;
							if (numAdminRoleToBeRemoved === numMembersWithAdminRole) {
								throw new HttpException(
									req,
									res,
									405,
									"At least one group member must have admin role"
								);
							}
						}
					}
				});
			}
			const warning = await this.checkGroupRoles(req, res, groupMembersArray);
			await this.membersChanged(req, res, await udpateRoleMemberInGroup(req.group, groupMembersArray, existentGroupMemberArray), warning);
		} catch (error) {
			next(error);
		}
	};

	private updateGroupMemberByProp = async (
		req: IRequestWithUserAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidGroupMemberPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const groupMemberRole: UpdateGroupMemberDto = req.body;
			const existentGroupMember = await getGroupMemberByProp(req.group, propName, propValue);
			if (!existentGroupMember)
				throw new ItemNotFoundException(req, res, "The group member", propName, propValue);
			const groupMember = { ...existentGroupMember };
			groupMember.roleInGroup = groupMemberRole.roleInGroup;
			groupMember.roleId = groupMemberRole.roleId ?? null;
			const isOrgAdminUser = await isThisUserOrgAdmin(req.user.id, req.group.orgId);
			if (groupMember.roleInGroup) {
				if (!isOrgAdminUser && groupMember.roleInGroup === "Admin") {
					throw new HttpException(
						req,
						res,
						401,
						"To assign group admin role to a user, organization administrator privileges are needed."
					);
				}
				if (existentGroupMember.roleInGroup === "Admin" && groupMember.roleInGroup !== "Admin") {
					const numMembersWithAdminRole = await getNumberOfGroupMemberWithAdminRole(req.group.id);
					if (numMembersWithAdminRole === 1) {
						throw new HttpException(req, res, 405, "At least one group member must have admin role");
					}
				}
			}
			const warning = await this.checkGroupRoles(req, res, [groupMember]);
			await this.membersChanged(req, res, await udpateRoleMemberInGroup(req.group, [groupMember], [existentGroupMember]), warning);
		} catch (error) {
			next(error);
		}
	};

	private addMemberToGroup = async (
		req: IRequestWithUserAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const orgId = req.group.orgId;
			const groupMember: CreateGroupMemberDto = req.body;
			const user = await getOrganizationUserByProp(orgId, "email", groupMember.email);
			if (!user) {
				throw new HttpException(
					req,
					res,
					404,
					"To be member of a group must be member of its respective organization"
				);
			} else {
				const isOrgAdminUser = await isThisUserOrgAdmin(req.user.id, req.group.orgId);
				if (groupMember.roleInGroup) {
					if (!isOrgAdminUser && groupMember.roleInGroup === "Admin") {
						throw new HttpException(
							req,
							res,
							401,
							"To assign group admin role to a user, organization administrator privileges are needed."
						);
					}
				}
				groupMember.userId = user.userId;
				groupMember.firstName = user.firstName;
				groupMember.surname = user.surname;
			}
			const warning = await this.checkGroupRoles(req, res, [groupMember]);
			await this.membersChanged(req, res, await addMembersToGroup(req.group, [groupMember]), warning);
		} catch (error) {
			next(error);
		}
	};

	private getGroupMembers = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const groupMembers = await getGroupMembers(req.group);
			res.status(200).send(groupMembers);
		} catch (error) {
			next(error);
		}
	};

	private getGroupMembersWithAdminOrEditorRole = async (
		req: IRequestWithGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const groupMembers = await getGroupMembers(req.group);
			const groupMembersWithAdminOrEditorRole = groupMembers.filter((member) => member.roleInGroup !== "Viewer");
			res.status(200).send(groupMembersWithAdminOrEditorRole);
		} catch (error) {
			next(error);
		}
	};

	private isValidGroupMemberPropName = (propName: string) => {
		const validPropName = ["id", "login", "email"];
		return validPropName.indexOf(propName) !== -1;
	};

	private getGroupMemberByProp = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidGroupMemberPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const groupMember = await getGroupMemberByProp(req.group, propName, propValue);
			if (!groupMember) throw new ItemNotFoundException(req, res, "The group member", propName, propValue);
			res.status(200).send(groupMember);
		} catch (error) {
			next(error);
		}
	};

	private removeGroupMemberByProp = async (
		req: IRequestWithUserAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidGroupMemberPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const groupMember = await getGroupMemberByProp(req.group, propName, propValue);
			if (!groupMember) throw new ItemNotFoundException(req, res, "The group member", propName, propValue);
			if (groupMember.roleInGroup === "Admin") {
				const isOrgAdminUser = await isThisUserOrgAdmin(req.user.id, req.group.orgId);
				if (!isOrgAdminUser) {
					throw new HttpException(
						req,
						res,
						401,
						"To remove a member with admin role, organization administrator privileges are needed."
					);
				} else {
					const numMembersWithAdminRole = await getNumberOfGroupMemberWithAdminRole(req.group.id);
					if (numMembersWithAdminRole === 1)
						throw new HttpException(req, res, 405, "At least one group member must have admin role");
				}
			}
			const message = await removeMembersInGroup(req.group, [groupMember]);
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private removeGroupMembers = async (
		req: IRequestWithUserAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const groupMembers = await getGroupMembers(req.group);
			const groupMembersToRemove = groupMembers.filter((member) => member.roleInGroup !== "Admin");
			const message = await removeMembersInGroup(req.group, groupMembersToRemove);
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private changeGroupUid = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const newGroupUid = await changeGroupUidByUid(req.group);
			await updateMeasurementsGroupUid(req.group, newGroupUid);
			const message = { message: "Group hash changed successfully" };
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private getSslCertsByGroupId = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const groupId = req.group.id;
			const certs = await sslGroupCerticatesGenerator(groupId);
			res.status(200).send(certs);
		} catch (error) {
			next(error);
		}
	};

	private getAllNotificationChannels = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const notificationChannels = await getNotificationAllChannels();
			res.status(200).send(notificationChannels);
		} catch (error) {
			next(error);
		}
	};

	private getNotificationChannel = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const channelId = req.params.id;
			const notificationChannel = await getNotificationChannelById(channelId);
			if (!notificationChannel) {
				throw new ItemNotFoundException(req, res, "The notification channel", "id", channelId.toString());
			}
			res.status(200).send(notificationChannel);
		} catch (error) {
			next(error);
		}
	};
}

export default GroupController;