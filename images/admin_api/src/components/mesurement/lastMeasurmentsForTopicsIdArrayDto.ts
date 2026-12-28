import type { Id } from "../../types/id";
import { IsId } from "../../utils/validators/isId";

class LastMeasurementsForTopicsIdArrayDto {
	@IsId({ each: true })
	public topicsIdArray: Id[];
}

export default LastMeasurementsForTopicsIdArrayDto;