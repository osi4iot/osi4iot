import pool from "../../config/dbconfig";

// Copies a template again onto the assets made with it (when its editor asks for it): its name, icon, marker,
// geolocation mode and state format. Returns how many assets changed.
export const applyAssetTemplate = async (assetTypeId: number): Promise<number> => {
	const result = await pool.query(
		`UPDATE platform.asset a SET type_name = t.type, icon_svg_file_name = t.icon_svg_file_name,
			icon_svg_string = t.icon_svg_string, geolocation_mode = COALESCE(t.geolocation_mode, 'static'),
			marker_svg_file_name = t.marker_svg_file_name, marker_svg_string = t.marker_svg_string,
			asset_state_format = COALESCE(t.asset_state_format, '{}'::jsonb), updated = NOW()
		FROM platform.asset_type t WHERE t.id = $1 AND a.asset_type_id = t.id`,
		[assetTypeId]
	);
	return result.rowCount ?? 0;
};

// The same for the sensors made with a sensor template: its name and icon (their measurements are their own).
export const applySensorTemplate = async (sensorTypeId: number): Promise<number> => {
	const result = await pool.query(
		`UPDATE platform.sensor s SET type_name = t.type, icon_svg_file_name = t.icon_svg_file_name,
			icon_svg_string = t.icon_svg_string, updated = NOW()
		FROM platform.sensor_type t WHERE t.id = $1 AND s.sensor_type_id = t.id`,
		[sensorTypeId]
	);
	return result.rowCount ?? 0;
};
