import { IsString, Length } from "class-validator";
import type { Id } from "../../../types/id";
import { IsId } from "../../../utils/validators/isId";

// A model of a LLM provider of the account
class LlmGrantDto {
	@IsId()
	public providerId: Id;

	@IsString()
	@Length(1, 190)
	public model: string;
}

export default LlmGrantDto;
