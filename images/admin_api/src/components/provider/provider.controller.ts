// The providers of an account, which pays them: of LLM (llmProvider.ts) and of data (geoProviderKey.ts). What each
// organization may use of them goes with the organization (organization.dto.ts).
//
//   GET    /account/:accountId/llm_providers                       without their keys: only their last 4 characters
//   POST   /account/:accountId/llm_provider                        { name, type, url, key }
//   PUT    /account/:accountId/llm_provider/:providerId            the same; without key, the one it has
//   DELETE /account/:accountId/llm_provider/:providerId            and what the organizations had of it
//   GET    /account/:accountId/llm_provider/:providerId/models     what it offers [?refresh=true]
//   GET    /account/:accountId/geo_provider_keys
//   PUT    /account/:accountId/geo_provider_key/:provider          { key }
//   DELETE /account/:accountId/geo_provider_key/:provider
//   GET    /organization_providers/:orgId                          what an organization has, for its administrator
//   GET    /group_llm_models/:groupId                              the models of the AI nodes of a group [?refresh=true]
//   GET    /geo_provider_key_secret/:orgId/:provider               the encrypted key, for pipelines (its service account);
//                                                                  404 if there is none or the organization may not use it
import { newRouter } from "../../types/id";
import { NextFunction, Request, Response } from "express";
import HttpException from "../../exceptions/HttpException";
import IController from "../../interfaces/controller.interface";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import { accountAdminAuth } from "../../middleware/accountAuth.middleware";
import { groupViewerAuth, organizationAdminAuth, superAdminAuth } from "../../middleware/auth.middleware";
import groupExists from "../../middleware/groupExists.middleware";
import organizationExists from "../../middleware/organizationExists.middleware";
import infoLogger from "../../utils/logger/infoLogger";
import IRequestWithGroup from "../group/interfaces/requestWithGroup.interface";
import { getOrgTokenLimit } from "../llmUsage/llmUsageDAL";
import IRequestWithOrganization from "../organization/interfaces/requestWithOrganization.interface";
import { getOrganizationByProp } from "../organization/organizationDAL";
import {
	GeoProvider,
	geoKeyProblem,
	geoProvidersOfOrg,
	getEncryptedGeoProviderKey,
	isGeoProvider,
	listGeoProviderKeys,
	removeGeoProviderKey,
	saveGeoProviderKey,
} from "./geoProviderKey";
import {
	chatModelsOfOrg,
	deleteLlmProvider,
	getLlmProvider,
	ILlmProviderInput,
	insertLlmProvider,
	listLlmProviders,
	llmProviderInput,
	llmProviderNameTaken,
	modelsOfLlmProvider,
	modelsOfOrg,
	updateLlmProvider,
} from "./llmProvider";

type Handler = (req: Request, res: Response) => Promise<void>;

const userOf = (req: Request): string => (req as IRequestWithUser).user?.login ?? "";

class ProviderController implements IController {
	public path = "/account";

	public router = newRouter();

	constructor() {
		const account = `${this.path}/:accountId`;
		this.router
			.get(`${account}/llm_providers`, accountAdminAuth, this.route(this.listLlm))
			.post(`${account}/llm_provider`, accountAdminAuth, this.route(this.createLlm))
			.put(`${account}/llm_provider/:providerId`, accountAdminAuth, this.route(this.updateLlm))
			.delete(`${account}/llm_provider/:providerId`, accountAdminAuth, this.route(this.removeLlm))
			.get(`${account}/llm_provider/:providerId/models`, accountAdminAuth, this.route(this.models))
			.get(`${account}/geo_provider_keys`, accountAdminAuth, this.route(this.listGeo))
			.put(`${account}/geo_provider_key/:provider`, accountAdminAuth, this.route(this.saveGeo))
			.delete(`${account}/geo_provider_key/:provider`, accountAdminAuth, this.route(this.removeGeo))
			.get("/organization_providers/:orgId", organizationAdminAuth, organizationExists, this.route(this.ofOrganization))
			.get("/group_llm_models/:groupId", groupExists, groupViewerAuth, this.route(this.ofGroup))
			.get("/geo_provider_key_secret/:orgId/:provider", superAdminAuth, organizationExists, this.route(this.geoSecret));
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

	private done = (req: Request, res: Response, message: string, more: object = {}): void => {
		infoLogger(req, res, 200, message);
		res.status(200).json({ message, ...more });
	};

	private provider = async (req: Request, res: Response) => {
		const provider = await getLlmProvider(req.params.accountId, req.params.providerId);
		if (!provider) throw new HttpException(req, res, 404, "The account has no such provider");
		return provider;
	};

	private input = async (req: Request, res: Response, saved?: Awaited<ReturnType<typeof getLlmProvider>>): Promise<ILlmProviderInput> => {
		const read = llmProviderInput(req.body, saved);
		if ("problem" in read) throw new HttpException(req, res, 400, read.problem);
		if (await llmProviderNameTaken(req.params.accountId, read.input.name, saved?.id)) {
			throw new HttpException(req, res, 400, `The account already has a provider with the name ${read.input.name}`);
		}
		return read.input;
	};

	private listLlm: Handler = async (req, res) => void res.status(200).json(await listLlmProviders(req.params.accountId));

	private createLlm: Handler = async (req, res) => {
		const id = await insertLlmProvider(req.params.accountId, await this.input(req, res), userOf(req));
		this.done(req, res, "Provider saved", { id });
	};

	private updateLlm: Handler = async (req, res) => {
		const saved = await this.provider(req, res);
		await updateLlmProvider(req.params.accountId, saved.id, await this.input(req, res, saved), userOf(req));
		this.done(req, res, "Provider saved");
	};

	private removeLlm: Handler = async (req, res) => {
		await deleteLlmProvider(req.params.accountId, (await this.provider(req, res)).id);
		this.done(req, res, "Provider deleted");
	};

	private models: Handler = async (req, res) => {
		const provider = await this.provider(req, res);
		res.status(200).json(await modelsOfLlmProvider(req.params.accountId, provider, req.query.refresh === "true"));
	};

	private geoProvider = (req: Request, res: Response): GeoProvider => {
		const { provider } = req.params;
		if (!isGeoProvider(provider)) throw new HttpException(req, res, 400, `The provider ${provider} is not known`);
		return provider;
	};

	private listGeo: Handler = async (req, res) => void res.status(200).json(await listGeoProviderKeys(req.params.accountId));

	private saveGeo: Handler = async (req, res) => {
		const provider = this.geoProvider(req, res);
		const key = (req.body as { key?: unknown } | undefined)?.key;
		const problem = geoKeyProblem(key);
		if (problem) throw new HttpException(req, res, 400, problem);
		await saveGeoProviderKey(req.params.accountId, provider, key as string, userOf(req));
		this.done(req, res, "Key saved");
	};

	private removeGeo: Handler = async (req, res) => {
		await removeGeoProviderKey(req.params.accountId, this.geoProvider(req, res));
		this.done(req, res, "Key removed");
	};

	private ofOrganization: Handler = async (req, res) => {
		const orgId = (req as unknown as IRequestWithOrganization).organization.id;
		const [org, models, limit, dataProviders] = await Promise.all([
			getOrganizationByProp("id", orgId),
			modelsOfOrg(orgId),
			getOrgTokenLimit(orgId),
			geoProvidersOfOrg(orgId),
		]);
		res.status(200).json({ llmEnabled: org.llmEnabled, models, ...limit, dataProviders });
	};

	private ofGroup: Handler = async (req, res) => {
		const { orgId } = (req as unknown as IRequestWithGroup).group;
		const org = await getOrganizationByProp("id", orgId);
		const models = org.llmEnabled ? await chatModelsOfOrg(org.accountId, orgId, req.query.refresh === "true") : [];
		res.status(200).json({ llmEnabled: org.llmEnabled, models });
	};

	private geoSecret: Handler = async (req, res) => {
		const provider = this.geoProvider(req, res);
		const key = await getEncryptedGeoProviderKey(req.params.orgId, provider);
		if (!key) throw new HttpException(req, res, 404, `The organization has no key of ${provider}`);
		res.setHeader("Cache-Control", "no-store");
		res.status(200).json({ provider, ...key });
	};
}

export default ProviderController;
