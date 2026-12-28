// Who may touch what is of an account: its administrators and that of the platform. Each route says what it names in its
// path (an organization, a site, a floor…), and the account is the one of that. What is of another account answers the same
// as what does not exist.
import { type Id, isId } from "../types/id";
import { NextFunction, RequestHandler, Response } from "express";
import {
	accountOfBuilding,
	accountOfFloor,
	accountOfOrg,
	accountOfSpace,
	accountsAdministeredBy,
	accountWithId,
	administersAccount,
} from "../components/account/accountDAL";
import HttpException from "../exceptions/HttpException";
import IRequestWithUser from "../interfaces/requestWithUser.interface";
import { userAuth } from "./auth.middleware";

const check =
	(allowed: (req: IRequestWithUser) => Promise<boolean>, status: number, message: string) =>
	async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			next((await allowed(req)) ? undefined : new HttpException(req, res, status, message));
		} catch (error) {
			next(error);
		}
	};

const auth = (param: string, accountOf: (id: Id) => Promise<Id | null>, what: string): RequestHandler[] =>
	[
		userAuth,
		check(
			async (req) => {
				const text = req.params[param] ?? "";
				return isId(text) && administersAccount(req.user, await accountOf(text));
			},
			404,
			`The ${what} does not exist, or you do not administer its account`
		),
	] as unknown as RequestHandler[];

export const accountAdminAuth = auth("accountId", accountWithId, "account");
export const orgAccountAdminAuth = auth("orgId", accountOfOrg, "organization");
export const orgByPropAccountAdminAuth = auth("propValue", accountOfOrg, "organization"); // (its only propName is id)
export const siteAccountAdminAuth = auth("buildingId", accountOfBuilding, "site");
export const floorAccountAdminAuth = auth("floorId", accountOfFloor, "floor");
export const spaceAccountAdminAuth = auth("spaceId", accountOfSpace, "space");

// The administrator of some account: what is made, and the lists, which the handlers filter
export const someAccountAdminAuth = [
	userAuth,
	check(
		async (req) => {
			const accounts = await accountsAdministeredBy(req.user);
			return accounts === null || accounts.length > 0;
		},
		403,
		"You do not administer any account"
	),
] as unknown as RequestHandler[];
