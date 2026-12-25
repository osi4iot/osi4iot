import { Type } from "class-transformer";
import { IsBoolean, IsEnum, IsNumber, IsObject, IsOptional, IsString, ValidateNested } from "class-validator";
import { FolderPermissionOptions, FolderPermissionOption } from "./FolerPermissionsOptions";
import { IGroupPlaces } from "../../place/placeDAL";
import CreateGroupAdminDto from "./groupAdmin.dto";
import { IsTimeZone } from "../../../utils/validators/isTimeZone";

class CreateGroupDto {
	@IsString()
	public name: string;

	@IsString()
	public acronym: string;

	public email: string;

	@IsString()
	public telegramInvitationLink?: string;

	@IsString()
	public telegramChatId?: string;

	public isOrgDefaultGroup?: boolean;

	@IsEnum(FolderPermissionOptions, { message: " 'Editor' or 'Viewer' are the only valid options for folderPermission." })
	public folderPermission: FolderPermissionOption;

	public outerBounds?: number[][];

	// The places of its organization it has (docs/lugares_y_espacios.md): { mode: all | restricted, places: [{ buildingId |
	// floorId | spaceId }] }
	@IsOptional()
	@IsObject()
	public groupPlaces?: IGroupPlaces;

	// or only one, as before: a feature of a floor of its main building (0: the whole floor)
	@IsOptional()
	@IsNumber()
	public floorNumber?: number;

	@IsOptional()
	@IsNumber()
	public featureIndex?: number;

	@IsString()
	public mqttAccessControl: string;

	@IsBoolean()
	public llmEnabled: boolean;

	@IsBoolean()
	public gpuUsageEnabled: boolean;

	// Knowledge base (RAG) of its groups: off unless enabled.
	@IsOptional()
	@IsBoolean()
	public ragEnabled?: boolean;

	// Files attached to the chat (photos of the phone, Telegram...) may be sent to the organization's LLM
	// provider: off unless enabled (photos of people or internal documents may have to stay in the platform).
	@IsOptional()
	@IsBoolean()
	public chatAttachmentsEnabled?: boolean;

	// IANA time zone of the group ("": not set, UTC): the AI agents' times
	// when the user's own is not known.
	@IsOptional()
	@IsTimeZone()
	public timezone?: string;

	@ValidateNested({ each: true })
	@Type(() => CreateGroupAdminDto)
	public groupAdminDataArray: CreateGroupAdminDto[];
}

export default CreateGroupDto;