import { newUid } from "../../utils/uid";
import { type Id, newRouter } from "../../types/id";
import { logger } from "../../config/winston";
import { setOrgBuildings } from "../place/placeDAL";
import { NextFunction, Request, Response } from "express";
import { deleteHistoryOfOrg } from "../../utils/eventHistory/eventHistory";
import IController from "../../interfaces/controller.interface";
import validationMiddleware from "../../middleware/validation.middleware";
import organizationExists from "../../middleware/organizationExists.middleware";
import CreateOrganizationDto from "./interfaces/organization.dto";
import IRequestWithOrganization from "./interfaces/requestWithOrganization.interface";
import { organizationAdminAuth, superAdminAuth, userAuth } from "../../middleware/auth.middleware";
import AlreadyExistingItemException from "../../exceptions/AlreadyExistingItemException";
import {
	insertOrganization,
	deleteOrganizationById,
	exitsOrganizationWithName,
	exitsOrganizationWithAcronym,
	getOrganizations,
	getOrganizationByProp,
	updateOrganizationByProp,
	addAdminToOrganization,
	addOrgUsersToDefaultOrgGroup,
	addUsersToOrganizationAndMembersToDefaultOrgGroup,
	getOrganizationsManagedByUserId,
	updateOrgUserRoleInDefaultOrgGroup,
	organizationsWhichTheLoggedUserIsUser,
	getOrganizationsOfAccounts,
	getOrganizationsWithIdsArray,
	getOrganizationsFullInfo,
	getOrganizationFullInfoByProp,
	withLlmProviders,
} from "./organizationDAL";
import { foreignGrant } from "../provider/llmProvider";
import { encrypt } from "../../utils/encryptAndDecrypt/encryptAndDecrypt";
import CreateUserDto from "../user/interfaces/User.dto";
import {
	getUserLoginDatadByEmailOrLogin,
	getOrganizationUsers,
	changeUserRoleInOrganization,
	createOrganizationUsers,
	getOrganizationUserByProp,
	getUsersIdByEmailsArray,
	isUsersDataCorrect,
	getOrganizationUsersWithPlatformAdmin,
	getOrganizationUsersForOrgIdsArray,
	getOrganizationUserWithPlatformAdminByProp,
	removeUsersFromOrganization,
} from "../user/userDAL";
import ItemNotFoundException from "../../exceptions/ItemNotFoundException";
import IRequestWithOrganizationAndUser from "./interfaces/requestWithOrganizationAndUser.interface";
import HttpException from "../../exceptions/HttpException";
import CreateUsersArrayDto from "../user/interfaces/UsersArray.dto";
import generateLastSeenAtAgeString from "../../utils/helpers/generateLastSeenAtAgeString";
import UserInOrgToUpdateDto from "../user/interfaces/UserInOrgToUpdate.dto";
import {
	createGroup,
	defaultOrgGroupName,
	getAllGroupsInOrganization,
	getGroupMemberByProp,
	getGroupMembers,
	getGroupsManagedByUserId,
	getGroupsOfMemberByUserId,
	getGroupsOfOrgIdWhereUserIdIsMember,
	getOrgsIdArrayForGroupsManagedByUserId,
	removeMembersInGroup,
	removeMembersInGroupsArray,
} from "../group/groupDAL";
import IMessage from "../../interfaces/message.interface";
import InvalidPropNameExeception from "../../exceptions/InvalidPropNameExeception";
import CreateGroupAdminDto from "../group/interfaces/groupAdmin.dto";
import { RoleInGroupOption } from "../group/interfaces/RoleInGroupOptions";
import { ofOrgAsked } from "../group/userScope";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import IOrganization from "./interfaces/organization.interface";
import UpdateOrganizationDto from "./interfaces/updateOrganization.dto";
import IGroupMember from "../group/interfaces/GroupMember.interface";
import IUser from "../user/interfaces/User.interface";
import { removeFilesFromBucketFolder } from "../digitalTwin/digitalTwinDAL";
import { accountOfBuilding, accountOfOrg, accountsAdministeredBy, accountWithId, administersAccount, getAccountUser, isMainAccount } from "../account/accountDAL";
import { orgByPropAccountAdminAuth, someAccountAdminAuth } from "../../middleware/accountAuth.middleware";
import infoLogger from "../../utils/logger/infoLogger";
import { createMobileAssetOfGroup } from "../../initialization/defaultContents";
import natsClient from "../../config/natsConfig";
import asHandler from "../../utils/routeHelpers/asyncRequestHandler";

class OrganizationController implements IController {
	public path = "/organization";

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.get(`${this.path}s/user_managed/`, userAuth, this.getOrganizationsManagedByUser)
			.get(`${this.path}s/user_groups_managed/`, userAuth, this.getOrganizationsOfGroupsManagedByUser)
			.get(`${this.path}s/user_groups_viewable/`, userAuth, this.getOrganizationsOfGroupsViewableByUser)
			.get(`/organization_users/user_orgs_managed/`, userAuth, this.getOrganizationsUsersForOrgsManagedByUser)
			.get(
				`/organization_users/user_groups_managed/`,
				userAuth,
				this.getOrganizationsUsersForOrgsWithGroupsManagedByUser
			)
			.get(
				`${this.path}s/which_the_logged_user_is_user/`,
				userAuth,
				this.getOrganizationsWhichTheLoggedUserIsUser
			);

		this.router
			.post(
				`${this.path}/:orgId/user/`,
				organizationExists,
				organizationAdminAuth,
				validationMiddleware<CreateUserDto>(CreateUserDto),
				asHandler(this.addUserToOrganization)
			)
			.post(
				`${this.path}/:orgId/users/`,
				organizationExists,
				organizationAdminAuth,
				validationMiddleware<CreateUsersArrayDto>(CreateUsersArrayDto),
				asHandler(this.addUsersToOrganization)
			)
			.get(
				`${this.path}/:orgId/user/:propName/:propValue`,
				organizationExists,
				organizationAdminAuth,
				this.getUserInOrganizationByProp
			)
			.patch(
				`${this.path}/:orgId/user/:propName/:propValue`,
				organizationAdminAuth,
				organizationExists,
				validationMiddleware<UserInOrgToUpdateDto>(UserInOrgToUpdateDto, true),
				asHandler(this.updateUserInOrganizationByProp)
			)
			.delete(
				`${this.path}/:orgId/user/:propName/:propValue`,
				organizationExists,
				organizationAdminAuth,
				this.removeUserFromOrganization
			)
			.delete(
				`${this.path}/:orgId/users/:whoToRemove`,
				organizationExists,
				organizationAdminAuth,
				asHandler(this.removeOrganizationUsers)
			);

		this.router.get(
			`${this.path}/:orgId/users/`,
			organizationExists,
			organizationAdminAuth,
			this.getOrganizationUsers
		);

		this.router.get(`${this.path}s`, someAccountAdminAuth, this.getAllOrganization);

		this.router
			.get(`${this.path}s/full_info/`, superAdminAuth, this.getOrganizationsFullInfo)
			.get(`${this.path}_full_info/:propName/:propValue`, superAdminAuth, this.getOrganizationFullInfoByProp)
			.get(`${this.path}/:propName/:propValue`, orgByPropAccountAdminAuth, this.getOrganizationByProp)
			.patch(
				`${this.path}/:propName/:propValue`,
				orgByPropAccountAdminAuth,
				validationMiddleware<UpdateOrganizationDto>(UpdateOrganizationDto, true),
				this.modifyOrganizationByProp
			)
			.delete(`${this.path}/:propName/:propValue`, orgByPropAccountAdminAuth, this.deleteOrganizationByProp)
			.post(
				this.path,
				someAccountAdminAuth,
				validationMiddleware<CreateOrganizationDto>(CreateOrganizationDto),
				this.createOrganization
			);
	}

	private organizationsManagedByUser = async (user: IUser): Promise<IOrganization[]> => {
		let organizations: IOrganization[];
		if (user.isPlatformAdmin) {
			organizations = await getOrganizations();
		} else {
			organizations = await getOrganizationsManagedByUserId(user.id);
		}
		return organizations;
	};

	private getOrganizationsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const organizations = await this.organizationsManagedByUser(req.user);
			res.status(200).send(organizations);
		} catch (error) {
			next(error);
		}
	};

	private getOrganizationsFullInfo = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const organizations = await withLlmProviders(await getOrganizationsFullInfo());
			res.status(200).send(organizations);
		} catch (error) {
			next(error);
		}
	};

	private getOrganizationFullInfoByProp = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidOrganizationPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const organization = await getOrganizationFullInfoByProp(propName, propValue);
			if (!organization) throw new ItemNotFoundException(req, res, "The organization", propName, propValue);
			res.status(200).send((await withLlmProviders([organization]))[0]);
		} catch (error) {
			next(error);
		}
	};

	// (without its secrets)
	private getOrganizationByProp = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidOrganizationPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const organization = await getOrganizationByProp(propName, propValue);
			if (!organization) throw new ItemNotFoundException(req, res, "The organization", propName, propValue);
			res.status(200).send(organization);
		} catch (error) {
			next(error);
		}
	};

	// orgs of the groups the user administers or edits (viewable: of every group it is a member of, for the map)
	private organizationsOfGroupsManagedByUser = async (req: IRequestWithUser, viewable = false): Promise<IOrganization[]> => {
		const { user } = req;
		let organizations: IOrganization[];
		if (user.isPlatformAdmin) {
			organizations = await getOrganizations();
		} else {
			let orgsManagedIdArray: Id[] = [];
			organizations = await getOrganizationsManagedByUserId(user.id);
			if (organizations.length !== 0) {
				orgsManagedIdArray = organizations.map((org) => org.id);
			}
			const groups = viewable ? await getGroupsOfMemberByUserId(user.id) : await getGroupsManagedByUserId(user.id);
			if (groups.length !== 0) {
				const orgIdsArray = groups.map((group) => group.orgId);
				const orgsOfGroupsManaged = await getOrganizationsWithIdsArray(orgIdsArray);
				orgsOfGroupsManaged.forEach((org) => {
					if (orgsManagedIdArray.indexOf(org.id) === -1) {
						organizations.push(org);
					}
				});
			}
		}
		return ofOrgAsked(req, organizations, (org) => org.id);
	};

	private getOrganizationsOfGroupsViewableByUser = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			res.status(200).send(await this.organizationsOfGroupsManagedByUser(req, true));
		} catch (error) {
			next(error);
		}
	};

	private getOrganizationsOfGroupsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const organizations = await this.organizationsOfGroupsManagedByUser(req);
			res.status(200).send(organizations);
		} catch (error) {
			next(error);
		}
	};

	private getOrganizationsUsersForOrgsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const organizations = await this.organizationsManagedByUser(req.user);
			const orgIdsArray = organizations.map((org) => org.id);
			const orgUsers = await getOrganizationUsersForOrgIdsArray(orgIdsArray);
			orgUsers.forEach((user) => {
				user.lastSeenAtAge = generateLastSeenAtAgeString(user.lastSeenAtAge);
			});
			res.status(200).send(orgUsers);
		} catch (error) {
			next(error);
		}
	};

	private getOrganizationsUsersForOrgsWithGroupsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const organizations = await this.organizationsManagedByUser(req.user);
			const orgIdsArrayForOrgsAdmin = organizations.map((org) => org.id);
			const orgsArrayForGroupsManagedByUser = await getOrgsIdArrayForGroupsManagedByUserId(req.user.id);
			const orgsIdArrayForGroupsManagedByUser = orgsArrayForGroupsManagedByUser.map((item) => item.orgId);
			const orgIdsArray = ofOrgAsked(req, [...new Set([...orgIdsArrayForOrgsAdmin, ...orgsIdArrayForGroupsManagedByUser])], (id) => id);
			const orgUsers = await getOrganizationUsersForOrgIdsArray(orgIdsArray);
			orgUsers.forEach((user) => {
				user.lastSeenAtAge = generateLastSeenAtAgeString(user.lastSeenAtAge);
			});
			res.status(200).send(orgUsers);
		} catch (error) {
			next(error);
		}
	};

	private getOrganizationsWhichTheLoggedUserIsUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const organizations = await organizationsWhichTheLoggedUserIsUser(req.user.id);
			res.status(200).send(organizations);
		} catch (error) {
			next(error);
		}
	};

	// The administrators of an organization are named by that of its account
	private administersAccountOf = async (user: IUser, orgId: Id): Promise<boolean> => administersAccount(user, await accountOfOrg(orgId));

	private createOrganization = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const organizationData: CreateOrganizationDto = req.body;
			organizationData.acronym = organizationData.acronym.replace(/ /g, "_").toUpperCase();
			organizationData.orgHash = newUid();
			organizationData.role = "Generic";
			organizationData.buildingId ??= null;
			const { buildingId } = organizationData;
			if (buildingId === null && organizationData.buildingIds?.length) {
				throw new HttpException(req, res, 400, "The main site of the organization is one of its sites");
			}
			const accountId = buildingId === null ? organizationData.accountId ?? null : await accountOfBuilding(buildingId);
			if (accountId === null && buildingId === null) {
				throw new HttpException(req, res, 400, "An organization without sites needs its account (accountId)");
			}
			if (!(await administersAccount(req.user, accountId)) || (await accountWithId(accountId)) === null) {
				throw new HttpException(req, res, 400, `There is no ${buildingId === null ? "account" : "building"} with the indicated id`);
			}
			if (organizationData.accountId !== undefined && organizationData.accountId !== accountId) {
				throw new HttpException(req, res, 400, "The site is not of the account of the organization");
			}
			if (await isMainAccount(accountId)) {
				throw new HttpException(req, res, 400, "The main account of the platform only has its main organization");
			}
			if (await foreignGrant(accountId, organizationData.llmModels)) {
				throw new HttpException(req, res, 400, "The account has no such LLM provider");
			}
			if (!req.user.isPlatformAdmin) this.withoutPlatformSettings(organizationData);
			if (await exitsOrganizationWithName(organizationData.name, accountId)) {
				throw new AlreadyExistingItemException(req, res, "An", "Organization", ["name"], [organizationData.name]);
			}
			if (await exitsOrganizationWithAcronym(organizationData.acronym, accountId)) {
				throw new AlreadyExistingItemException(req, res, "An", "Organization", ["acronym"], [organizationData.acronym]);
			}
			if (!(await isUsersDataCorrect(organizationData.orgAdminArray))) {
				throw new HttpException(req, res, 400, "The login or the email of some user is already taken.");
			}
			const orgId = await insertOrganization(accountId, { ...organizationData, buildingId });
			try {
				await this.completeNewOrganization(orgId, organizationData, req.user);
			} catch (error) {
				// (half made it would be of no use, and its name would be taken)
				await deleteOrganizationById(orgId).catch((failure) =>
					logger.log("error", `The organization ${orgId} could not be removed: %s`, failure instanceof Error ? failure.message : String(failure))
				);
				throw error;
			}
			const message = { message: "Organization created successfully" };
			infoLogger(req, res, 200, message.message);
			res.status(201).send(message);
		} catch (error) {
			next(error);
		}
	};

	// What an organization takes of the machines of the platform is given by the administrator of the platform
	private withoutPlatformSettings = (data: Partial<CreateOrganizationDto>, kept?: IOrganization): void => {
		data.gpuUsageEnabled = kept?.gpuUsageEnabled ?? false;
		delete data.femMonthlyCpuSeconds;
		delete data.femMaxRunningOrg;
		delete data.femMaxRunningGroup;
		delete data.femPool;
	};

	// Its secrets, sites, administrators, and its default group, with the mobile asset if it has a site
	private completeNewOrganization = async (orgId: Id, organizationData: CreateOrganizationDto, creator: IUser): Promise<void> => {
		if (organizationData.telegramEnabled && organizationData.telegramBotToken !== "") {
			const hashedTelegramBotToken = encrypt(organizationData.telegramBotToken);
			organizationData.hashedTelegramBotToken = hashedTelegramBotToken;
			const telegramWebhookSecretToken = newUid();
			organizationData.hashedTelegramWebhookSecretToken = encrypt(telegramWebhookSecretToken);
		}
		await updateOrganizationByProp("id", orgId, organizationData, "create");
		if (organizationData.buildingIds?.length) {
			const main = organizationData.buildingId;
			await setOrgBuildings(orgId, [main, ...organizationData.buildingIds], main, true).catch((error) =>
				logger.log("error", `The sites of the organization ${orgId} were not saved: %s`, error instanceof Error ? error.message : String(error))
			);
		}
		const groupAdminDataArray: CreateGroupAdminDto[] = [];
		// Without administrators, whoever makes it. That of the platform is of those of its own accounts, and not of those of
		// its customers, which it can administer all the same
		const admins = organizationData.orgAdminArray;
		const isIn = (user: IUser) => admins.some((admin) => admin.email.toLowerCase() === user.email.toLowerCase());
		const ownAccount = creator.isPlatformAdmin && (await getAccountUser(await accountOfOrg(orgId), creator.id)) !== undefined;
		if (!isIn(creator) && (admins.length === 0 || ownAccount)) {
			const { firstName, surname, email, login } = creator;
			admins.push({ firstName, surname, email, login, password: "" });
		}
		organizationData.orgAdminArray.forEach((user) => {
			groupAdminDataArray.push({
				firstName: user.firstName,
				surname: user.surname,
				email: user.email,
				roleInGroup: "Admin" as RoleInGroupOption,
			});
		});
		const groupName = defaultOrgGroupName(organizationData.name, organizationData.acronym);
		const defaultOrgGroupAcronym = `${organizationData.acronym
			.replace(/ /g, "_")
			.replace(/"/g, "")
			.toUpperCase()}_GRAL`;
		const defaultOrgGroup = {
			name: groupName,
			acronym: defaultOrgGroupAcronym,
			email: `${organizationData.acronym
				.replace(/ /g, "_")
				.replace(/"/g, "")
				.toLocaleLowerCase()}_general@test.com`,
			telegramChatId: "-111",
			telegramInvitationLink: "http://a.com",
			groupAdminDataArray,
			floorNumber: 0,
			featureIndex: 1,
			natsAccessControl: "Pub & Sub",
			llmEnabled: false,
			gpuUsageEnabled: false,
		};
		const adminIdArray = await addAdminToOrganization(orgId, organizationData.orgAdminArray);
		defaultOrgGroup.groupAdminDataArray.forEach((admin, index) => (admin.userId = adminIdArray[index]));
		const group = await createGroup(orgId, defaultOrgGroup, organizationData.name, true);

		if (organizationData.buildingId !== null) await createMobileAssetOfGroup(group);
	};

	private addUserToOrganization = async (
		req: IRequestWithOrganizationAndUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { organization } = req;
			const orgUserData: CreateUserDto = req.body;
			orgUserData.OrgId = organization.id;
			const existUser = await getUserLoginDatadByEmailOrLogin(orgUserData.email);
			if (!existUser && !(await isUsersDataCorrect([orgUserData])))
				throw new HttpException(
					req,
					res,
					400,
					"The same values of name, login and email of some of the users is already taken."
				);
			let user_msg: IMessage;
			if (!orgUserData.roleInOrg) orgUserData.roleInOrg = "Viewer";
			else {
				if (orgUserData.roleInOrg === "Admin" && !(await this.administersAccountOf(req.user, organization.id))) {
					throw new HttpException(
						req,
						res,
						401,
						"To assign organization admin role to a user, account administrator privileges are needed."
					);
				}
			}
			const orgId = organization.id;
			if (existUser) {
				orgUserData.id = existUser.id;
				const msg_users = await addUsersToOrganizationAndMembersToDefaultOrgGroup(orgId, [orgUserData]);
				user_msg = msg_users[0];
			} else {
				const msg_users = await createOrganizationUsers(organization.id, [orgUserData]);
				orgUserData.id = msg_users[0].id;
				await addOrgUsersToDefaultOrgGroup(orgId, [orgUserData]);
				user_msg = msg_users[0];
			}
			const message = { message: user_msg.message };
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private addUsersToOrganization = async (
		req: IRequestWithOrganizationAndUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { organization } = req;
			const orgUsersData: CreateUserDto[] = req.body.users;
			const mayNameAdmins = await this.administersAccountOf(req.user, organization.id);
			orgUsersData.forEach((user: CreateUserDto) => {
				user.OrgId = organization.id;
				if (!user.roleInOrg) user.roleInOrg = "Viewer";
				else {
					if (!mayNameAdmins && user.roleInOrg === "Admin") {
						throw new HttpException(
							req,
							res,
							401,
							"To assign organization admin role to a user, account administrator privileges are needed."
						);
					}
				}
			});

			const usersIdArray = await getUsersIdByEmailsArray(orgUsersData.map((user) => user.email));
			const emailsArray = usersIdArray.map((user) => user.email);
			const existingUserArray: CreateUserDto[] = [];
			orgUsersData.forEach((orgUser) => {
				const orgIndex = emailsArray.indexOf(orgUser.email);
				if (orgIndex !== -1) {
					orgUser.id = usersIdArray[orgIndex].id;
					existingUserArray.push(orgUser);
				}
			});
			const nonExistingUserArray = orgUsersData.filter((user) => emailsArray.indexOf(user.email) === -1);

			let numUsersCreated = 0;
			let numUsersAddedToOrg = 0;
			const orgId = organization.id;
			if (nonExistingUserArray.length !== 0) {
				if (!(await isUsersDataCorrect(nonExistingUserArray)))
					throw new HttpException(
						req,
						res,
						400,
						"The same values of name, login and email of some of the users is already taken."
					);
				const msg_users = await createOrganizationUsers(orgId, nonExistingUserArray);
				msg_users.forEach((msg, index) => (nonExistingUserArray[index].id = msg.id));
				await addOrgUsersToDefaultOrgGroup(organization.id, nonExistingUserArray);
				numUsersCreated = msg_users.filter((msg) => msg.message === "User created").length;
				numUsersAddedToOrg = numUsersCreated;
			}

			if (existingUserArray.length !== 0) {
				const msg_users = await addUsersToOrganizationAndMembersToDefaultOrgGroup(orgId, existingUserArray);
				numUsersAddedToOrg += msg_users.filter((msg) => msg.message === "User added to organization").length;
			}
			const message = `${numUsersAddedToOrg} users added to org and ${numUsersCreated} new users created`;
			res.status(200).send({ message });
		} catch (error) {
			next(error);
		}
	};

	private removeUserFromOrganization = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { organization } = req;
			const { propName, propValue } = req.params;
			if (!this.isValidUserPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const user = await getOrganizationUserByProp(organization.id, propName, propValue);
			if (!user) throw new ItemNotFoundException(req, res, "The user", propName, propValue);
			if (user.isPlatformAdmin) {
				throw new HttpException(req, res, 403, "A platform administrator user cannot be removed from an org.");
			}
			const groupsArray = await getGroupsOfOrgIdWhereUserIdIsMember(organization.id, user.userId);
			if (groupsArray.length !== 0) {
				const groupMember = await getGroupMemberByProp(groupsArray[0], "id", user.userId);
				await removeMembersInGroupsArray(groupsArray, [groupMember]);
			}
			await removeUsersFromOrganization(organization.id, [user.userId]);
			const message = { message: `User removed from the organization` };
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private removeOrganizationUsers = async (
		req: IRequestWithOrganizationAndUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { whoToRemove } = req.params;
			if (!this.isValidWhoToRemove(whoToRemove)) throw new InvalidPropNameExeception(req, res, whoToRemove);
			const { organization } = req;
			if (whoToRemove === "allUsers" && !(await this.administersAccountOf(req.user, organization.id))) {
				throw new HttpException(
					req,
					res,
					401,
					"To remove organization admin users, account administrator privileges are needed."
				);
			}
			const usersArray = await getOrganizationUsersWithPlatformAdmin(organization.id);
			const groupsArray = await getAllGroupsInOrganization(organization.id);
			if (groupsArray.length !== 0) {
				for (const group of groupsArray) {
					const groupMembers = await getGroupMembers(group);
					let groupMembersToRemove: IGroupMember[] = [];
					if (whoToRemove === "allUsers" || whoToRemove === "allNotOrgAdminUsers") {
						groupMembersToRemove = [...groupMembers];
					} else {
						groupMembersToRemove = groupMembers.filter((member) => member.roleInGroup !== "Admin");
					}
					await removeMembersInGroup(group, groupMembersToRemove);
				}
			}

			let usersIdArray: Id[];
			if (whoToRemove === "allUsers") {
				usersIdArray = usersArray.filter((user) => !user.isPlatformAdmin).map((user) => user.userId);
			} else {
				usersIdArray = usersArray.filter((user) => user.roleInOrg !== "Admin").map((user) => user.userId);
			}
			await removeUsersFromOrganization(organization.id, usersIdArray);
			const message = { message: `Users removed from the organization` };
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private updateUserInOrganizationByProp = async (
		req: IRequestWithOrganizationAndUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { organization } = req;
			const { propName, propValue } = req.params;
			if (!this.isValidUserPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const existUserInOrg = await getOrganizationUserWithPlatformAdminByProp(
				organization.id,
				propName,
				propValue
			);
			if (!existUserInOrg) throw new ItemNotFoundException(req, res, "The user", propName, propValue);
			const userInOrgData: UserInOrgToUpdateDto = req.body;
			if (userInOrgData.roleInOrg) {
				if (userInOrgData.roleInOrg === "Admin" && !(await this.administersAccountOf(req.user, organization.id))) {
					throw new HttpException(
						req,
						res,
						401,
						"To assign organization admin role to a user, account administrator privileges are needed."
					);
				}
				if (!req.user.isPlatformAdmin && existUserInOrg.isPlatformAdmin) {
					throw new HttpException(
						req,
						res,
						401,
						"The role in the org of the platform administrator only can be modify by himself."
					);
				}
				if (userInOrgData.roleInOrg !== existUserInOrg.roleInOrg) {
					await changeUserRoleInOrganization(
						organization.id,
						existUserInOrg.userId,
						userInOrgData.roleInOrg
					);
					await updateOrgUserRoleInDefaultOrgGroup(organization.id, existUserInOrg, userInOrgData.roleInOrg);
				}
			}
			const message = { message: `User role in org updated succesfully.` };
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private getUserInOrganizationByProp = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { organization } = req;
			const { propName, propValue } = req.params;
			if (!this.isValidUserPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const user = await getOrganizationUserByProp(organization.id, propName, propValue);
			if (!user) throw new ItemNotFoundException(req, res, "The user", propName, propValue);
			if (user.lastSeenAtAge) user.lastSeenAtAge = generateLastSeenAtAgeString(user.lastSeenAtAge);
			res.status(200).json(user);
		} catch (error) {
			next(error);
		}
	};

	private getOrganizationUsers = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { organization } = req;
			const users = await getOrganizationUsers(organization.id);
			users.forEach((user) => {
				user.lastSeenAtAge = generateLastSeenAtAgeString(user.lastSeenAtAge);
			});
			res.status(200).json(users);
		} catch (error) {
			next(error);
		}
	};

	private getAllOrganization = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const organizations = req.user.isPlatformAdmin
				? await getOrganizations()
				: await getOrganizationsOfAccounts(await accountsAdministeredBy(req.user));
			res.status(200).send(organizations);
		} catch (error) {
			next(error);
		}
	};

	private modifyOrganizationByProp = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidOrganizationPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const orgDataToUpdate: UpdateOrganizationDto = req.body;
			const oldOrganizationData = await getOrganizationFullInfoByProp(propName, propValue);
			if (!oldOrganizationData)
				throw new ItemNotFoundException(req, res, "The organization", propName, propValue);
			if (orgDataToUpdate.buildingId && (await accountOfBuilding(orgDataToUpdate.buildingId)) !== oldOrganizationData.accountId) {
				throw new HttpException(req, res, 400, "There is no building with the indicated buildingId");
			}
			if (await foreignGrant(oldOrganizationData.accountId, orgDataToUpdate.llmModels)) {
				throw new HttpException(req, res, 400, "The account has no such LLM provider");
			}
			if (!req.user.isPlatformAdmin) this.withoutPlatformSettings(orgDataToUpdate, oldOrganizationData);
			const newOrganizationData = { ...oldOrganizationData, ...orgDataToUpdate, role: oldOrganizationData.role };
			if (orgDataToUpdate.telegramEnabled) {
				if (orgDataToUpdate.changeTelegramSettings) {
					const hashedTelegramBotToken = encrypt(orgDataToUpdate.telegramBotToken);
					newOrganizationData.hashedTelegramBotToken = hashedTelegramBotToken;
					const telegramWebhookSecretToken = newUid();
					newOrganizationData.hashedTelegramWebhookSecretToken = encrypt(telegramWebhookSecretToken);
				} else {
					newOrganizationData.hashedTelegramBotToken = oldOrganizationData.hashedTelegramBotToken;
					newOrganizationData.hashedTelegramWebhookSecretToken =
						oldOrganizationData.hashedTelegramWebhookSecretToken;
				}
			}
			await updateOrganizationByProp(propName, propValue, newOrganizationData);
			res.status(200).json({ message: `Organization updated successfully` });
		} catch (error) {
			next(error);
		}
	};

	private deleteOrganizationByProp = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidOrganizationPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const organization = await getOrganizationByProp(propName, propValue);
			if (!organization) throw new ItemNotFoundException(req, res, "The Organization", propName, propValue);
			if (organization.role === "Main") throw new HttpException(req, res, 400, "Main organization can not be deleted");
			await deleteOrganizationById(organization.id);
			await natsClient.jsPublish("org", "delete", organization.id);
			// the history of alarms and approvals of its groups (deleted with it)
			await deleteHistoryOfOrg(organization.id);
			const bucketFolder = `org_data/org_${organization.id}`;
			await removeFilesFromBucketFolder(bucketFolder);
			res.status(200).json({ message: `Organization deleted successfully` });
		} catch (error) {
			next(error);
		}
	};

	private isValidOrganizationPropName = (propName: string) => {
		const validPropName = ["id"]; // (the names are of each account: two organizations may have the same one)
		return validPropName.indexOf(propName) !== -1;
	};

	private isValidUserPropName = (propName: string) => {
		const validPropName = ["id", "login", "email"];
		return validPropName.indexOf(propName) !== -1;
	};

	private isValidWhoToRemove = (whoToRemove: string) => {
		const validWhoToRemove = ["allUsers", "allNotOrgAdminUsers", "allNotGroupsAdminUsers"];
		return validWhoToRemove.indexOf(whoToRemove) !== -1;
	};
}

export default OrganizationController;