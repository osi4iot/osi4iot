import { IsBoolean, IsNotEmpty, IsOptional, IsString, Matches } from "class-validator";

class CreateSensorTypeDto {
	orgId: number;

	@IsString()
	public type: string;

	@IsString()
	public iconSvgFileName: string;

	// Required: it is how the sensor is drawn around its asset.
	@IsString()
	@IsNotEmpty({ message: "The icon svg file of the sensor type is required" })
	@Matches(/<svg[\s>]/i, { message: "The icon of the sensor type must be an svg file" })
	public iconSvgString: string;

	// Obsolete since the sensors have no Grafana dashboards (docs/grafo_assets.md, G2c): accepted and kept, not asked
	@IsOptional()
	@IsString()
	public dashboardRefreshString?: string;

	@IsOptional()
	@IsString()
	public dashboardTimeWindow?: string;

	// Default measurements of its sensors (see utils/measurements.ts)
	@IsOptional()
	@IsString()
	public defaultMeasurements?: string;

	// Obsoleto (versiones anteriores, como JSON schema): se convierte a defaultMeasurements
	@IsOptional()
	@IsString()
	public defaultPayloadJsonSchema?: string;

	// on an edit: copy the name and icon again to the sensors made with it (stage G3a)
	@IsOptional()
	@IsBoolean()
	public applyToExisting?: boolean;

	isPredefined: boolean;
}

export default CreateSensorTypeDto;