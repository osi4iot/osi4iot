// The accounts and their users (docs/arquitectura_cuentas.md §14.5)
//
//   GET    /accounts/user_managed/                 those the user administers (all, for the administrator of the platform)
//   GET    /account/:accountId
//   POST   /account                                { name, acronym, admins? }              administrator of the platform
//   PATCH  /account/:accountId                     { name, acronym }                       administrator of the platform
//   DELETE /account/:accountId                     without organizations or sites          administrator of the platform
//   GET    /account/:accountId/users
//   POST   /account/:accountId/users               { users, role? }
//   PATCH  /account/:accountId/user/:userId        { role }                                administrator of the platform
//   DELETE /account/:accountId/user/:userId        out of its organizations and groups too
//
// Only the administrator of the platform names or removes administrators of an account. Those of an account do not change
// the data nor the password of a user: it may be of other accounts.
import { NextFunction, Request, Response, Router } from "express";
import { nanoid } from "nanoid";
import HttpException from "../../exceptions/HttpException";
import IController from "../../interfaces/controller.interface";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import { accountAdminAuth } from "../../middleware/accountAuth.middleware";
import { superAdminAuth, userAuth } from "../../middleware/auth.middleware";
import validationMiddleware from "../../middleware/validation.middleware";
import generateLastSeenAtAgeString from "../../utils/helpers/generateLastSeenAtAgeString";
import infoLogger from "../../utils/logger/infoLogger";
import { baseMapsFolder, forgetBaseMaps } from "../baseMap/baseMapAccess";
import { removeFilesFromBucketFolder } from "../digitalTwin/digitalTwinDAL";
import CreateUserDto from "../user/interfaces/User.dto";
import { isUsersDataCorrect } from "../user/userDAL";
import { AccountDto, AccountRoleDto, AccountUsersDto, CreateAccountDto } from "./account.dto";
import {
	accountsAdministeredBy,
	addUsersToAccount,
	deleteAccount,
	getAccount,
	getAccounts,
	getAccountUser,
	getAccountUsers,
	insertAccount,
	removeUserFromAccount,
	setRoleInAccount,
	updateAccount,
} from "./accountDAL";

type Handler = (req: IRequestWithUser, res: Response) => Promise<void>;

const acronymOf = (text: string): string => text.trim().replace(/ /g, "_").toUpperCase();

class AccountController implements IController {
	public path = "/account";

	public router = Router();

	constructor() {
		this.router
			.get(`${this.path}s/user_managed/`, userAuth, this.route(this.list))
			.get(`${this.path}/:accountId`, accountAdminAuth, this.route(this.get))
			.post(this.path, superAdminAuth, validationMiddleware<CreateAccountDto>(CreateAccountDto), this.route(this.create))
			.patch(`${this.path}/:accountId`, superAdminAuth, accountAdminAuth, validationMiddleware<AccountDto>(AccountDto), this.route(this.update))
			.delete(`${this.path}/:accountId`, superAdminAuth, accountAdminAuth, this.route(this.remove))
			.get(`${this.path}/:accountId/users`, accountAdminAuth, this.route(this.listUsers))
			.post(
				`${this.path}/:accountId/users`,
				accountAdminAuth,
				validationMiddleware<AccountUsersDto>(AccountUsersDto),
				this.route(this.addUsers)
			)
			.patch(
				`${this.path}/:accountId/user/:userId`,
				superAdminAuth,
				accountAdminAuth,
				validationMiddleware<AccountRoleDto>(AccountRoleDto),
				this.route(this.changeRole)
			)
			.delete(`${this.path}/:accountId/user/:userId`, accountAdminAuth, this.route(this.removeUser));
	}

	private route =
		(handler: Handler) =>
		async (req: Request, res: Response, next: NextFunction): Promise<void> => {
			try {
				await handler(req as IRequestWithUser, res);
			} catch (error) {
				next(error);
			}
		};

	private done = (req: Request, res: Response, message: string, more: object = {}): void => {
		infoLogger(req, res, 200, message);
		res.status(200).json({ message, ...more });
	};

	private checkUsers = async (req: Request, res: Response, users: CreateUserDto[]): Promise<void> => {
		// (only what an invitation needs)
		users.forEach((user) => {
			delete user.natsNkey;
			delete user.isPlatformAdmin;
		});
		if (!(await isUsersDataCorrect(users))) throw new HttpException(req, res, 400, "The login of some user is already taken.");
	};

	private list: Handler = async (req, res) => {
		res.status(200).json(await getAccounts(await accountsAdministeredBy(req.user)));
	};

	private get: Handler = async (req, res) => {
		res.status(200).json(await getAccount(Number(req.params.accountId)));
	};

	private create: Handler = async (req, res) => {
		const { name, acronym, admins } = req.body as CreateAccountDto;
		if (admins?.length) await this.checkUsers(req, res, admins);
		const uid = nanoid(20).replace(/-/g, "x").replace(/_/g, "X");
		const accountId = await insertAccount(uid, name.trim(), acronymOf(acronym));
		if (admins?.length) await addUsersToAccount(accountId, admins, "Admin");
		this.done(req, res, "The account has been created", { accountId });
	};

	private update: Handler = async (req, res) => {
		const { name, acronym } = req.body as AccountDto;
		await updateAccount(Number(req.params.accountId), name.trim(), acronymOf(acronym));
		this.done(req, res, "The account has been updated");
	};

	private remove: Handler = async (req, res) => {
		const account = await getAccount(Number(req.params.accountId));
		if (account.isMain) throw new HttpException(req, res, 400, "The main account of the platform cannot be deleted");
		if (account.numOrganizations || account.numSites) {
			throw new HttpException(req, res, 409, "The account still has organizations or sites: delete them first");
		}
		await deleteAccount(account.id);
		await removeFilesFromBucketFolder(baseMapsFolder(account.id));
		forgetBaseMaps(account.id);
		this.done(req, res, "The account has been deleted");
	};

	private listUsers: Handler = async (req, res) => {
		const users = await getAccountUsers(Number(req.params.accountId));
		users.forEach((user) => {
			user.lastSeenAtAge = generateLastSeenAtAgeString(user.lastSeenAtAge);
		});
		res.status(200).json(users);
	};

	// (the answer is the same whether the platform had the user or not: it may be of another account)
	private addUsers: Handler = async (req, res) => {
		const { users, role = "Member" } = req.body as AccountUsersDto;
		if (role === "Admin" && !req.user.isPlatformAdmin) {
			throw new HttpException(req, res, 403, "Only the administrator of the platform names those of an account");
		}
		await this.checkUsers(req, res, users);
		await addUsersToAccount(Number(req.params.accountId), users, role);
		this.done(req, res, users.length === 1 ? "The user is in the account" : `The ${users.length} users are in the account`);
	};

	private userOf = async (req: IRequestWithUser, res: Response) => {
		const { userId } = req.params;
		const user = /^[1-9]\d{0,14}$/.test(userId) ? await getAccountUser(Number(req.params.accountId), Number(userId)) : undefined;
		if (!user) throw new HttpException(req, res, 404, "The user is not of the account");
		return user;
	};

	private changeRole: Handler = async (req, res) => {
		await this.userOf(req, res);
		await setRoleInAccount(Number(req.params.accountId), Number(req.params.userId), (req.body as AccountRoleDto).role);
		this.done(req, res, "The role of the user has been changed");
	};

	private removeUser: Handler = async (req, res) => {
		const user = await this.userOf(req, res);
		if (!req.user.isPlatformAdmin && (user.role === "Admin" || user.isPlatformAdmin)) {
			throw new HttpException(req, res, 403, "Only the administrator of the platform removes those of an account");
		}
		await removeUserFromAccount(Number(req.params.accountId), Number(req.params.userId));
		this.done(req, res, "The user has been removed from the account");
	};
}

export default AccountController;
