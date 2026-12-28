import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsNumber, IsOptional, Matches, Max, Min } from "class-validator";
import { BASE_MAP_NAME } from "./baseMapAccess";
import { Box, MAX_BASE_MAP_ZOOM } from "./baseMapJobs";

class BaseMapDto {
	@Matches(BASE_MAP_NAME, {
		message: "The name of a map has 1 to 40 lowercase letters, digits, - and _, and begins with a letter or a digit",
	})
	public name: string;

	// west, south, east, north (degrees)
	@IsArray()
	@ArrayMinSize(4)
	@ArrayMaxSize(4)
	@IsNumber({}, { each: true })
	public bounds: Box;

	@IsInt()
	@Min(0)
	@Max(MAX_BASE_MAP_ZOOM)
	public maxZoom: number;

	// the map that has that name is made again
	@IsOptional()
	@IsBoolean()
	public replace?: boolean;
}

export default BaseMapDto;
