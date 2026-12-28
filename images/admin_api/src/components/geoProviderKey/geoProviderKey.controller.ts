// The keys of the data providers of the maps (geoProviderKey.ts):
//
//   GET /geo_provider_keys/:orgId
//       Every provider, whether it has a key, its last 4 characters and who set it (the organization's administrator).
//   PUT /geo_provider_key/:orgId/:provider   { key }
//       Sets or replaces a key (the organization's administrator).
//   DELETE /geo_provider_key/:orgId/:provider
//       Removes it.
//   GET /geo_provider_key_secret/:orgId/:provider
//       { provider, encryptedKey } for pipelines (the platform administrator: its service account); 404 without a key.
import { newRouter } from "../../types/id";
import { NextFunction, Response } from "express";
import IController from "../../interfaces/controller.interface";
import HttpException from "../../exceptions/HttpException";
import organizationExists from "../../middleware/organizationExists.middleware";
import { organizationAdminAuth, superAdminAuth } from "../../middleware/auth.middleware";
import IRequestWithOrganization from "../organization/interfaces/requestWithOrganization.interface";
import {
	geoKeyProblem,
	getEncryptedGeoProviderKey,
	isGeoProvider,
	listGeoProviderKeys,
	removeGeoProviderKey,
	saveGeoProviderKey,
} from "./geoProviderKey";

class GeoProviderKeyController implements IController {
	public path = "/geo_provider_key";

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.get(`${this.path}s/:orgId`, organizationAdminAuth, organizationExists, this.list)
			.put(`${this.path}/:orgId/:provider`, organizationAdminAuth, organizationExists, this.put)
			.delete(`${this.path}/:orgId/:provider`, organizationAdminAuth, organizationExists, this.remove)
			.get(`${this.path}_secret/:orgId/:provider`, superAdminAuth, organizationExists, this.secret);
	}

	private provider = (req: IRequestWithOrganization, res: Response) => {
		const { provider } = req.params;
		if (!isGeoProvider(provider)) throw new HttpException(req, res, 400, `The provider ${provider} is not known`);
		return provider;
	};

	private list = async (req: IRequestWithOrganization, res: Response, next: NextFunction): Promise<void> => {
		try {
			res.status(200).send(await listGeoProviderKeys(req.organization.id));
		} catch (error) {
			next(error);
		}
	};

	private put = async (req: IRequestWithOrganization, res: Response, next: NextFunction): Promise<void> => {
		try {
			const provider = this.provider(req, res);
			const key = (req.body as { key?: unknown } | undefined)?.key;
			const problem = geoKeyProblem(key);
			if (problem) throw new HttpException(req, res, 400, problem);
			const user = (req as unknown as { user?: { login?: string; email?: string } }).user;
			await saveGeoProviderKey(req.organization.id, provider, key as string, user?.login ?? user?.email ?? "");
			res.status(200).send({ message: "The key was saved" });
		} catch (error) {
			next(error);
		}
	};

	private remove = async (req: IRequestWithOrganization, res: Response, next: NextFunction): Promise<void> => {
		try {
			const provider = this.provider(req, res);
			const removed = await removeGeoProviderKey(req.organization.id, provider);
			res.status(200).send({ removed });
		} catch (error) {
			next(error);
		}
	};

	private secret = async (req: IRequestWithOrganization, res: Response, next: NextFunction): Promise<void> => {
		try {
			const provider = this.provider(req, res);
			const encryptedKey = await getEncryptedGeoProviderKey(req.organization.id, provider);
			if (!encryptedKey) throw new HttpException(req, res, 404, `The organization has no key of ${provider}`);
			res.setHeader("Cache-Control", "no-store");
			res.status(200).send({ provider, encryptedKey });
		} catch (error) {
			next(error);
		}
	};
}

export default GeoProviderKeyController;
