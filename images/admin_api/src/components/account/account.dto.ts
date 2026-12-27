/* eslint-disable max-classes-per-file */
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, Length, Matches, ValidateNested } from "class-validator";
import CreateUserDto from "../user/interfaces/User.dto";
import { AccountRole } from "./accountDAL";

export class AccountDto {
	@IsString()
	@Length(1, 190)
	@Matches(/\S/, { message: "The name of an account cannot be blank" })
	public name: string;

	@IsString()
	@Matches(/^[A-Za-z0-9][A-Za-z0-9_ -]{0,19}$/, { message: "The acronym has up to 20 letters, digits, spaces, _ and -" })
	public acronym: string;
}

export class CreateAccountDto extends AccountDto {
	// its first administrators
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(50)
	@ValidateNested({ each: true })
	@Type(() => CreateUserDto)
	public admins?: CreateUserDto[];
}

export class AccountUsersDto {
	@IsArray()
	@ArrayMinSize(1)
	@ArrayMaxSize(500)
	@ValidateNested({ each: true })
	@Type(() => CreateUserDto)
	public users: CreateUserDto[];

	@IsOptional()
	@IsIn(["Admin", "Member"])
	public role?: AccountRole;
}

export class AccountRoleDto {
	@IsIn(["Admin", "Member"])
	public role: AccountRole;
}
