import { IsBoolean, IsNumber, IsOptional, IsString } from "class-validator";
import { IsTimeZone } from "../../../utils/validators/isTimeZone";

class UpdateGroupDto {
	@IsString()
	public name: string;

	@IsString()
	public acronym: string;

	@IsString()
	public telegramInvitationLink?: string;

	@IsString()
	public telegramChatId?: string;

	@IsNumber()
	public floorNumber: number;

	@IsNumber()
	public featureIndex: number;

	@IsString()
	public natsAccessControl: string;

	@IsBoolean()
	public llmEnabled: boolean;

	@IsBoolean()
	public gpuUsageEnabled: boolean;

	// Knowledge base (RAG) of its groups: off unless enabled.
	@IsOptional()
	@IsBoolean()
	public ragEnabled?: boolean;

	// Calculations of the wind around buildings (jobs cfd_wind: hours of OpenFOAM in fem_runner): off unless enabled.
	@IsOptional()
	@IsBoolean()
	public cfdEnabled?: boolean;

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
}

export default UpdateGroupDto;