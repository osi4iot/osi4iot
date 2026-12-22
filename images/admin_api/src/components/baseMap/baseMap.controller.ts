import { NextFunction, Response, Router } from "express";
import IController from "../../interfaces/controller.interface";
import groupExists from "../../middleware/groupExists.middleware";
import { groupViewerAuth } from "../../middleware/auth.middleware";
import IRequestWithGroup from "../group/interfaces/requestWithGroup.interface";
import { getBaseMaps } from "./baseMapAccess";

// The base maps of the Map panel of the Viewer (baseMapAccess.ts): those of the platform, each with a presigned URL of
// its archive. A group's viewers read them; the CLI adds and removes them (osi4iot maps).
class BaseMapController implements IController {
	public path = "/base_maps";

	public router = Router();

	constructor() {
		this.router.get(`${this.path}/:groupId`, groupExists, groupViewerAuth, this.getBaseMaps);
	}

	private getBaseMaps = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			res.status(200).send(await getBaseMaps());
		} catch (error) {
			next(error);
		}
	};
}

export default BaseMapController;
