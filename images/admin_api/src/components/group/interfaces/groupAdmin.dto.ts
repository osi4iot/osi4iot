import type { Id } from "../../../types/id";
import { IsString, IsEmail } from "class-validator";
import { RoleInGroupOption } from "./RoleInGroupOptions";

class CreateGroupAdminDto {
	public userId?: Id;

	@IsString()
	public firstName: string;

	@IsString()
	public surname: string;

	@IsEmail()
	public email: string;

	public roleInGroup?: RoleInGroupOption;
}

export default CreateGroupAdminDto;