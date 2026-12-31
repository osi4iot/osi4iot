import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, MaxLength, ValidateNested } from "class-validator";
import { Type } from "class-transformer";
import PipelineNodeDto from "./pipelineNode.dto";
import { PIPELINE_TAB_CLASSES, PipelineTabClass } from "./pipelineTabs";

// A tab of the pipeline to save (pipelineTabs.ts, IPipelineTabChange)
class PipelineTabDto {
	@IsString()
	@MaxLength(40)
	public tabUid: string;

	@IsString()
	public name: string;

	@IsIn(PIPELINE_TAB_CLASSES)
	public class: PipelineTabClass;

	@IsOptional()
	@IsBoolean()
	public enabled?: boolean;

	@IsOptional()
	@IsArray()
	@ValidateNested({ each: true })
	@Type(() => PipelineNodeDto)
	public nodes?: PipelineNodeDto[];

	@IsOptional()
	@IsInt()
	public revision?: number;
}

export default PipelineTabDto;
