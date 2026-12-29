import type { Id } from "../../../types/id";
import type { ILlmGrant, ILlmProviderOfOrg } from "../../provider/llmProvider";
import { OrgRoleOption } from "./orgRoleOptions";

export default interface IOrganization {
	id: Id;
	accountId: Id;
	name: string;
	acronym: string;
	role: OrgRoleOption;
	city: string;
	country: string;
	buildingId: Id | null; // (null: it has no site)
	orgHash: string;
	natsAccessControl: string;
	llmEnabled: boolean;
	// what it may use of the providers of its account
	llmModels: ILlmGrant[];
	llmMonthlyTokenLimit: number; // 0: no limit
	llmTokenWarningPercent: number;
	geoProviders: string[];
	llmProviders?: ILlmProviderOfOrg[]; // (only for pipelines)
	gpuUsageEnabled: boolean;
	ragEnabled?: boolean;
	telegramEnabled: boolean;
	hashedTelegramBotToken: string;
	hashedTelegramWebhookSecretToken: string;
}

export interface IOrganizationWichTheLoggedUserIsUser {
	id: Id;
	name: string;
	acronym: string;
	role: OrgRoleOption;
	city: string;
	country: string;
	buildingId: Id | null; // (null: it has no site)
	roleInOrg: string;
}