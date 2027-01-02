import type { Pool } from "pg";
import { PIPELINE_FUNCTIONS, PLATFORM_FUNCTIONS_SQL, ROLE_FOLDER_FUNCTIONS } from "./platformFunctions";
import { PLATFORM_TABLES_SQL } from "./platformTables";

// The schema platform of patroni_admin: a new platform gets it whole (platformTables.ts, platformFunctions.ts), and one that
// exists, the changes that it does not have. Every replica does it at start, before anything else; the first one works and
// the others wait for it. Everything is one transaction: if it fails, the database stays as it was and admin_api stops.

const LOCK_KEY = 4_736_133; // pg_advisory_xact_lock of the schema

// The changes of the schema after the first one, in order and never edited once published. Each is also in the tables of a
// new platform, which starts at the last version
export const SCHEMA_CHANGES: { version: number; name: string; sql: string }[] = [
	{
		version: 2,
		name: "the tasks: name, percent and memory of a FEM job",
		sql: `ALTER TABLE platform.fem_job ADD COLUMN IF NOT EXISTS node_name varchar(190) NOT NULL DEFAULT '',
			ADD COLUMN IF NOT EXISTS memory_mb integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS percent integer`,
	},
	{
		version: 3,
		name: "the FEM models of the digital twins",
		sql: `CREATE TABLE platform.fem_model (
				id              uuid         PRIMARY KEY DEFAULT uuidv7(),
				digital_twin_id uuid         NOT NULL REFERENCES platform.digital_twin(id) ON DELETE CASCADE,
				account_id      uuid         NOT NULL REFERENCES platform.account(id),
				name            varchar(40)  NOT NULL,
				title           varchar(190) NOT NULL DEFAULT '',
				created_by      varchar(190) NOT NULL DEFAULT '',
				created         timestamptz  NOT NULL DEFAULT now(),
				updated         timestamptz  NOT NULL DEFAULT now(),
				UNIQUE (digital_twin_id, name)
			);

			CREATE TABLE platform.fem_model_version (
				fem_model_id uuid         NOT NULL REFERENCES platform.fem_model(id) ON DELETE CASCADE,
				version      integer      NOT NULL,
				account_id   uuid         NOT NULL REFERENCES platform.account(id),
				state        varchar(20)  NOT NULL DEFAULT 'uploading',
				origin       varchar(20)  NOT NULL DEFAULT '',
				source_name  varchar(200) NOT NULL DEFAULT '',
				source_bytes bigint       NOT NULL DEFAULT 0,
				mesh_hash    varchar(64)  NOT NULL DEFAULT '',
				summary      jsonb        NOT NULL DEFAULT '{}'::jsonb,
				problems     jsonb        NOT NULL DEFAULT '[]'::jsonb,
				error        text         NOT NULL DEFAULT '',
				attempts     integer      NOT NULL DEFAULT 0,
				attempted    timestamptz,
				created_by   varchar(190) NOT NULL DEFAULT '',
				created      timestamptz  NOT NULL DEFAULT now(),
				updated      timestamptz  NOT NULL DEFAULT now(),
				PRIMARY KEY (fem_model_id, version)
			);

			CREATE TRIGGER trg_a_account BEFORE INSERT OR UPDATE OF account_id, digital_twin_id ON platform."fem_model"
				FOR EACH ROW EXECUTE FUNCTION platform.set_account_id('digital_twin', 'digital_twin_id');
			CREATE TRIGGER trg_a_account BEFORE INSERT OR UPDATE OF account_id, fem_model_id ON platform."fem_model_version"
				FOR EACH ROW EXECUTE FUNCTION platform.set_account_id('fem_model', 'fem_model_id');`,
	},
	{
		version: 4,
		name: "the tabs of the pipelines",
		sql: `CREATE TABLE platform.pipeline_tab (
				digital_twin_id uuid         NOT NULL REFERENCES platform.digital_twin(id) ON DELETE CASCADE,
				tab_uid         varchar(40)  NOT NULL,
				account_id      uuid         NOT NULL REFERENCES platform.account(id),
				name            varchar(60)  NOT NULL,
				class           varchar(8)   NOT NULL CHECK (class IN ('View', 'Operate')),
				position        smallint     NOT NULL,
				enabled         boolean      NOT NULL DEFAULT true,
				nodes           json         NOT NULL DEFAULT '[]'::json,
				revision        integer      NOT NULL DEFAULT 1,
				updated_by      varchar(255) NOT NULL DEFAULT '',
				updated         timestamptz  NOT NULL DEFAULT now(),
				PRIMARY KEY (digital_twin_id, tab_uid)
			);

			CREATE TRIGGER trg_a_account BEFORE INSERT OR UPDATE OF account_id, digital_twin_id ON platform."pipeline_tab"
				FOR EACH ROW EXECUTE FUNCTION platform.set_account_id('digital_twin', 'digital_twin_id');

			INSERT INTO platform.pipeline_tab (digital_twin_id, tab_uid, name, class, position, nodes)
			SELECT id, replace(gen_random_uuid()::text, '-', ''), 'Main', 'Operate', 0, pipeline_file_data::json
			FROM platform.digital_twin WHERE pipeline_file_data LIKE '[%';

			ALTER TABLE platform.digital_twin DROP COLUMN pipeline_file_data;

			CREATE FUNCTION platform.pipeline_data(p_digital_twin_id uuid) RETURNS text LANGUAGE sql STABLE AS $$
				SELECT CASE WHEN count(*) FILTER (WHERE json_array_length(nodes) > 0) = 0 THEN ''
					ELSE json_build_object('version', 2, 'tabs', json_agg(json_build_object('tabUid', tab_uid, 'name', name, 'class', class,
						'enabled', enabled, 'revision', revision, 'nodes', nodes) ORDER BY position, name))::text END
				FROM platform.pipeline_tab WHERE digital_twin_id = p_digital_twin_id
			$$;`,
	},
	{
		version: 4,
		name: "the drafts and the runs of the FEM models",
		sql: `ALTER TABLE platform.fem_model_version
				ADD COLUMN source_version integer      NOT NULL DEFAULT 1,
				ADD COLUMN base           integer      NOT NULL DEFAULT 0,
				ADD COLUMN revision       varchar(32)  NOT NULL DEFAULT '',
				ADD COLUMN note           varchar(500) NOT NULL DEFAULT '';
			ALTER TABLE platform.fem_job
				ADD COLUMN fem_model_id      uuid        REFERENCES platform.fem_model(id) ON DELETE SET NULL,
				ADD COLUMN fem_model_version integer,
				ADD COLUMN model_files       jsonb,
				ADD COLUMN pinned            boolean     NOT NULL DEFAULT false,
				ADD COLUMN results           varchar(10) NOT NULL DEFAULT 'kept';
			CREATE INDEX idx_fem_job_fem_model ON platform.fem_job (fem_model_id, created_at DESC) WHERE fem_model_id IS NOT NULL;`,
	},
	{
		version: 5,
		name: "the FEM models meshed here: how, and the job that does it",
		sql: `ALTER TABLE platform.fem_model_version ADD COLUMN IF NOT EXISTS meshing jsonb,
			ADD COLUMN IF NOT EXISTS task varchar(10) NOT NULL DEFAULT 'source',
			ADD COLUMN IF NOT EXISTS job_id varchar(64) NOT NULL DEFAULT ''`,
	},
	{
		version: 6,
		name: "the values of the parameters of a run of a FEM model",
		sql: `ALTER TABLE platform.fem_job ADD COLUMN IF NOT EXISTS parameters jsonb NOT NULL DEFAULT '{}'::jsonb`,
	},
	{
		version: 7,
		name: "the FEM models that the pipeline makes",
		sql: `ALTER TABLE platform.fem_model ADD COLUMN IF NOT EXISTS made_by varchar(20) NOT NULL DEFAULT '';
			ALTER TABLE platform.fem_model_version ADD COLUMN IF NOT EXISTS source_hash varchar(64) NOT NULL DEFAULT ''`,
	},
	{
		version: 8,
		name: "the roles of the groups",
		sql: `CREATE TABLE platform.group_role (
				id          uuid         PRIMARY KEY DEFAULT uuidv7(),
				group_id    uuid         NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
				account_id  uuid         NOT NULL REFERENCES platform.account(id),
				name        varchar(40)  NOT NULL,
				description varchar(190) NOT NULL DEFAULT '',
				base        varchar(16)  NOT NULL CHECK (base IN ('Viewer', 'Editor')),
				permissions jsonb        NOT NULL,
				created     timestamptz  NOT NULL DEFAULT now(),
				updated     timestamptz  NOT NULL DEFAULT now(),
				UNIQUE (group_id, id)
			);
			CREATE UNIQUE INDEX idx_group_role_name ON platform.group_role (group_id, lower(name));

			CREATE TRIGGER trg_a_account BEFORE INSERT OR UPDATE OF account_id, group_id ON platform."group_role"
				FOR EACH ROW EXECUTE FUNCTION platform.set_account_id('group', 'group_id');

			ALTER TABLE platform.group_member ADD COLUMN role_id uuid,
				ADD CONSTRAINT group_member_role_of_group FOREIGN KEY (group_id, role_id) REFERENCES platform.group_role (group_id, id);
			CREATE INDEX idx_group_member_role ON platform.group_member (role_id) WHERE role_id IS NOT NULL;`,
	},
	{
		version: 9,
		name: "the roles by folders of the asset graph",
		sql: `CREATE TABLE platform.group_role_folder (
				role_id    uuid       NOT NULL REFERENCES platform.group_role(id) ON DELETE CASCADE,
				node_id    uuid       NOT NULL REFERENCES platform.asset_graph_node(id) ON DELETE CASCADE,
				account_id uuid       NOT NULL REFERENCES platform.account(id),
				level      varchar(8) NOT NULL CHECK (level IN ('hidden', 'see', 'edit')),
				PRIMARY KEY (role_id, node_id)
			);
			CREATE INDEX idx_group_role_folder_node ON platform.group_role_folder (node_id);

			CREATE TRIGGER trg_a_account BEFORE INSERT OR UPDATE OF account_id, role_id, node_id ON platform."group_role_folder"
				FOR EACH ROW EXECUTE FUNCTION platform.set_account_id('group_role', 'role_id', 'asset_graph_node', 'node_id');

			ALTER TABLE platform.pipeline_tab ADD COLUMN limited boolean NOT NULL DEFAULT false;
			${ROLE_FOLDER_FUNCTIONS}
			${PIPELINE_FUNCTIONS}`,
	},
];

export const FIRST_VERSION = 1;
export const SCHEMA_VERSION = SCHEMA_CHANGES.reduce((last, change) => Math.max(last, change.version), FIRST_VERSION);

const VERSION_TABLE = `CREATE TABLE platform.schema_version (
	version integer      PRIMARY KEY,
	name    varchar(190) NOT NULL,
	applied timestamptz  NOT NULL DEFAULT now()
)`;

export interface ISchemaResult {
	created: boolean;
	applied: string[];
}

export const preparePlatformSchema = async (pool: Pool): Promise<ISchemaResult> => {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
		const found = await client.query<{ version: boolean; schema: boolean; old: boolean }>(
			`SELECT to_regclass('platform.schema_version') IS NOT NULL AS version, to_regnamespace('platform') IS NOT NULL AS schema,
				to_regclass('grafanadb.org') IS NOT NULL AS old`
		);
		const { version, schema, old } = found.rows[0];
		const result: ISchemaResult = { created: false, applied: [] };
		if (!version) {
			if (old || schema) {
				throw new Error(
					"The database is of a platform of CLI 2.0.x: this version does not migrate them, it starts from a new platform"
				);
			}
			await client.query("CREATE SCHEMA platform");
			await client.query(VERSION_TABLE);
			await client.query(PLATFORM_TABLES_SQL);
			await client.query(PLATFORM_FUNCTIONS_SQL);
			await client.query("INSERT INTO platform.schema_version (version, name) VALUES ($1, 'the whole schema')", [
				SCHEMA_VERSION,
			]);
			result.created = true;
		} else {
			const last = await client.query<{ version: number }>("SELECT max(version) AS version FROM platform.schema_version");
			const current = Number(last.rows[0].version);
			if (current > SCHEMA_VERSION) {
				throw new Error(`The database has version ${current} of the schema, and this admin_api knows up to ${SCHEMA_VERSION}`);
			}
			for (const change of SCHEMA_CHANGES.filter((one) => one.version > current)) {
				await client.query(change.sql);
				await client.query("INSERT INTO platform.schema_version (version, name) VALUES ($1, $2)", [change.version, change.name]);
				result.applied.push(change.name);
			}
		}
		await client.query("COMMIT");
		return result;
	} catch (err) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw err;
	} finally {
		client.release();
	}
};
