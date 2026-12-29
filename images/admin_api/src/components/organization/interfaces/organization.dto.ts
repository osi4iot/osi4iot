import { IsId } from "../../../utils/validators/isId";
import type { Id } from "../../../types/id";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsInt, Matches, Max, Min, IsString, ValidateIf, ValidateNested, IsBoolean, IsOptional, IsIn, IsArray } from "class-validator";
import { GEO_PROVIDERS } from "../../provider/geoProviderKey";
import LlmGrantDto from "./llmGrant.dto";
import CreateUserDto from "../../user/interfaces/User.dto";
import { OrgRoleOption } from "./orgRoleOptions";

class CreateOrganizationDto {
	@IsString()
	public name: string;

	@IsString()
	public acronym: string;

	// (set by admin_api: a request with it is refused)
	public role?: OrgRoleOption;

	// its account: needed when it has no site
	@IsOptional()
	@IsId()
	public accountId?: Id;

	// its main site (none: all its assets are conceptual, or it is given its sites later)
	@IsOptional()
	@IsId()
	public buildingId?: Id | null;

	// its other sites, apart from the main one (docs/lugares_y_espacios.md)
	@IsOptional()
	@IsArray()
	@IsId({ each: true })
	public buildingIds?: Id[];

	@ValidateIf((obj) => obj.orgHash !== undefined)
	@IsString()
	public orgHash: string;

	@IsString()
	public natsAccessControl: string;

	@IsBoolean()
	public llmEnabled: boolean;

	// What it may use of the LLM providers of its account (provider/llmProvider.ts; none: nothing), in order: the first one is
	// that of the nodes without a model
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(500)
	@ValidateNested({ each: true })
	@Type(() => LlmGrantDto)
	public llmModels?: LlmGrantDto[];

	// The tokens it may use in a month (0: no limit; at the limit its AI tools stop), and the percentage that warns
	@IsOptional()
	@IsInt()
	@Min(0)
	@Max(1e15)
	public llmMonthlyTokenLimit?: number;

	@IsOptional()
	@IsInt()
	@Min(1)
	@Max(100)
	public llmTokenWarningPercent?: number;

	// The data providers of its account whose key it may use
	@IsOptional()
	@IsIn(GEO_PROVIDERS as unknown as string[], { each: true, message: `geoProviders are some of: ${GEO_PROVIDERS.join(", ")}` })
	public geoProviders?: string[];

	@IsBoolean()
	public gpuUsageEnabled: boolean;

	// Knowledge base (RAG) of its groups: off unless enabled.
	@IsOptional()
	@IsBoolean()
	public ragEnabled?: boolean;

	// The limits of its FEM jobs (fem_runner, docs/fem_runner.md): CPU seconds a month (0: no limit), the jobs running at
	// once, by organization and by group (0: those of its pool), and its exclusive pool ("": the shared one). Those not
	// sent keep their values.
	@IsOptional()
	@IsInt()
	@Min(0)
	public femMonthlyCpuSeconds?: number;

	@IsOptional()
	@IsInt()
	@Min(0)
	@Max(1000)
	public femMaxRunningOrg?: number;

	@IsOptional()
	@IsInt()
	@Min(0)
	@Max(1000)
	public femMaxRunningGroup?: number;

	@IsOptional()
	@Matches(/^([a-z0-9_-]{1,40})?$/, { message: "femPool is the name of an exclusive pool (lowercase letters, digits, _ and -), or empty" })
	public femPool?: string;

	@IsBoolean()
	public telegramEnabled?: boolean;

	@IsString()
	@ValidateIf((obj) => obj.telegramEnabled === true)
	public telegramBotToken?: string;

	public hashedTelegramBotToken?: string;
	public hashedTelegramWebhookSecretToken?: string;

	@ValidateNested({ each: true })
	@Type(() => CreateUserDto)
	public orgAdminArray: CreateUserDto[];
}

export default CreateOrganizationDto;
