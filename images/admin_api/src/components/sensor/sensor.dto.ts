import { IsNumber, IsOptional, IsString, MaxLength } from "class-validator";

class CreateSensorDto {
	@IsNumber()
	public topicId: number;

	@IsString()
	public description: string;

	sensorType: string;

	// its template; null: a custom sensor
	@IsOptional()
	@IsNumber()
	public sensorTypeId?: number | null;

	@IsString()
	public sensorRef: string;

	// its own icon, without a template (docs/grafo_assets.md §23)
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