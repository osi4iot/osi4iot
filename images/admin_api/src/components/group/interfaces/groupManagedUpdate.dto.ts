import { IsString } from "class-validator";

class UpdateGroupManagedDto {
	@IsString()
	public telegramInvitationLink: string;

	@IsString()
	public telegramChatId?: string;
}

export default UpdateGroupManagedDto;