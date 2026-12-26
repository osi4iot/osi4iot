import pool from "../../config/dbconfig";

// Templates (docs/grafo_assets.md §12, stage G3a). The asset types and sensor types are the templates: an asset or a
// sensor made from one gets a COPY of what the template gives (the type's name, its icon, the marker, the geolocation
// mode and the state format of an asset; the name, icon and default measurements of a sensor), and from then on it
// is independent: changing or deleting the template does not change what was made with it (the foreign keys are
// ON DELETE SET NULL, no longer CASCADE).
//
// The copy is made by triggers when an asset or sensor is inserted or its template changes, so every path that
// creates them (forms, organizations, control rooms, mobile sensors) copies alike. Every replica runs this before
// serving: the reads take these columns.

const LOCK_KEY = 4_736_120; // pg_advisory_xact_lock of this migration

export const ensureTemplateColumns = async (): Promise<void> => {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
		// what an asset copies from its template
		await client.query(`ALTER TABLE grafanadb.asset
			ADD COLUMN IF NOT EXISTS type_name varchar(40),
			ADD COLUMN IF NOT EXISTS icon_svg_file_name varchar(100),
			ADD COLUMN IF NOT EXISTS icon_svg_string text,
			ADD COLUMN IF NOT EXISTS geolocation_mode varchar(40) NOT NULL DEFAULT 'static',
			ADD COLUMN IF NOT EXISTS marker_svg_file_name varchar(100),
			ADD COLUMN IF NOT EXISTS marker_svg_string text,
			ADD COLUMN IF NOT EXISTS asset_state_format jsonb NOT NULL DEFAULT '{}'::jsonb`);
		// what a sensor copies from its template
		await client.query(`ALTER TABLE grafanadb.sensor
			ADD COLUMN IF NOT EXISTS type_name varchar(40),
			ADD COLUMN IF NOT EXISTS icon_svg_file_name varchar(100),
			ADD COLUMN IF NOT EXISTS icon_svg_string text`);
		// an asset template says whether its assets are physical or conceptual (§18)
		await client.query(`ALTER TABLE grafanadb.asset_type
			ADD COLUMN IF NOT EXISTS nature varchar(16) NOT NULL DEFAULT 'physical'`);
		// and what its assets get: topics, sensors and devices (stage G3b, templateStructure.ts)
		await client.query(`ALTER TABLE grafanadb.asset_type
			ADD COLUMN IF NOT EXISTS structure jsonb NOT NULL DEFAULT '{}'::jsonb`);
		// (the access control of its topics was called mqttAccessControl)
		await client.query(`UPDATE grafanadb.asset_type
			SET structure = replace(structure::text, '"mqttAccessControl":', '"natsAccessControl":')::jsonb
			WHERE structure::text LIKE '%"mqttAccessControl":%'`);
		// and its digital twin's viewer data (stage G3c, templateTwin.ts): null when it has none
		await client.query(`ALTER TABLE grafanadb.asset_type ADD COLUMN IF NOT EXISTS twin jsonb`);
		// the copy of a template's viewer data to the twin of a new asset (stage G3c2): its progress
		await client.query(`CREATE TABLE IF NOT EXISTS grafanadb.digital_twin_template_copy(
			digital_twin_id bigint PRIMARY KEY REFERENCES grafanadb.digital_twin(id) ON DELETE CASCADE,
			template VARCHAR(40) NOT NULL DEFAULT '',
			total integer NOT NULL DEFAULT 0,
			copied integer NOT NULL DEFAULT 0,
			status VARCHAR(20) NOT NULL DEFAULT 'copying',
			error TEXT NOT NULL DEFAULT '',
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
		await client.query(`DO $$ BEGIN
			IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_asset_type_nature') THEN
				ALTER TABLE grafanadb.asset_type ADD CONSTRAINT chk_asset_type_nature CHECK (nature IN ('physical', 'conceptual'));
			END IF;
		END $$`);

		await client.query(`CREATE OR REPLACE FUNCTION grafanadb.copy_asset_template() RETURNS trigger AS $$
		BEGIN
			IF NEW.asset_type_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.asset_type_id IS DISTINCT FROM OLD.asset_type_id) THEN
				SELECT t.type, t.icon_svg_file_name, t.icon_svg_string, t.geolocation_mode, t.marker_svg_file_name,
				       t.marker_svg_string, t.asset_state_format
				INTO NEW.type_name, NEW.icon_svg_file_name, NEW.icon_svg_string, NEW.geolocation_mode,
				     NEW.marker_svg_file_name, NEW.marker_svg_string, NEW.asset_state_format
				FROM grafanadb.asset_type t WHERE t.id = NEW.asset_type_id;
				NEW.geolocation_mode := COALESCE(NEW.geolocation_mode, 'static');
				NEW.asset_state_format := COALESCE(NEW.asset_state_format, '{}'::jsonb);
			END IF;
			RETURN NEW;
		END $$ LANGUAGE plpgsql`);
		await client.query(`CREATE OR REPLACE TRIGGER trg_copy_asset_template
			BEFORE INSERT OR UPDATE OF asset_type_id ON grafanadb.asset
			FOR EACH ROW EXECUTE FUNCTION grafanadb.copy_asset_template()`);

		// a sensor without measurements of its own takes the template's (before, the reads fell back to them)
		await client.query(`CREATE OR REPLACE FUNCTION grafanadb.copy_sensor_template() RETURNS trigger AS $$
		DECLARE defaults jsonb;
		BEGIN
			IF NEW.sensor_type_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.sensor_type_id IS DISTINCT FROM OLD.sensor_type_id) THEN
				SELECT t.type, t.icon_svg_file_name, t.icon_svg_string, t.default_measurements
				INTO NEW.type_name, NEW.icon_svg_file_name, NEW.icon_svg_string, defaults
				FROM grafanadb.sensor_type t WHERE t.id = NEW.sensor_type_id;
				IF NEW.measurements IS NULL OR NEW.measurements IN ('{}'::jsonb, '[]'::jsonb) THEN
					NEW.measurements := COALESCE(defaults, '{}'::jsonb);
				END IF;
			END IF;
			RETURN NEW;
		END $$ LANGUAGE plpgsql`);
		await client.query(`CREATE OR REPLACE TRIGGER trg_copy_sensor_template
			BEFORE INSERT OR UPDATE OF sensor_type_id ON grafanadb.sensor
			FOR EACH ROW EXECUTE FUNCTION grafanadb.copy_sensor_template()`);

		// the copy for what exists (once: only the rows without it)
		await client.query(`UPDATE grafanadb.asset a SET type_name = t.type, icon_svg_file_name = t.icon_svg_file_name,
				icon_svg_string = t.icon_svg_string, geolocation_mode = COALESCE(t.geolocation_mode, 'static'),
				marker_svg_file_name = t.marker_svg_file_name, marker_svg_string = t.marker_svg_string,
				asset_state_format = COALESCE(t.asset_state_format, '{}'::jsonb)
			FROM grafanadb.asset_type t WHERE t.id = a.asset_type_id AND a.type_name IS NULL`);
		await client.query(`UPDATE grafanadb.sensor s SET type_name = t.type, icon_svg_file_name = t.icon_svg_file_name,
				icon_svg_string = t.icon_svg_string,
				measurements = CASE WHEN s.measurements IS NULL OR s.measurements IN ('{}'::jsonb, '[]'::jsonb)
					THEN COALESCE(t.default_measurements, '{}'::jsonb) ELSE s.measurements END
			FROM grafanadb.sensor_type t WHERE t.id = s.sensor_type_id AND s.type_name IS NULL`);

		// deleting a template no longer deletes what was made with it
		for (const [table, constraint, column, target] of [
			["asset", "fk_asset_type_id", "asset_type_id", "asset_type"],
			["sensor", "fk_sensor_type_id", "sensor_type_id", "sensor_type"],
		]) {
			await client.query(`DO $$ BEGIN
				IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${constraint}' AND confdeltype <> 'n'
				           AND conrelid = 'grafanadb.${table}'::regclass) THEN
					ALTER TABLE grafanadb.${table} DROP CONSTRAINT ${constraint};
					ALTER TABLE grafanadb.${table} ADD CONSTRAINT ${constraint} FOREIGN KEY (${column})
						REFERENCES grafanadb.${target}(id) ON DELETE SET NULL;
				END IF;
			END $$`);
		}
		await client.query("COMMIT");
	} catch (err) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw err;
	} finally {
		client.release();
	}
};

// Copies a template again onto the assets made with it (when its editor asks for it): its name, icon, marker,
// geolocation mode and state format. Returns how many assets changed.
export const applyAssetTemplate = async (assetTypeId: number): Promise<number> => {
	const result = await pool.query(
		`UPDATE grafanadb.asset a SET type_name = t.type, icon_svg_file_name = t.icon_svg_file_name,
			icon_svg_string = t.icon_svg_string, geolocation_mode = COALESCE(t.geolocation_mode, 'static'),
			marker_svg_file_name = t.marker_svg_file_name, marker_svg_string = t.marker_svg_string,
			asset_state_format = COALESCE(t.asset_state_format, '{}'::jsonb), updated = NOW()
		FROM grafanadb.asset_type t WHERE t.id = $1 AND a.asset_type_id = t.id`,
		[assetTypeId]
	);
	return result.rowCount ?? 0;
};

// The same for the sensors made with a sensor template: its name and icon (their measurements are their own).
export const applySensorTemplate = async (sensorTypeId: number): Promise<number> => {
	const result = await pool.query(
		`UPDATE grafanadb.sensor s SET type_name = t.type, icon_svg_file_name = t.icon_svg_file_name,
			icon_svg_string = t.icon_svg_string, updated = NOW()
		FROM grafanadb.sensor_type t WHERE t.id = $1 AND s.sensor_type_id = t.id`,
		[sensorTypeId]
	);
	return result.rowCount ?? 0;
};
