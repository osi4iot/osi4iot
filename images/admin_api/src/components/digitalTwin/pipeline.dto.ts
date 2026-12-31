import { IsArray, IsBoolean, IsOptional, IsString, ValidateIf, ValidateNested } from "class-validator";
import { Type } from "class-transformer";
import PipelineNodeDto from "./pipelineNode.dto";
import PipelineTabDto from "./pipelineTab.dto";

// The pipeline of a digital twin, or some of its tabs, to save and start (pipeline.ts, savePipeline)
class PipelineDto {
	@IsString()
	public pipelineFileName: string;

	@IsString()
	public pipelineFileLastModifDate: string;

	// a whole pipeline as one list of nodes (as before the tabs): it becomes one Operate tab, instead of what there was
	@IsOptional()
	@IsArray()
	@ValidateNested({ each: true })
	@Type(() => PipelineNodeDto)
	public nodes?: PipelineNodeDto[];

	// the tabs that change (the others are kept), or the whole pipeline with replace
	@IsOptional()
	@IsArray()
	@ValidateNested({ each: true })
	@Type(() => PipelineTabDto)
	public tabs?: PipelineTabDto[];

	@IsOptional()
	@IsBoolean()
	public replace?: boolean;

	// the uids of the tabs to delete
	@IsOptional()
	@IsArray()
	@IsString({ each: true })
	public deletedTabs?: string[];

	// the uids of all the tabs, in their order
	@IsOptional()
	@IsArray()
	@IsString({ each: true })
	public tabOrder?: string[];

	@IsBoolean()
	@IsOptional()
	@ValidateIf((obj) => obj.reinitialize !== undefined)
	public reinitialize?: boolean;
}

export default PipelineDto;
