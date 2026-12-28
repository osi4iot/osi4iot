import type { Id } from "../../types/id";
import { IsOptional, IsString } from "class-validator";

class CreateAssetSensorsRefDto {
	topicId?: Id;

	@IsString()
	public sensorRef: string;

	@IsString()
	public sensorType: string;

	@IsString()
	public topicRef: string;

	@IsString()
	public description: string;

	// its icon (that of sensorType, when it is one of the platform and this is left out)
	@IsOptional()
	@IsString()
	public iconSvgString?: string;

	// Fields it measures, with label and units (see utils/measurements.ts)
	@IsOptional()
	@IsString()
	public measurements?: string;

	// Obsoleto (versiones anteriores, mismo contenido como JSON schema): se convierte a measurements
	@IsOptional()
	@IsString()
	public payloadJsonSchema?: string;
}

export default CreateAssetSensorsRefDto;
