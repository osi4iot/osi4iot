import { Matches, ValidationOptions } from "class-validator";
import { ID } from "../../types/id";

// An id of the platform in a body (types/id.ts)
export const IsId = (options?: ValidationOptions): PropertyDecorator =>
	Matches(ID, { message: "$property must be an id", ...options });
