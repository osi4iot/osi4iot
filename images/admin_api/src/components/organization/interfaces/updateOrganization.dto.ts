import { IsId } from "../../../utils/validators/isId";
import type { Id } from "../../../types/id";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, Min, ValidateIf, ValidateNested } from "class-validator";
import { GEO_PROVIDERS } from "../../provider/geoProviderKey";
import LlmGrantDto from "./llmGrant.dto";
import { OrgRoleOption } from "./orgRoleOptions";

class UpdateOrganizationDto {
	id?: Id;

	@IsString()
	public name: string;

	@IsString()
	public acronym: string;

	// (set by admin_api: a request with it is refused)
	public role?: OrgRoleOption;

	// (null: it has no site)
	@ValidateIf((obj) => obj.buildingId !== null)
	@IsId()
	public buildingId: Id | null;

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

	// The limits of its FEM jobs (fem_runner, docs/fem_runner.md): CPU seconds a month (0: no limit), the jobs queued or
	// running at once in the shared pool, by organization and by group, and its exclusive pool ("": the shared one).
	// Those not sent keep their values (6 and 2 jobs by default).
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
	public telegramEnabled: boolean;

	@IsBoolean()
	@ValidateIf((obj) => obj.telegramEnabled === true)
	public changeTelegramSettings?: boolean;

	@IsString()
	@ValidateIf((obj) => obj.telegramEnabled === true && obj.changeTelegramSettings === true)
	public telegramBotToken?: string;
}

export default UpdateOrganizationDto;
