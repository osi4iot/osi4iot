import { Pool, PoolClient } from "pg";
import pool, { hasReadReplicas, readPool } from "../config/dbconfig";
import { logger } from "../config/winston";

// The tables of the platform are in the schema platform (docs/arquitectura_cuentas.md §14.1). Until CLI 2.0.87 they were
// in grafanadb, that of Grafana. At start, before anything else, every replica moves them if they are still there: SET
// SCHEMA takes their indexes, constraints, triggers and sequences, and copies nothing.
//
// Each moved table leaves a view of its name in grafanadb, for what still reads it there: auth_callout, pipelines and the
// replicas of the version before, which live with this one during an update. They go with Grafana (stage 1c).

const PLATFORM = "platform";
const OLD = "grafanadb";
const LOCK_KEY = 4_736_132; // pg_advisory_xact_lock of this migration
const LOCK_TIMEOUT_MS = 5000;
const ATTEMPTS = 24;
const RETRY_MS = 2500;

// (org, user, team and the rest of Grafana's stay in grafanadb until stage 1b)
export const PLATFORM_TABLES = [
	"asset",
	"asset_graph_edge",
	"asset_graph_node",
	"asset_topic",
	"asset_type",
	"building",
	"device",
	"digital_twin",
	"digital_twin_knowledge_document",
	"digital_twin_sensor",
	"digital_twin_slide_model",
	"digital_twin_template_copy",
	"digital_twin_topic",
	"fem_job",
	"fem_job_log",
	"floor",
	"geo_provider_key",
	"group",
	"group_place",
	"knowledge_document",
	"ml_model",
	"nats_service",
	"org_building",
	"org_token",
	"refresh_token",
	"s3_folder",
	"sensor",
	"sensor_type",
	"space",
	"telegram_link_code",
	"topic",
	"topic_message_schema",
	"viewer_layout",
];

// those of the triggers of these tables, and update_s3_folder: their bodies name the schema
export const PLATFORM_FUNCTIONS = [
	"copy_asset_template",
	"copy_sensor_template",
	"scd2_s3_folder",
	"topic_message_schema_history",
	"topic_message_schema_version",
	"update_s3_folder",
];

type Db = Pool | PoolClient;

const kindsOf = async (db: Db, schema: string): Promise<Map<string, string>> => {
	const result = await db.query<{ name: string; kind: string }>(
		`SELECT c.relname AS name, c.relkind AS kind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = $1 AND c.relname = ANY($2::text[]) AND c.relkind IN ('r', 'p', 'v')`,
		[schema, PLATFORM_TABLES]
	);
	return new Map(result.rows.map((row) => [row.name, row.kind]));
};

// pipelines reads the knowledge documents of the digital twins with a role of its own (it exists only when the CLI
// created the rag schema): in the tables, and through the views while it takes them there
const grantToPipelines = async (db: Db): Promise<void> => {
	const role = await db.query("SELECT 1 FROM pg_roles WHERE rolname = 'pipelines_rag'");
	if (!role.rowCount) return;
	for (const schema of [PLATFORM, OLD]) {
		const kinds = await kindsOf(db, schema);
		const tables = ["knowledge_document", "digital_twin_knowledge_document"].filter((table) => kinds.has(table));
		if (tables.length === 0) continue;
		await db.query(`GRANT USAGE ON SCHEMA ${schema} TO pipelines_rag`);
		await db.query(`GRANT SELECT ON ${tables.map((table) => `${schema}.${table}`).join(", ")} TO pipelines_rag`);
	}
};

const createView = (db: Db, table: string) =>
	db.query(`CREATE OR REPLACE VIEW ${OLD}."${table}" AS SELECT * FROM ${PLATFORM}."${table}"`);

const moveFunctions = async (client: PoolClient): Promise<void> => {
	const functions = await client.query<{ oid: number; signature: string }>(
		`SELECT p.oid, p.oid::regprocedure::text AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
		WHERE n.nspname = $1 AND p.proname = ANY($2::text[])`,
		[OLD, PLATFORM_FUNCTIONS]
	);
	for (const { oid, signature } of functions.rows) {
		// (the triggers keep them: they name their function by its oid)
		await client.query(`ALTER FUNCTION ${signature} SET SCHEMA ${PLATFORM}`);
		const definition = await client.query<{ sql: string }>("SELECT pg_get_functiondef($1::oid) AS sql", [oid]);
		await client.query(definition.rows[0].sql.replace(/\bgrafanadb\./g, `${PLATFORM}.`));
		if (signature.includes("update_s3_folder")) {
			// the only one that is called by its name
			await client.query(`CREATE FUNCTION ${OLD}.update_s3_folder(p_id integer, p_parquet_schema jsonb,
				p_last_s3_storage timestamptz DEFAULT NULL, p_file_count integer DEFAULT NULL, p_total_bytes bigint DEFAULT NULL)
				RETURNS ${PLATFORM}.s3_folder LANGUAGE sql AS
				$$ SELECT * FROM ${PLATFORM}.update_s3_folder($1, $2, $3, $4, $5) $$`);
		}
	}
};

const moveTables = async (): Promise<number> => {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
		await client.query(`CREATE SCHEMA IF NOT EXISTS ${PLATFORM}`);
		const old = await kindsOf(client, OLD);
		const moved = await kindsOf(client, PLATFORM);
		const pending = PLATFORM_TABLES.filter((table) => old.has(table) && old.get(table) !== "v");
		const twice = pending.filter((table) => moved.has(table));
		if (twice.length > 0) throw new Error(`These tables are in both schemas, grafanadb and platform: ${twice.join(", ")}`);
		if (pending.length > 0) {
			// a long query of another service must not leave the whole platform waiting behind this one
			await client.query(`SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS}`);
			await client.query(
				`LOCK TABLE ${pending.map((table) => `${OLD}."${table}"`).join(", ")} IN ACCESS EXCLUSIVE MODE`
			);
			for (const table of pending) await client.query(`ALTER TABLE ${OLD}."${table}" SET SCHEMA ${PLATFORM}`);
			await moveFunctions(client);
			for (const table of pending) await createView(client, table);
			await grantToPipelines(client);
		}
		await client.query("COMMIT");
		return pending.length;
	} catch (err) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw err;
	} finally {
		client.release();
	}
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// lock_not_available and deadlock_detected: the tables were in use, and nothing was changed
const isBusy = (err: unknown): boolean => ["55P03", "40P01"].includes((err as { code?: string })?.code ?? "");

// The reads go to other nodes, which may be behind: they must have the tables before this replica serves
const waitForReadReplicas = async (): Promise<void> => {
	if (!hasReadReplicas) return;
	const written = await pool.query<{ lsn: string }>("SELECT pg_current_wal_lsn()::text AS lsn");
	for (let i = 0; i < 60; i++) {
		const read = await readPool
			.query<{ ok: boolean }>(
				"SELECT NOT pg_is_in_recovery() OR pg_last_wal_replay_lsn() >= $1::pg_lsn AS ok",
				[written.rows[0].lsn]
			)
			.catch((): null => null);
		if (read?.rows[0]?.ok) return;
		await wait(500);
	}
	logger.log("warn", "The read replicas of the database are behind after moving the tables to the schema platform");
};

// How many tables were moved. Without them nothing works: a failure stops the start, and the database stays as it was
export const migrateToPlatformSchema = async (): Promise<number> => {
	for (let attempt = 1; ; attempt++) {
		try {
			const moved = await moveTables();
			if (moved > 0) await waitForReadReplicas();
			return moved;
		} catch (err) {
			if (!isBusy(err) || attempt >= ATTEMPTS) throw err;
			logger.log("warn", `The tables of the platform are in use, their move is tried again (${attempt} of ${ATTEMPTS})`);
			await wait(RETRY_MS);
		}
	}
};

// The views of a new platform (its tables are born in platform), and those of the tables with columns added since.
// Called when all the tables are ready
export const completeCompatibilityViews = async (): Promise<void> => {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
		const result = await client.query<{ name: string }>(
			`SELECT t.relname AS name FROM pg_class t JOIN pg_namespace tn ON tn.oid = t.relnamespace AND tn.nspname = $1
			LEFT JOIN pg_namespace vn ON vn.nspname = $2
			LEFT JOIN pg_class v ON v.relnamespace = vn.oid AND v.relname = t.relname
			WHERE t.relkind = 'r' AND t.relname = ANY($3::text[])
				AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped)
					<> (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = v.oid AND a.attnum > 0 AND NOT a.attisdropped)`,
			[PLATFORM, OLD, PLATFORM_TABLES]
		);
		for (const { name } of result.rows) await createView(client, name);
		if (result.rows.length > 0) await grantToPipelines(client);
		await client.query("COMMIT");
	} catch (err) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw err;
	} finally {
		client.release();
	}
};

// PostgreSQL neither drops nor changes the type of a column that a view shows: the view goes, and comes back after it.
// Within a transaction of the caller
export const withoutCompatibilityView = async (
	client: PoolClient,
	table: string,
	change: () => Promise<unknown>
): Promise<void> => {
	const had = (await kindsOf(client, OLD)).get(table) === "v";
	if (had) await client.query(`DROP VIEW ${OLD}."${table}"`);
	await change();
	if (had) {
		await createView(client, table);
		await grantToPipelines(client);
	}
};
