import { type Id, isId, newRouter } from "../../types/id";
import { NextFunction, Request, Response } from "express";
import IController from "../../interfaces/controller.interface";
import validationMiddleware from "../../middleware/validation.middleware";
import { adminForSomeOrganizationAuth, superAdminAuth } from "../../middleware/auth.middleware";
import CreateUserDto from "../user/interfaces/User.dto";
import {
	changeUserPassword,
	createGlobalUsers,
	deleteGlobalUser,
	getGlobalUsers,
	getPlatformStatistics,
	getUserByProp,
	getUsersIdByEmailsArray,
	isUsersDataCorrect,
	updateGlobalUser
} from "../user/userDAL";
import ItemNotFoundException from "../../exceptions/ItemNotFoundException";
import generateLastSeenAtAgeString from "../../utils/helpers/generateLastSeenAtAgeString";
import InvalidPropNameExeception from "../../exceptions/InvalidPropNameExeception";
import { cleanEmailNotificationChannelForGroupsArray, getGroupsWhereUserIdIsMember } from "../group/groupDAL";
import CreateGlobalUsersArrayDto from "../user/interfaces/GlobalUsersArray.dto";
import TelegramLinkDto from "../user/interfaces/TelegramLink.dto";
import { getTelegramApprover, getTelegramGroupMember, linkTelegramUser, groupRoleOfLogin, reachOfLogin } from "../user/telegramLinkDAL";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import HttpException from "../../exceptions/HttpException";
import infoLogger from "../../utils/logger/infoLogger";

class ApplicationController implements IController {
	public path = "/application";

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.get(
				`${this.path}/statistics/`,
				superAdminAuth,
				this.getPlatformStatistics
			)
			.get(
				`${this.path}/global_users/`,
				adminForSomeOrganizationAuth,
				this.getGlobalUsers
			)
			.get(
				`${this.path}/global_user/:propName/:propValue`,
				superAdminAuth,
				this.getGlobalUserByProp
			)
			.delete(
				`${this.path}/global_user/:propName/:propValue`,
				superAdminAuth,
				this.deleteGlobalUserByProp
			)
			.patch(
				`${this.path}/global_user/:propName/:propValue`,
				superAdminAuth,
				validationMiddleware<CreateUserDto>(CreateUserDto, true),
				this.updateGlobalUserByProp
			)
			.post(
				`${this.path}/global_user/`,
				superAdminAuth,
				validationMiddleware<CreateUserDto>(CreateUserDto),
				this.createGlobalUser
			)
			.post(
				`${this.path}/global_users/`,
				superAdminAuth,
				validationMiddleware<CreateGlobalUsersArrayDto>(CreateGlobalUsersArrayDto),
				this.createGlobalUsers
			)
			// For pipelines (it reads the organizations' Telegram bots): the "/link <code>"
			// of a user, and who may decide an Approval node's request from Telegram
			.post(
				`${this.path}/telegram_link/`,
				superAdminAuth,
				validationMiddleware<TelegramLinkDto>(TelegramLinkDto),
				this.linkTelegramUser
			)
			.get(
				`${this.path}/telegram_approver/:groupId/:telegramUserId`,
				superAdminAuth,
				this.getTelegramApprover
			)
			// who writes to the chat of a group's digital twin from Telegram (the chat channels of pipelines)
			.get(
				`${this.path}/telegram_member/:groupId/:telegramUserId`,
				superAdminAuth,
				this.getTelegramGroupMember
			)
			// the role of a user in a group: who may act on the alarms and requests of the viewer (pipelines)
			.get(`${this.path}/group_role/:groupId/:login`, superAdminAuth, this.getGroupRole)
			.get(`${this.path}/group_reach/:groupId/:login`, superAdminAuth, this.getGroupReach)
	}

	private linkTelegramUser = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const linkData: TelegramLinkDto = req.body;
			const userName = await linkTelegramUser(linkData.code, linkData.telegramUserId, linkData.telegramUsername ?? "");
			if (userName === null) {
				throw new HttpException(req, res, 404, "The link code is not valid or has expired");
			}
			infoLogger(req, res, 200, `Telegram account linked to user ${userName}`);
			res.status(200).send({ userName });
		} catch (error) {
			next(error);
		}
	};

	private getTelegramApprover = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const groupId = req.params.groupId;
			const telegramUserId = Number(req.params.telegramUserId);
			if (!Number.isSafeInteger(telegramUserId) || telegramUserId <= 0) {
				throw new HttpException(req, res, 400, "Invalid group or Telegram user id");
			}
			const userName = await getTelegramApprover(groupId, telegramUserId, this.twinAsked(req));
			res.status(200).send({ userName });
		} catch (error) {
			next(error);
		}
	};

	// ?digitalTwinId=: the one where pipelines asks for the role, which a role by folders may not reach
	private twinAsked = (req: Request): Id | null => (isId(req.query.digitalTwinId) ? req.query.digitalTwinId : null);

	private getGroupReach = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { groupId, login } = req.params;
			if (!isId(groupId) || !login || login.length > 190) throw new HttpException(req, res, 400, "Invalid group or user");
			res.status(200).send(await reachOfLogin(groupId, login));
		} catch (error) {
			next(error);
		}
	};

	private getGroupRole = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const groupId = req.params.groupId;
			const login = String(req.params.login ?? "");
			if (login === "" || login.length > 190) {
				throw new HttpException(req, res, 400, "Invalid group or user");
			}
			res.status(200).send(await groupRoleOfLogin(groupId, login, this.twinAsked(req)));
		} catch (error) {
			next(error);
		}
	};

	private getTelegramGroupMember = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const groupId = req.params.groupId;
			const telegramUserId = Number(req.params.telegramUserId);
			if (!Number.isSafeInteger(telegramUserId) || telegramUserId <= 0) {
				throw new HttpException(req, res, 400, "Invalid group or Telegram user id");
			}
			const userName = await getTelegramGroupMember(groupId, telegramUserId, this.twinAsked(req));
			res.status(200).send({ userName });
		} catch (error) {
			next(error);
		}
	};

	private getPlatformStatistics = async (
		req: Request,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const statistics = await getPlatformStatistics();
			res.status(200).send(statistics);
		} catch (error) {
			next(error);
		}
	};

	private createGlobalUser = async (
		req: Request,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const userData: CreateUserDto = req.body;
			let message: { message: string };
			const existUser = await getUserByProp("email", userData.email);
			if (!existUser) {
				if (!(await isUsersDataCorrect([userData])))
					throw new HttpException(req, res, 400, "The login of the user is already taken.");
				await createGlobalUsers([userData]);
				message = { message: `A new global user has been created` };
			} else {
				message = { message: `The user with email: ${userData.email} already exist` };
			}

			infoLogger(req, res, 200, message.message);

			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private createGlobalUsers = async (
		req: Request,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const globalUsersData: CreateUserDto[] = req.body.users;
			const usersIdArray = await getUsersIdByEmailsArray(globalUsersData.map(user => user.email));
			const emailsArray = usersIdArray.map(user => user.email);
			const existingUserArray: CreateUserDto[] = [];
			globalUsersData.forEach(user => {
				const orgIndex = emailsArray.indexOf(user.email);
				if (orgIndex !== -1) {
					existingUserArray.push(user);
				}
			})
			const nonExistingUsersArray = globalUsersData.filter(user => emailsArray.indexOf(user.email) === -1);

			let message: { message: string };
			if (nonExistingUsersArray.length !== 0) {
				if (!(await isUsersDataCorrect(nonExistingUsersArray)))
					throw new HttpException(
						req,
						res,
						400,
						"The same values of name, login and email of some of the users is already taken."
					)
				const msg_users = await createGlobalUsers(nonExistingUsersArray);
				const globalUsersCreated = msg_users.filter(msg => msg.message === "User created");
				const numNewGlobalUsers = globalUsersCreated.length;
				const numExistingUsers = existingUserArray.length;
				const numFailures = nonExistingUsersArray.length - numNewGlobalUsers;
				if (globalUsersData.length === numNewGlobalUsers) {
					message = { message: `${numNewGlobalUsers} new global users have been created.` };
				} else {
					if (numFailures === 0) {
						message = { message: `Only ${numNewGlobalUsers} new global users have been created but ${numExistingUsers} users already exist` };
					} else {
						message = { message: `Number of failures: ${numFailures}; new global users created: ${numNewGlobalUsers}; already existing users: ${numExistingUsers}` };
					}
				}

			} else {
				message = { message: `All the entered values for new users already exist` };
			}
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private getGlobalUsers = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const users = await getGlobalUsers(req.user);
			users.forEach(user => {
				user.lastSeenAtAge = generateLastSeenAtAgeString(user.lastSeenAtAge);
			});
			res.status(200).send(users);
		} catch (error) {
			next(error);
		}
	};

	private getGlobalUserByProp = async (
		req: Request,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidUserPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const user = await getUserByProp(propName, propValue);
			if (!user) throw new ItemNotFoundException(req, res, "The user", propName, propValue);
			if (user.lastSeenAtAge) user.lastSeenAtAge = generateLastSeenAtAgeString(user.lastSeenAtAge);
			res.status(200).json(user);
		} catch (error) {
			next(error);
		}
	};

	private updateGlobalUserByProp = async (
		req: Request,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidUserPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const userData: CreateUserDto = req.body;
			const existUser = await getUserByProp(propName, propValue);
			if (!existUser) throw new ItemNotFoundException(req, res, "The user", propName, propValue);
			if (userData.password && userData.password !== "") {
				await changeUserPassword(existUser.id, userData.password);
			}
			const newUserData = { ...existUser, ...userData };
			await updateGlobalUser(newUserData);
			const message = { message: "Global user updated successfully" }
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private deleteGlobalUserByProp = async (
		req: Request,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidUserPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const user = await getUserByProp(propName, propValue);
			if (!user) throw new ItemNotFoundException(req, res, "The user", propName, propValue);
			const groupsArray = await getGroupsWhereUserIdIsMember(user.id);
			await cleanEmailNotificationChannelForGroupsArray(user.email, groupsArray);
			await deleteGlobalUser(user.id);
			res.status(200).json({ message: "User deleted" });
		} catch (error) {
			next(error);
		}
	};

	private isValidUserPropName = (propName: string) => {
		const validPropName = ["id", "login", "email"];
		return validPropName.indexOf(propName) !== -1;
	}

}

export default ApplicationController;
