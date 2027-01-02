import { levelsOfRequest, seenByUser } from "../groupRole/userFolders";
import { getAssetsByGroupsIdArray } from "../asset/assetDAL";
import { getSensorsByGroupsIdArray } from "../sensor/sensorDAL";
import { getDigitalTwinsByGroupsIdArray } from "../digitalTwin/digitalTwinDAL";
import type { Id } from "../../types/id";
import { newRouter } from "../../types/id";
import { accountsAdministeredBy, getAccounts } from "../account/accountDAL";
import { NextFunction, Request, Response } from "express";
import passport from "passport";
import jwt from "jsonwebtoken";
import HttpException from "../../exceptions/HttpException";
import IController from "../../interfaces/controller.interface";
import validationMiddleware from "../../middleware/validation.middleware";
import LoginDto from "./login.dto";
import CreateChangePasswordDto from "./changePassword.dto";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import passportInitialize from "../../config/passportHandler";
import { userAuth, registerAuth, superAdminAuth } from "../../middleware/auth.middleware";
import UserRegisterDto from "./userRegister.dto";
import {
	changeUserPassword,
	getUserLoginDatadByEmailOrLogin,
	isUserProfileDataCorrect,
	updateOrganizationUser,
	updateUserProfileById,
	updateUserTimezoneById,
	userHasBeenSeen,
} from "../user/userDAL";
import IUser from "../user/interfaces/User.interface";
import RefreshTokenToDisableDto from "./refreshTokenToDisableDTO";
import {
	deleteRefreshToken,
	deleteRefreshTokenById,
	deleteUserRefreshTokens,
	exitsRefreshToken,
	getAllRefreshTokens,
	getRefreshTokenByUserId,
	insertRefreshToken,
	updateRefreshToken
} from "./authenticationDAL";
import { getNumOrganizations, getOrganizationsManagedByUserId, getSessionOrganizations } from "../organization/organizationDAL";
import { getAllGroupsInOrgArray, getGroupsManagedByUserId, getNumGroups} from "../group/groupDAL";
import IComponentsManagedByUser from "./ComponentsManagedByUser.interface";
import generateLastSeenAtAgeString from "../../utils/helpers/generateLastSeenAtAgeString";
import CreateUserDto from "../user/interfaces/User.dto";
import UserProfileDto from "../user/interfaces/UserProfile.dto";
import { verifyPassword } from "../../utils/helpers/password";
import process_env from "../../config/api_config";
import {
	getNumAssets,
	getNumAssetsByGroupsIdArray
} from "../asset/assetDAL";
import { getNumSensors, getNumSensorsByGroupsIdArray } from "../sensor/sensorDAL";
import { getNumDigitalTwins, getNumDigitalTwinsByGroupsIdArray } from "../digitalTwin/digitalTwinDAL";
import { getNumMLModelsByGroupsIdArray } from "../ml_model/ml_modelDAL";
import infoLogger from "../../utils/logger/infoLogger";
import { canonicalTimeZone } from "../../utils/validators/isTimeZone";
import { createTelegramLinkCode, getTelegramLink, unlinkTelegramUser } from "../user/telegramLinkDAL";

interface IJwtPayload {
	id: string;
	email: string;
	action: string;
	iat: number;
	exp: number;
}

interface ILoginOutput {
	userName: string;
	accessToken: string;
	refreshToken: string;
	expirationDate: string;
}

class AuthenticationController implements IController {
	public path = "/auth";

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		passportInitialize();
		this.router.post(`${this.path}/login`, validationMiddleware<LoginDto>(LoginDto), this.userLogin);
		this.router.patch(`${this.path}/register`, registerAuth, validationMiddleware<UserRegisterDto>(UserRegisterDto), this.userRegister);
		this.router.get(`${this.path}/user_data_for_register`, registerAuth, this.getUserRegisterData);
		this.router.get(`${this.path}/user_profile`, userAuth, this.getUserProfile);
		this.router.patch(`${this.path}/user_profile`, userAuth, validationMiddleware<UserProfileDto>(UserProfileDto), this.updateUserProfile);
		this.router.patch(
			`${this.path}/change_password`,
			userAuth,
			validationMiddleware<CreateChangePasswordDto>(CreateChangePasswordDto),
			this.changePassword
		);

		this.router.get(`${this.path}/refresh_tokens/`, superAdminAuth, this.getRefreshTokens);
		this.router.post(`${this.path}/update_token/`, this.refreshToken);
		this.router.delete(`${this.path}/disable_refresh_token/`, superAdminAuth, validationMiddleware<RefreshTokenToDisableDto>(RefreshTokenToDisableDto), this.disableRefreshToken);
		this.router.delete(`${this.path}/disable_refresh_token_by_id/:refreshTokenId`, superAdminAuth, this.disableRefreshTokenById);
		this.router.delete(`${this.path}/disable_user_refresh_tokens/:userId`, superAdminAuth, this.disableUsersRefreshToken);
		this.router.get(`${this.path}/user_managed_components`, userAuth, this.numComponentsManagedByUser);
		// The organizations to work in, with their accounts: one of them is chosen when signing in
		this.router.get(`${this.path}/session_organizations`, userAuth, this.sessionOrganizations);
		// Link of the user's Telegram account (for the Approval nodes): a one-time code to send to the bot
		this.router.post(`${this.path}/telegram_link_code`, userAuth, this.createTelegramLinkCode);
		this.router.delete(`${this.path}/telegram_link`, userAuth, this.unlinkTelegram);
	}

	private generateNewRefreshToken = (user: IUser) => {
		const payloadRefreshToken = {
			id: user.id,
			email: user.email,
			action: "refresh_token"
		};

		const algorithm = 'HS256' as jwt.Algorithm;
		const refreshToken = jwt.sign({ ...payloadRefreshToken }, process_env.REFRESH_TOKEN_SECRET, {
			algorithm,
			expiresIn: parseInt(process_env.REFRESH_TOKEN_LIFETIME, 10)
		});

		return refreshToken;

	}

	private generateLoginOutput = async (user: IUser): Promise<ILoginOutput> => {
		const payloadAccessToken = {
			id: user.id,
			email: user.email,
			action: "access"
		};

		const algorithm = "HS256" as jwt.Algorithm;
		const accessToken = jwt.sign({ ...payloadAccessToken }, process_env.ACCESS_TOKEN_SECRET, {
			algorithm,
			expiresIn: parseInt(process_env.ACCESS_TOKEN_LIFETIME, 10)
		});
		const decodedAccessToken = jwt.decode(accessToken) as IJwtPayload;
		const expirationDate = (new Date(decodedAccessToken.exp * 1000)).toString();

		const existentRefreshToken = await getRefreshTokenByUserId(user.id);
		let refreshToken;
		if (existentRefreshToken) {
			const decodedRefreshToken = jwt.decode(existentRefreshToken.token) as IJwtPayload;
			const refreshTokenExpirationDate = new Date(decodedRefreshToken.exp * 1000);
			const timeframe = parseInt(process_env.REFRESH_TOKEN_LIFETIME, 10) * 0.1;
			const accessTokenLifeTime = parseInt(process_env.ACCESS_TOKEN_LIFETIME, 10);
			const nextRefreshDate = new Date(Date.now() + (accessTokenLifeTime - timeframe) * 1000);
			refreshToken = existentRefreshToken.token;
			if (refreshTokenExpirationDate > nextRefreshDate) refreshToken = existentRefreshToken.token;
			else {
				refreshToken = this.generateNewRefreshToken(user);
				// two devices renewing at the same time: the second one gets the token the first one stored
				if (!(await updateRefreshToken(existentRefreshToken.token, refreshToken))) {
					refreshToken = (await getRefreshTokenByUserId(user.id))?.token ?? refreshToken;
				}
			}
		} else {
			refreshToken = this.generateNewRefreshToken(user);
			await insertRefreshToken(user.id, refreshToken);
		}

		await userHasBeenSeen(user.id);
		const loginOutput: ILoginOutput = {
			userName: user.login,
			accessToken,
			refreshToken,
			expirationDate
		};

		return loginOutput;
	}

	private userLogin = (req: Request, res: Response, next: NextFunction): void => {
		passport.authenticate(
			"local-login",
			{ session: false },
			async (err: any, user: any): Promise<Response | void> => {
				if (err || !user) {
					const errorMessage = "User credentials not correct.";
					return next(new HttpException(req, res, 400, errorMessage));
				}

				try {
					const loginOutput = await this.generateLoginOutput(user);
					const message = `User with username=${loginOutput.userName} has been logged in successfully.`
					infoLogger(req, res, 200, message);
					return res.status(200).json(loginOutput);
				} catch (error) {
					return next(error);
				}
			}
		)(req, res);
	};

	private userRegister = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { user } = req;
			const registerDto: UserRegisterDto = req.body;
			if (user.email !== registerDto.email) {
				const errorMessage = "The email indicated not match with the user email in database";
				throw new HttpException(req, res, 400, errorMessage);
			}
			registerDto.userId = user.id;
			await updateOrganizationUser(registerDto);
			await changeUserPassword(user.id, registerDto.password);
			const okMessage = `A user with username: ${registerDto.login} has been registered successfully`;
			infoLogger(req, res, 200, okMessage);
			res.status(200).json({ message: okMessage });
		} catch (error) {
			return next(error);
		}

	};

	private getUserRegisterData = (req: IRequestWithUser, res: Response, next: NextFunction) => {
		try {
			const { user } = req;
			const userData = {
				firstName: user.firstName,
				surname: user.surname,
				login: user.login,
				email: user.email
			}
			res.status(200).json(userData);
		} catch (error) {
			return next(error);
		}
	};

	private getUserProfile = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { user } = req;
			const telegramLink = await getTelegramLink(user.id);
			const userData = {
				userId: user.id,
				firstName: user.firstName,
				surname: user.surname,
				email: user.email,
				login: user.login,
				timezone: user.timezone ?? "",
				...telegramLink,
			}
			res.status(200).json(userData);
		} catch (error) {
			return next(error);
		}
	};

	private updateUserProfile = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { user } = req;
			const userData: UserProfileDto = req.body;
			userData.id = userData.userId;
			if (!(
				user.id === userData.id &&
				user.firstName === userData.firstName &&
				user.surname === userData.surname &&
				user.email === userData.email &&
				user.login === userData.login
			)) {
				const isUpdateUserDataCorrect = await isUserProfileDataCorrect(userData);
				if (!isUpdateUserDataCorrect)
					throw new HttpException(req, res, 400, "The entered values of name, login and email already exists for another user.")
				await updateUserProfileById(userData as CreateUserDto);
			}
			if (userData.timezone !== undefined) {
				const timezone = canonicalTimeZone(userData.timezone) ?? "";
				if (timezone !== (user.timezone ?? "")) await updateUserTimezoneById(user.id, timezone);
			}
			const message = { message: `User profile with username: ${user.login} updated succesfully` };
			infoLogger(req, res, 200, message.message);
			res.status(200).json(message);
		} catch (error) {
			return next(error);
		}
	};

	private createTelegramLinkCode = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const linkCode = await createTelegramLinkCode(req.user.id);
			res.status(200).json(linkCode);
		} catch (error) {
			return next(error);
		}
	};

	private unlinkTelegram = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			await unlinkTelegramUser(req.user.id);
			const message = { message: "The Telegram account has been unlinked" };
			infoLogger(req, res, 200, message.message);
			res.status(200).json(message);
		} catch (error) {
			return next(error);
		}
	};

	private changePassword = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { user } = req;
			if (user.isPlatformAdmin) {
				throw new HttpException(req, res, 403, "Platform admin password can not be modified.")
			}
			const { oldPassword, newPassword } = req.body;
			const { email } = user;
			const storedUserData = await getUserLoginDatadByEmailOrLogin(email);
			const match = await verifyPassword(oldPassword, storedUserData.passwordHash);
			if (!match) {
				const errorMessage = "The entred value for old password is not correct.";
				throw new HttpException(req, res, 403, errorMessage);
			}
			await changeUserPassword(user.id, newPassword);
			const okMessage = `Password of username: ${user.login} modified successfully`;
			infoLogger(req, res, 200, okMessage);
			res.status(200).json({ message: okMessage });
		} catch (error) {
			return next(error);
		}

	};

	private refreshToken = (req: Request, res: Response, next: NextFunction): void => {
		passport.authenticate(
			"refresh_jwt",
			{ session: false },
			async (err: any, user: any, info: any): Promise<Response | void> => {
				if (info) {
					return next(new HttpException(req, res, 401, info.message));
				}

				if (err) {
					return next(err);
				}

				if (!user) {
					return next(new HttpException(req, res, 401, "You are not allowed to access."));
				}

				try {
					const oldRefreshToken: string = req.headers.authorization.slice(7);
					const isRefreshTokenCorrect = await exitsRefreshToken(oldRefreshToken);
					if (!isRefreshTokenCorrect) {
						return next(new HttpException(req, res, 404, "The refresh token supplied does not exist"));
					}
					const loginOutput = await this.generateLoginOutput(user);
					const message = `The access token for username=${loginOutput.userName} has been updated.`
					infoLogger(req, res, 200, message);
					return res.status(200).json(loginOutput);
				} catch (error) {
					return next(error);
				}
			}
		)(req, res);
	};

	private disableRefreshToken = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		const { refreshTokenToDisable } = req.body;
		try {
			const message = await deleteRefreshToken(refreshTokenToDisable);
			const logInfoMessage = `The access token for username=${req.user.login} has been deleted.`
			infoLogger(req, res, 200, logInfoMessage);
			res.status(200).json({ message });
		} catch (error) {
			next(error);
		}
	};

	private disableRefreshTokenById = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		const refreshTokenId = req.params.refreshTokenId;
		try {
			const message = await deleteRefreshTokenById(refreshTokenId);
			const logInfoMessage = `The access token for username=${req.user.login} has been deleted.`
			infoLogger(req, res, 200, logInfoMessage);
			res.status(200).json({ message });
		} catch (error) {
			next(error);
		}
	};

	private sessionOrganizations = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			res.status(200).send(await getSessionOrganizations(req.user));
		} catch (error) {
			next(error);
		}
	};

	private numComponentsManagedByUser = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const componentsManaged: IComponentsManagedByUser = {
				userRole: "User",
				numAccountsManaged: 0,
				numOrganizationsManaged: 0,
				numGroupsManaged: 0,
				numAssetsManaged: 0,
				numSensorsManaged: 0,
				numDigitalTwinsManaged: 0,
				numMLModelsManaged: 0,
			};

			if (req.user.isPlatformAdmin) {
				componentsManaged.userRole = "PlatformAdmin";
				componentsManaged.numAccountsManaged = (await getAccounts(null)).length;
				componentsManaged.numOrganizationsManaged = await getNumOrganizations();
				componentsManaged.numGroupsManaged = await getNumGroups();
				componentsManaged.numAssetsManaged = await getNumAssets();
				componentsManaged.numSensorsManaged = await getNumSensors();
				componentsManaged.numDigitalTwinsManaged = await getNumDigitalTwins();
			} else {
				const organizationsManagedByUser = await getOrganizationsManagedByUserId(req.user.id);
				const groupsManagedByUser = await getGroupsManagedByUserId(req.user.id);
				const allGroupsManagedByUser = [...groupsManagedByUser];
				const groupsIdArray = [];
				let orgIdsArray: Id[] = [];
				if (organizationsManagedByUser.length) {
					componentsManaged.userRole = "OrgAdmin";
					componentsManaged.numOrganizationsManaged = organizationsManagedByUser.length;
					orgIdsArray = organizationsManagedByUser.map(org => org.id);
					const groupsInOrgs = await getAllGroupsInOrgArray(orgIdsArray)
					const groupsIdArrayManagedByUser = groupsManagedByUser.map(group => group.id);
					groupsInOrgs.forEach(groupInOrg => {
						if (groupsIdArrayManagedByUser.indexOf(groupInOrg.id) === -1) allGroupsManagedByUser.push(groupInOrg);
					});
					componentsManaged.numGroupsManaged = allGroupsManagedByUser.length;
					groupsIdArray.push(...allGroupsManagedByUser.map(group => group.id));
				}
				else {
					if (groupsManagedByUser.length !== 0) {
						componentsManaged.userRole = "GroupAdmin";
						componentsManaged.numGroupsManaged = groupsManagedByUser.length;
						groupsIdArray.push(...allGroupsManagedByUser.map(group => group.id));
					}
				}
				const accounts = await accountsAdministeredBy(req.user);
				if (accounts.length) {
					componentsManaged.userRole = "AccountAdmin"; // (also before its account has any organization)
					componentsManaged.numAccountsManaged = accounts.length;
				}
				if (await levelsOfRequest(req)) {
					// with a role by folders, only those that it sees
					const [assets, sensors, twins] = await Promise.all([
						getAssetsByGroupsIdArray(groupsIdArray),
						getSensorsByGroupsIdArray(groupsIdArray),
						getDigitalTwinsByGroupsIdArray(groupsIdArray),
					]);
					componentsManaged.numAssetsManaged = (await seenByUser(req, "asset", assets, (asset) => asset.id)).length;
					componentsManaged.numSensorsManaged = (await seenByUser(req, "asset", sensors, (sensor) => sensor.assetId)).length;
					componentsManaged.numDigitalTwinsManaged = (await seenByUser(req, "twin", twins, (twin) => twin.id)).length;
				} else {
					componentsManaged.numAssetsManaged = await getNumAssetsByGroupsIdArray(groupsIdArray);
					componentsManaged.numSensorsManaged = await getNumSensorsByGroupsIdArray(groupsIdArray);
					componentsManaged.numDigitalTwinsManaged = await getNumDigitalTwinsByGroupsIdArray(groupsIdArray);
				}
				componentsManaged.numMLModelsManaged = await getNumMLModelsByGroupsIdArray(groupsIdArray);
			}
			res.status(200).send(componentsManaged);
		} catch (error) {
			next(error);
		}
	};


	private disableUsersRefreshToken = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		const userId = req.params.userId;
		try {
			const message = await deleteUserRefreshTokens(userId);
			res.status(200).json({ message });
		} catch (error) {
			next(error);
		}
	};

	private getRefreshTokens = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const refreshTokens = await getAllRefreshTokens();
			refreshTokens.forEach(token => {
				token.createdAtAge = generateLastSeenAtAgeString(token.createdAtAge);
				token.updatedAtAge = generateLastSeenAtAgeString(token.updatedAtAge);
			});
			res.status(200).json(refreshTokens);
		} catch (error) {
			next(error);
		}
	};

}

export default AuthenticationController;