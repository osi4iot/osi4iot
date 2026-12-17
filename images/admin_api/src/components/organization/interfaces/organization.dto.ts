import { Type } from "class-transformer";
import { IsInt, Matches, Max, Min, IsNumber, IsString, IsEnum, ValidateIf, ValidateNested, IsBoolean, IsOptional, IsIn, IsArray } from "class-validator";
import { LLM_PROVIDER_TYPES } from "../llmModels";
import CreateUserDto from "../../user/interfaces/User.dto";
import { OrgRoleOption, OrgRoleOptions } from "./orgRoleOptions";

class CreateOrganizationDto {
	@IsString()
	public name: string;

	@IsString()
	public acronym: string;

	@IsEnum(OrgRoleOptions, { message: " 'Main', 'Generic' or 'Provider' are the only valid options for org role." })
	public role: OrgRoleOption;

	@IsNumber()
	public buildingId: number;

	@ValidateIf((obj) => obj.orgHash !== undefined)
	@IsString()
	public orgHash: string;

	@IsString()
	public mqttAccessControl: string;

	@IsBoolean()
	public llmEnabled: boolean;

	@IsString()
	@ValidateIf((obj) => obj.llmEnabled === true)
	public llmProviderUrl: string;

	@ValidateIf((obj) => obj.llmEnabled === true)
	@IsString()
	public llmProviderApiKey: string;

	public hashedLlmProviderApiKey?: string;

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
	@Min(1)
	@Max(1000)
	public femMaxJobsOrg?: number;

	@IsOptional()
	@IsInt()
	@Min(1)
	@Max(1000)
	public femMaxJobsGroup?: number;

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
