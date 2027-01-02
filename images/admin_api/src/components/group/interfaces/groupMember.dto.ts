import type { Id } from "../../../types/id";
import { IsString, IsEmail, IsEnum, IsOptional, IsUUID } from "class-validator";
import { RoleInGroupOption, RoleInGroupOptions } from "./RoleInGroupOptions";

class CreateGroupMemberDto {
	public userId?: Id;

	@IsString()
	public firstName: string;

	@IsString()
	public surname: string;

	@IsEmail()
	public email: string;

	@IsEnum(RoleInGroupOptions, {message: " 'Editor', 'Viewer' or 'Admin' are the only valid options for roleInGroup."})
	public roleInGroup: RoleInGroupOption;

	// a role of the group (groupRole.ts), which starts from roleInGroup; null or without it: none
	@IsOptional()
	@IsUUID()
	public roleId?: Id | null;
}

export default CreateGroupMemberDto;