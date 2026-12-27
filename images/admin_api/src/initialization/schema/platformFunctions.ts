// The functions and triggers of the tables of the platform (platformTables.ts)

// What each table takes its account_id from: the table it hangs from, and its column. The rest of the pairs are what else a
// row names: it must be of the same account, whoever writes it
type Reference = [table: string, column: string];
export const ACCOUNT_PARENTS: Record<string, Reference[]> = {
	floor: [["building", "building_id"]],
	space: [["floor", "floor_id"]],
	org_member: [["org", "org_id"]],
	org_building: [["org", "org_id"], ["building", "building_id"]],
	geo_provider_key: [["org", "org_id"]],
	notification_channel: [["org", "org_id"]],
	group: [
		["org", "org_id"],
		["notification_channel", "email_notification_channel_id"],
		["notification_channel", "telegram_notification_channel_id"],
	],
	group_member: [["group", "group_id"]],
	group_place: [["group", "group_id"], ["building", "building_id"], ["floor", "floor_id"], ["space", "space_id"]],
	nats_service: [["group", "group_id"]],
	asset_type: [["org", "org_id"]],
	sensor_type: [["org", "org_id"]],
	asset: [["group", "group_id"], ["asset_type", "asset_type_id"], ["floor", "floor_id"], ["space", "space_id"]],
	topic: [["group", "group_id"]],
	topic_message_schema: [["topic", "topic_id"]],
	asset_topic: [["asset", "asset_id"], ["topic", "topic_id"]],
	sensor: [["asset", "asset_id"], ["topic", "topic_id"], ["sensor_type", "sensor_type_id"]],
	device: [["group", "group_id"]],
	s3_folder: [["group", "group_id"], ["asset", "asset_id"]],
	asset_graph_node: [
		["group", "group_id"],
		["asset", "asset_id"],
		["device", "device_id"],
		["topic", "topic_id"],
		["sensor", "sensor_id"],
	],
	asset_graph_edge: [["group", "group_id"], ["asset_graph_node", "parent_id"], ["asset_graph_node", "child_id"]],
	ml_model: [["group", "group_id"]],
	digital_twin: [["group", "group_id"], ["asset", "asset_id"]],
	digital_twin_topic: [["digital_twin", "digital_twin_id"], ["topic", "topic_id"]],
	digital_twin_sensor: [["digital_twin", "digital_twin_id"], ["sensor", "sensor_id"]],
	digital_twin_slide_model: [["digital_twin", "digital_twin_id"]],
	digital_twin_template_copy: [["digital_twin", "digital_twin_id"]],
	viewer_layout: [["digital_twin", "digital_twin_id"], ["group", "group_id"]],
	knowledge_document: [["group", "group_id"]],
	digital_twin_knowledge_document: [["digital_twin", "digital_twin_id"], ["group", "group_id"]],
	fem_job: [["group", "group_id"], ["org", "org_id"]],
	fem_job_log: [["fem_job", "job_id"]],
};

// The account of an organization and of a site does not change: what hangs from them would keep the old one
const ACCOUNT_FUNCTIONS = `
CREATE FUNCTION platform.set_account_id() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
	own   bigint;
	other bigint;
BEGIN
	EXECUTE format('SELECT p.account_id FROM platform.%I p WHERE p.id = ($1).%I', TG_ARGV[0], TG_ARGV[1]) INTO own USING NEW;
	IF own IS NULL AND TG_OP = 'UPDATE' AND to_jsonb(NEW)->>TG_ARGV[1] = to_jsonb(OLD)->>TG_ARGV[1] THEN
		-- what it hangs from is being deleted, and this row after it: a reference of it set to null on the way
		NEW.account_id := OLD.account_id;
		RETURN NEW;
	END IF;
	IF own IS NULL THEN
		RAISE EXCEPTION 'platform.%: its % (%) does not exist', TG_TABLE_NAME, TG_ARGV[0], to_jsonb(NEW)->>TG_ARGV[1]
			USING ERRCODE = 'foreign_key_violation';
	END IF;
	NEW.account_id := own;
	FOR i IN 2 .. TG_NARGS - 1 BY 2 LOOP
		EXECUTE format('SELECT p.account_id FROM platform.%I p WHERE p.id = ($1).%I', TG_ARGV[i], TG_ARGV[i + 1]) INTO other USING NEW;
		IF other <> own THEN
			RAISE EXCEPTION 'platform.%: its % is of another account', TG_TABLE_NAME, TG_ARGV[i]
				USING ERRCODE = 'integrity_constraint_violation';
		END IF;
	END LOOP;
	RETURN NEW;
END $$;

CREATE FUNCTION platform.keep_account_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'platform.%: its account cannot change', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER trg_keep_account BEFORE UPDATE OF account_id ON platform.org
	FOR EACH ROW WHEN (OLD.account_id <> NEW.account_id) EXECUTE FUNCTION platform.keep_account_id();
CREATE TRIGGER trg_keep_account BEFORE UPDATE OF account_id ON platform.building
	FOR EACH ROW WHEN (OLD.account_id <> NEW.account_id) EXECUTE FUNCTION platform.keep_account_id();

-- a user of an organization is of its account
CREATE FUNCTION platform.add_account_member() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO platform.account_member (account_id, user_id) VALUES (NEW.account_id, NEW.user_id) ON CONFLICT DO NOTHING;
	RETURN NULL;
END $$;
CREATE TRIGGER trg_add_account_member AFTER INSERT ON platform.org_member
	FOR EACH ROW EXECUTE FUNCTION platform.add_account_member();`;

// (their name puts them before the other triggers of the row, which run in alphabetical order)
const accountTriggers = (): string =>
	Object.entries(ACCOUNT_PARENTS)
		.map(([table, references]) => {
			const columns = Array.from(new Set(references.map(([, column]) => column)));
			return `CREATE TRIGGER trg_a_account BEFORE INSERT OR UPDATE OF account_id, ${columns.join(", ")} ON platform."${table}"
	FOR EACH ROW EXECUTE FUNCTION platform.set_account_id(${references.flat().map((name) => `'${name}'`).join(", ")});`;
		})
		.join("\n");

const TEMPLATE_FUNCTIONS = `
CREATE FUNCTION platform.copy_asset_template() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF NEW.asset_type_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.asset_type_id IS DISTINCT FROM OLD.asset_type_id) THEN
		SELECT t.type, t.icon_svg_file_name, t.icon_svg_string, t.geolocation_mode, t.marker_svg_file_name,
			t.marker_svg_string, t.asset_state_format
		INTO NEW.type_name, NEW.icon_svg_file_name, NEW.icon_svg_string, NEW.geolocation_mode,
			NEW.marker_svg_file_name, NEW.marker_svg_string, NEW.asset_state_format
		FROM platform.asset_type t WHERE t.id = NEW.asset_type_id;
	END IF;
	RETURN NEW;
END $$;
CREATE TRIGGER trg_copy_asset_template BEFORE INSERT OR UPDATE OF asset_type_id ON platform.asset
	FOR EACH ROW EXECUTE FUNCTION platform.copy_asset_template();

-- a sensor without measurements of its own takes the template's
CREATE FUNCTION platform.copy_sensor_template() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE defaults jsonb;
BEGIN
	IF NEW.sensor_type_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.sensor_type_id IS DISTINCT FROM OLD.sensor_type_id) THEN
		SELECT t.type, t.icon_svg_file_name, t.icon_svg_string, t.default_measurements
		INTO NEW.type_name, NEW.icon_svg_file_name, NEW.icon_svg_string, defaults
		FROM platform.sensor_type t WHERE t.id = NEW.sensor_type_id;
		IF NEW.measurements IS NULL OR NEW.measurements IN ('{}'::jsonb, '[]'::jsonb) THEN
			NEW.measurements := COALESCE(defaults, '{}'::jsonb);
		END IF;
	END IF;
	RETURN NEW;
END $$;
CREATE TRIGGER trg_copy_sensor_template BEFORE INSERT OR UPDATE OF sensor_type_id ON platform.sensor
	FOR EACH ROW EXECUTE FUNCTION platform.copy_sensor_template();`;

const S3_FOLDER_FUNCTIONS = `
-- another schema of the parquet files closes the row and opens a new one, with its counters at zero
CREATE FUNCTION platform.scd2_s3_folder() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_new_id bigint;
BEGIN
	IF OLD.parquet_schema IS NOT DISTINCT FROM NEW.parquet_schema THEN
		NEW.updated := now();
		RETURN NEW;
	END IF;
	-- (this update finds the row unchanged but for its end: the trigger lets it go)
	UPDATE platform.s3_folder SET valid_to = now(), is_current = false, updated = now() WHERE id = OLD.id;
	INSERT INTO platform.s3_folder (group_id, asset_id, folderName, parquet_schema, version, created)
	VALUES (NEW.group_id, NEW.asset_id, NEW.folderName, NEW.parquet_schema, OLD.version + 1, OLD.created)
	RETURNING id INTO v_new_id;
	-- update_s3_folder answers with it; the original update is cancelled
	PERFORM set_config('app.last_scd2_id', v_new_id::text, true);
	RETURN NULL;
END $$;
CREATE TRIGGER trg_scd2_s3_folder BEFORE UPDATE ON platform.s3_folder
	FOR EACH ROW WHEN (OLD.is_current) EXECUTE FUNCTION platform.scd2_s3_folder();

-- the current row of the folder after the update: its own, or that of its new version
CREATE FUNCTION platform.update_s3_folder(
	p_id bigint, p_parquet_schema jsonb, p_last_s3_storage timestamptz DEFAULT NULL,
	p_file_count integer DEFAULT NULL, p_total_bytes bigint DEFAULT NULL
) RETURNS platform.s3_folder LANGUAGE plpgsql AS $$
DECLARE
	v_result platform.s3_folder;
	v_id     bigint;
BEGIN
	PERFORM set_config('app.last_scd2_id', '', true);
	UPDATE platform.s3_folder
	SET parquet_schema      = COALESCE(p_parquet_schema, parquet_schema),
		last_s3_storage     = COALESCE(p_last_s3_storage, last_s3_storage),
		parquet_file_count  = COALESCE(p_file_count, parquet_file_count),
		parquet_total_bytes = COALESCE(p_total_bytes, parquet_total_bytes)
	WHERE id = p_id AND is_current;
	v_id := COALESCE(NULLIF(current_setting('app.last_scd2_id', true), '')::bigint, p_id);
	SELECT * INTO v_result FROM platform.s3_folder WHERE id = v_id;
	PERFORM set_config('app.last_scd2_id', '', true);
	RETURN v_result;
END $$;`;

const TOPIC_FUNCTIONS = `
-- the version of the message schema: +1 when it changes (not when it replaces the empty schema {})
CREATE FUNCTION platform.topic_message_schema_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		NEW.message_schema_version := 1;
	ELSIF NEW.message_schema IS NOT DISTINCT FROM OLD.message_schema OR OLD.message_schema = '{}'::jsonb THEN
		NEW.message_schema_version := OLD.message_schema_version;
	ELSE
		NEW.message_schema_version := OLD.message_schema_version + 1;
	END IF;
	RETURN NEW;
END $$;
CREATE TRIGGER trg_topic_message_schema_version
	BEFORE INSERT OR UPDATE OF message_schema, message_schema_version ON platform.topic
	FOR EACH ROW EXECUTE FUNCTION platform.topic_message_schema_version();

-- its history: closes the current version and opens the new one
CREATE FUNCTION platform.topic_message_schema_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP = 'UPDATE' THEN
		IF NEW.message_schema IS NOT DISTINCT FROM OLD.message_schema THEN
			RETURN NULL;
		END IF;
		IF NEW.message_schema_version = OLD.message_schema_version THEN
			-- the empty schema of this version is replaced
			UPDATE platform.topic_message_schema SET message_schema = NEW.message_schema, valid_from = now()
			WHERE topic_id = NEW.id AND version = NEW.message_schema_version AND is_current;
			IF FOUND THEN
				RETURN NULL;
			END IF;
		END IF;
	END IF;
	UPDATE platform.topic_message_schema SET valid_to = now(), is_current = false WHERE topic_id = NEW.id AND is_current;
	INSERT INTO platform.topic_message_schema (topic_id, version, message_schema)
	VALUES (NEW.id, NEW.message_schema_version, NEW.message_schema)
	ON CONFLICT (topic_id, version) DO UPDATE
	SET message_schema = EXCLUDED.message_schema, valid_from = now(), valid_to = NULL, is_current = true;
	RETURN NULL;
END $$;
CREATE TRIGGER trg_topic_message_schema_history AFTER INSERT OR UPDATE OF message_schema ON platform.topic
	FOR EACH ROW EXECUTE FUNCTION platform.topic_message_schema_history();`;

// pipelines reads the knowledge documents of the digital twins with a role of its own (post_init.sh creates it with the
// rag schema, when the knowledge bases are on)
const GRANTS = `
DO $$ BEGIN
	IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'pipelines_rag') THEN
		GRANT USAGE ON SCHEMA platform TO pipelines_rag;
		GRANT SELECT ON platform.knowledge_document, platform.digital_twin_knowledge_document TO pipelines_rag;
	END IF;
END $$;`;

export const PLATFORM_FUNCTIONS_SQL = [
	ACCOUNT_FUNCTIONS,
	accountTriggers(),
	TEMPLATE_FUNCTIONS,
	S3_FOLDER_FUNCTIONS,
	TOPIC_FUNCTIONS,
	GRANTS,
].join("\n");
