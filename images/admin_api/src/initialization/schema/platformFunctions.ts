// The functions and triggers of the tables of the platform (platformTables.ts)

// What each table takes its account_id from: the table it hangs from, and its column. The rest of the pairs are what else a
// row names: it must be of the same account, whoever writes it
type Reference = [table: string, column: string];
export const ACCOUNT_PARENTS: Record<string, Reference[]> = {
	floor: [["building", "building_id"]],
	space: [["floor", "floor_id"]],
	org_member: [["org", "org_id"]],
	org_building: [["org", "org_id"], ["building", "building_id"]],
	org_llm_model: [["org", "org_id"], ["llm_provider", "provider_id"]],
	notification_channel: [["org", "org_id"]],
	group: [
		["org", "org_id"],
		["notification_channel", "email_notification_channel_id"],
		["notification_channel", "telegram_notification_channel_id"],
	],
	group_role: [["group", "group_id"]],
	group_member: [["group", "group_id"]],
	group_place: [["group", "group_id"], ["building", "building_id"], ["floor", "floor_id"], ["space", "space_id"]],
	nats_service: [["group", "group_id"]],
	asset: [["group", "group_id"], ["floor", "floor_id"], ["space", "space_id"]],
	topic: [["group", "group_id"]],
	topic_message_schema: [["topic", "topic_id"]],
	asset_topic: [["asset", "asset_id"], ["topic", "topic_id"]],
	sensor: [["asset", "asset_id"], ["topic", "topic_id"]],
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
	group_role_folder: [["group_role", "role_id"], ["asset_graph_node", "node_id"]],
	ml_model: [["group", "group_id"]],
	digital_twin: [["group", "group_id"], ["asset", "asset_id"]],
	digital_twin_topic: [["digital_twin", "digital_twin_id"], ["topic", "topic_id"]],
	digital_twin_sensor: [["digital_twin", "digital_twin_id"], ["sensor", "sensor_id"]],
	digital_twin_slide_model: [["digital_twin", "digital_twin_id"]],
	pipeline_tab: [["digital_twin", "digital_twin_id"]],
	fem_model: [["digital_twin", "digital_twin_id"]],
	fem_model_version: [["fem_model", "fem_model_id"]],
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
	own   uuid;
	other uuid;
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

// What a role of a group reaches when it is by folders (docs/roles_por_carpetas.md): admin_api and auth_callout ask here,
// so that they cannot differ. Also in the change 9 of the schema
export const ROLE_FOLDER_FUNCTIONS = `
CREATE OR REPLACE FUNCTION platform.role_folder_of_group() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM platform.group_role r JOIN platform.asset_graph_node n ON n.group_id = r.group_id
		WHERE r.id = NEW.role_id AND n.id = NEW.node_id AND n.kind = 'folder') THEN
		RAISE EXCEPTION 'platform.group_role_folder: the node is not a folder of the group of the role'
			USING ERRCODE = 'integrity_constraint_violation';
	END IF;
	RETURN NEW;
END $$;
CREATE TRIGGER trg_b_role_folder_of_group BEFORE INSERT OR UPDATE ON platform.group_role_folder
	FOR EACH ROW EXECUTE FUNCTION platform.role_folder_of_group();

-- the folders and assets of its group with its level in them (hidden, see, edit): that of the nearest folder above that
-- has one, and that of the rest of the group where none has it. What is inside a root asset goes with it
CREATE OR REPLACE FUNCTION platform.role_nodes(p_role_id uuid) RETURNS TABLE (node_id uuid, asset_id uuid, level text)
LANGUAGE sql STABLE AS $$
	WITH RECURSIVE this_role AS (
		SELECT r.id, r.group_id, r.base, COALESCE(r.permissions->>'byFolders', '') = 'true' AS by_folders,
			CASE WHEN COALESCE(r.permissions->>'byFolders', '') <> 'true' THEN 'edit'
				WHEN r.permissions->>'restOfGroup' IN ('see', 'edit') THEN r.permissions->>'restOfGroup' ELSE 'hidden' END AS rest
		FROM platform.group_role r WHERE r.id = p_role_id
	), own AS (
		SELECT f.node_id, f.level::text AS level FROM platform.group_role_folder f JOIN this_role r ON r.id = f.role_id AND r.by_folders
	), down (id, asset_id, inside, level, depth) AS (
		SELECT n.id, n.asset_id, n.kind = 'asset', COALESCE(own.level, r.rest), 1
		FROM this_role r JOIN platform.asset_graph_node n ON n.group_id = r.group_id AND n.kind IN ('folder', 'asset')
		LEFT JOIN own ON own.node_id = n.id
		WHERE NOT EXISTS (SELECT 1 FROM platform.asset_graph_edge e WHERE e.child_id = n.id AND e.relation = 'contains')
		UNION ALL
		SELECT n.id, n.asset_id, down.inside OR n.kind = 'asset',
			CASE WHEN down.inside THEN down.level ELSE COALESCE(own.level, down.level) END, down.depth + 1
		FROM down JOIN platform.asset_graph_edge e ON e.parent_id = down.id AND e.relation = 'contains'
		JOIN platform.asset_graph_node n ON n.id = e.child_id AND n.kind IN ('folder', 'asset')
		LEFT JOIN own ON own.node_id = n.id
		WHERE down.depth < 128
	)
	SELECT down.id, down.asset_id,
		CASE WHEN r.by_folders AND a.context <> 'asset' THEN 'hidden' -- a control room is of the whole group
			WHEN r.base = 'Viewer' AND down.level = 'edit' THEN 'see' ELSE down.level END
	FROM down CROSS JOIN this_role r LEFT JOIN platform.asset a ON a.id = down.asset_id
$$;

CREATE OR REPLACE FUNCTION platform.role_assets(p_role_id uuid) RETURNS TABLE (asset_id uuid, level text)
LANGUAGE sql STABLE AS $$
	SELECT n.asset_id, n.level FROM platform.role_nodes(p_role_id) n WHERE n.asset_id IS NOT NULL
$$;

-- the topics of the assets that it reaches and of their digital twins. One that only a sensor of them uses is of another
-- asset: seen, not written
CREATE OR REPLACE FUNCTION platform.role_topics(p_role_id uuid) RETURNS TABLE (topic_id uuid, level text)
LANGUAGE sql STABLE AS $$
	WITH mine AS MATERIALIZED (SELECT r.asset_id, r.level FROM platform.role_assets(p_role_id) r WHERE r.level <> 'hidden')
	SELECT t.topic_id, CASE WHEN bool_or(t.level = 'edit') THEN 'edit' ELSE 'see' END FROM (
		SELECT at.topic_id, mine.level FROM mine JOIN platform.asset_topic at ON at.asset_id = mine.asset_id
		UNION ALL
		SELECT dtt.topic_id, mine.level FROM mine JOIN platform.digital_twin dt ON dt.asset_id = mine.asset_id
			JOIN platform.digital_twin_topic dtt ON dtt.digital_twin_id = dt.id
		UNION ALL
		SELECT s.topic_id, 'see' FROM mine JOIN platform.sensor s ON s.asset_id = mine.asset_id WHERE s.topic_id IS NOT NULL
	) t GROUP BY t.topic_id
$$;`;

const S3_FOLDER_FUNCTIONS = `
-- another schema of the parquet files closes the row and opens a new one, with its counters at zero
CREATE FUNCTION platform.scd2_s3_folder() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_new_id uuid;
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
	p_id uuid, p_parquet_schema jsonb, p_last_s3_storage timestamptz DEFAULT NULL,
	p_file_count integer DEFAULT NULL, p_total_bytes bigint DEFAULT NULL
) RETURNS platform.s3_folder LANGUAGE plpgsql AS $$
DECLARE
	v_result platform.s3_folder;
	v_id     uuid;
BEGIN
	PERFORM set_config('app.last_scd2_id', '', true);
	UPDATE platform.s3_folder
	SET parquet_schema      = COALESCE(p_parquet_schema, parquet_schema),
		last_s3_storage     = COALESCE(p_last_s3_storage, last_s3_storage),
		parquet_file_count  = COALESCE(p_file_count, parquet_file_count),
		parquet_total_bytes = COALESCE(p_total_bytes, parquet_total_bytes)
	WHERE id = p_id AND is_current;
	v_id := COALESCE(NULLIF(current_setting('app.last_scd2_id', true), '')::uuid, p_id);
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

// The whole pipeline of a digital twin as a JSON text (components/digitalTwin/pipelineTabs.ts), "" without nodes
export const PIPELINE_FUNCTIONS = `
CREATE OR REPLACE FUNCTION platform.pipeline_data(p_digital_twin_id uuid) RETURNS text LANGUAGE sql STABLE AS $$
	SELECT CASE WHEN count(*) FILTER (WHERE json_array_length(nodes) > 0) = 0 THEN ''
		ELSE json_build_object('version', 2, 'tabs', json_agg(json_build_object('tabUid', tab_uid, 'name', name, 'class', class,
			'enabled', enabled, 'revision', revision, 'limited', limited, 'nodes', nodes) ORDER BY position, name))::text END
	FROM platform.pipeline_tab WHERE digital_twin_id = p_digital_twin_id
$$;`;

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
	ROLE_FOLDER_FUNCTIONS,
	S3_FOLDER_FUNCTIONS,
	TOPIC_FUNCTIONS,
	PIPELINE_FUNCTIONS,
	GRANTS,
].join("\n");
