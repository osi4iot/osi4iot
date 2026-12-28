// The base maps of the Map panel, which are of each account (baseMapAccess.ts, baseMapJobs.ts)
//
//   GET    /base_maps/:groupId                    those of the account of the group, with their URLs       viewers of the group
//   GET    /account/:accountId/base_maps          those made and those asked for                administrators of the account
//   POST   /account/:accountId/base_maps          { name, bounds, maxZoom, replace? }: asks for one
//   DELETE /account/:accountId/base_map/:name     the map, or what was asked for
import { newRouter } from "../../types/id";
import { NextFunction, Request, Response } from "express";
import HttpException from "../../exceptions/HttpException";
import IController from "../../interfaces/controller.interface";
import { accountAdminAuth } from "../../middleware/accountAuth.middleware";
import { groupViewerAuth } from "../../middleware/auth.middleware";
import groupExists from "../../middleware/groupExists.middleware";
import validationMiddleware from "../../middleware/validation.middleware";
import infoLogger from "../../utils/logger/infoLogger";
import { isMainAccount } from "../account/accountDAL";
import IRequestWithGroup from "../group/interfaces/requestWithGroup.interface";
import BaseMapDto from "./baseMap.dto";
import { getBaseMaps } from "./baseMapAccess";
import {
	askForBaseMap,
	deleteBaseMap,
	getAccountBaseMaps,
	MAX_BASE_MAP_TILES,
	MAX_BASE_MAPS,
	problemOfBox,
	tilesOfBox,
} from "./baseMapJobs";

type Handler = (req: Request, res: Response) => Promise<void>;

class BaseMapController implements IController {
	public path = "/base_maps";

	public router = newRouter();

	constructor() {
		this.router
			.get(`${this.path}/:groupId`, groupExists, groupViewerAuth, this.route(this.getBaseMaps))
			.get(`/account/:accountId/base_maps`, accountAdminAuth, this.route(this.list))
			.post(`/account/:accountId/base_maps`, accountAdminAuth, validationMiddleware<BaseMapDto>(BaseMapDto), this.route(this.ask))
			.delete(`/account/:accountId/base_map/:name`, accountAdminAuth, this.route(this.remove));
	}

	private route =
		(handler: Handler) =>
		async (req: Request, res: Response, next: NextFunction): Promise<void> => {
			try {
				await handler(req, res);
			} catch (error) {
				next(error);
			}
		};

	private done = (req: Request, res: Response, message: string): void => {
		infoLogger(req, res, 200, message);
		res.status(200).json({ message });
	};

	private getBaseMaps: Handler = async (req, res) => {
		res.status(200).send(await getBaseMaps((req as IRequestWithGroup).group.accountId));
	};

	private list: Handler = async (req, res) => {
		res.status(200).json(await getAccountBaseMaps(req.params.accountId));
	};

	private ask: Handler = async (req, res) => {
		const accountId = req.params.accountId;
		const { name, bounds, maxZoom, replace } = req.body as BaseMapDto;
		if (await isMainAccount(accountId)) {
			throw new HttpException(req, res, 400, "The main account of the platform has no sites nor maps");
		}
		const problem = problemOfBox(bounds);
		if (problem) throw new HttpException(req, res, 400, problem);
		if (tilesOfBox(bounds, maxZoom) > MAX_BASE_MAP_TILES) {
			throw new HttpException(req, res, 400, "The map is too big: make its box smaller or lower its last zoom");
		}
		const maps = await getAccountBaseMaps(accountId);
		const same = maps.find((one) => one.name === name);
		if (same?.job && same.job.status !== "failed") throw new HttpException(req, res, 409, `The map ${name} is being made`);
		if (same?.map && replace !== true) throw new HttpException(req, res, 409, `The account already has a map ${name}`);
		if (!same && maps.length >= MAX_BASE_MAPS) {
			throw new HttpException(req, res, 409, `An account has ${MAX_BASE_MAPS} maps at most: delete one first`);
		}
		await askForBaseMap(accountId, name, bounds, maxZoom);
		this.done(req, res, `The map ${name} is being made`);
	};

	private remove: Handler = async (req, res) => {
		const accountId = req.params.accountId;
		const { name } = req.params;
		// (its name is compared, and never used as it came)
		const map = (await getAccountBaseMaps(accountId)).find((one) => one.name === name);
		if (!map) throw new HttpException(req, res, 404, "The account has no map with that name");
		await deleteBaseMap(accountId, map.name);
		this.done(req, res, `The map ${map.name} has been deleted`);
	};
}

export default BaseMapController;
