import { IsArray, IsBoolean, IsOptional, IsString } from "class-validator";


class CreatePipelineActionDto {
	@IsString()
	public action: string; // start, stop and restart

	@IsBoolean()
	public reinitialize: boolean;

	// the uids of the tabs it is about (none: the whole pipeline)
	@IsOptional()
	@IsArray()
	@IsString({ each: true })
	public tabs?: string[];
}

export default CreatePipelineActionDto;
