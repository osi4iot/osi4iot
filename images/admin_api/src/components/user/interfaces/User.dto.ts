import { IsId } from "../../../utils/validators/isId";
import type { Id } from "../../../types/id";
import { IsString, IsEmail, ValidateIf, IsBoolean, Matches } from "class-validator";

class CreateUserDto {
	public id?: Id;

	public name?: string;

	@IsString()
	public firstName: string;

	@IsString()
	public surname: string;

	@IsEmail()
	public email: string;

	@ValidateIf((obj) => obj.login !== undefined && obj.login !== "")
	@IsString()
	@Matches(/^[a-zA-Z0-9._-]{4,}$/)
	public login: string;

	@ValidateIf((obj) => obj.password !== undefined && obj.password !== "")
	@IsString()
	@Matches(/^[a-zA-Z0-9._-]{8,20}$/)
	public password: string;

	@ValidateIf((obj) => obj.natsNkey !== undefined)
	@IsString()
	public natsNkey?: string;

	@ValidateIf((obj) => obj.isPlatformAdmin !== undefined)
	@IsBoolean()
	public isPlatformAdmin?: boolean;

	@ValidateIf((obj) => obj.OrgId !== undefined)
	@IsId()
	public OrgId?: Id;

	@ValidateIf((obj) => obj.roleInOrg !== undefined)
	@IsString()
	public roleInOrg?: string;
}

export default CreateUserDto;