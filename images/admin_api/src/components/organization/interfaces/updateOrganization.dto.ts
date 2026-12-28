import { IsId } from "../../../utils/validators/isId";
import type { Id } from "../../../types/id";
import { IsInt, Matches, Max, Min, IsArray, IsBoolean, IsIn, IsOptional, IsString, ValidateIf } from "class-validator";
import { LLM_PROVIDER_TYPES } from "../llmModels";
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

	@IsString()
	@ValidateIf((obj) => obj.llmEnabled === true)
	public llmProviderUrl: string;

	@IsBoolean()
	public changeLlmProviderApiKey: boolean;

	@ValidateIf((obj) => obj.llmEnabled === true && obj.changeLlmProviderApiKey === true)
	@IsString()
	public llmProviderApiKey: string;

	@IsOptional()
	@IsIn(LLM_PROVIDER_TYPES as unknown as string[], {
		message: `llmProviderType must be one of: ${LLM_PROVIDER_TYPES.join(", ")}`,
	})
	public llmProviderType?: string;

	@IsOptional()
	@IsArray()
	@IsString({ each: true })
	public llmAllowedModels?: string[];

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
