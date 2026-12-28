import { IsId } from "../../utils/validators/isId";
import type { Id } from "../../types/id";
import { IsOptional, IsString, MaxLength } from "class-validator";

class CreateSensorDto {
	@IsId()
	public topicId: Id;

	@IsString()
	public description: string;

	sensorType: string;

	@IsString()
	public sensorRef: string;

	// its icon
	@IsOptional()
	@IsString()
	public iconSvgString?: string;

	@IsOptional()
	@IsString()
	@MaxLength(100)
	public iconSvgFileName?: string;

	// Fields it measures, with label and units (see utils/measurements.ts)
	@IsOptional()
	@IsString()
	public measurements?: string;

	// Obsoleto (versiones anteriores, mismo contenido como JSON schema): se convierte a measurements
	@IsOptional()
	@IsString()
	public payloadJsonSchema?: string;
}

export default CreateSensorDto;