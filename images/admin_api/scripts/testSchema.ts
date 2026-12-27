// Creates the schema of the platform in an empty database and checks its rules (accounts, templates, versions). It needs a
// PostgreSQL to spend: `TEST_DATABASE_URL=postgres://… pnpm test:schema`. It makes a database of its own and drops it.
import { Pool } from "pg";
import { ACCOUNT_PARENTS } from "../src/initialization/schema/platformFunctions";
import { SCHEMA_VERSION, preparePlatformSchema } from "../src/initialization/schema/platformSchema";

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is not set: a PostgreSQL to spend, never that of a platform");
const DATABASE = `schema_test_${process.pid}`;

let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
	if (!ok) failed++;
	console.log(`${ok ? "ok   " : "FAIL "} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`);
};

const run = async (db: Pool) => {
	const q = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows;
	const id = async (sql: string, values: unknown[] = []) => Number((await q(`${sql} RETURNING id`, values))[0].id);
	const fails = async (name: string, sql: string, text: RegExp) => {
		const error = await db.query(sql).then(() => "it did not fail", (err: Error) => err.message);
		check(name, text.test(error), error);
	};

	const both = await Promise.all([preparePlatformSchema(db), preparePlatformSchema(db)]);
	check("two replicas at once: one creates it", both.filter((one) => one.created).length === 1, both);
	check("again: nothing to do", !(await preparePlatformSchema(db)).created);
	check("its version", Number((await q("SELECT max(version) AS v FROM platform.schema_version"))[0].v) === SCHEMA_VERSION);

	const own = ["account", "account_member", "building", "org", "platform_state", "refresh_token", "schema_version", "telegram_link_code", "user"];
	const tables = (await q("SELECT relname FROM pg_class WHERE relnamespace = 'platform'::regnamespace AND relkind = 'r'")).map(
		(row) => row.relname as string
	);
	const without = tables.filter((table) => !own.includes(table) && !ACCOUNT_PARENTS[table]);
	check("every table takes its account from another, or is known not to", without.length === 0, without);
	const columns = await q(
		`SELECT table_name FROM information_schema.columns WHERE table_schema = 'platform' AND column_name = 'account_id' AND is_nullable = 'NO'`
	);
	const missing = Object.keys(ACCOUNT_PARENTS).filter((table) => !columns.some((row) => row.table_name === table));
	check("account_id is there and not null", missing.length === 0, missing);

	// two accounts, each with its site, organization, group and asset
	const seed = async (n: number) => {
		const account = await id(`INSERT INTO platform.account (account_uid, name, acronym) VALUES ($1, $2, $3)`, [`ac${n}`, `Account ${n}`, `A${n}`]);
		const user = await id(`INSERT INTO platform."user" (login, email) VALUES ($1, $2)`, [`user${n}`, `u${n}@example.org`]);
		const site = await id(`INSERT INTO platform.building (account_id, name) VALUES ($1, 'Main site')`, [account]);
		const floor = await id(`INSERT INTO platform.floor (building_id, floor_number) VALUES ($1, 0)`, [site]);
		const space = await id(`INSERT INTO platform.space (space_uid, floor_id, name, feature_index, geometry) VALUES ($1, $2, 'S', 1, '{}')`, [`sp${n}`, floor]);
		const org = await id(`INSERT INTO platform.org (account_id, name, acronym, org_hash) VALUES ($1, 'Org', 'ORG', $2)`, [account, `h${n}`]);
		await q(`INSERT INTO platform.org_member (org_id, user_id, role) VALUES ($1, $2, 'Admin')`, [org, user]);
		await q(`INSERT INTO platform.org_building (org_id, building_id) VALUES ($1, $2)`, [org, site]);
		const group = await id(`INSERT INTO platform."group" (org_id, name, acronym, group_uid) VALUES ($1, 'Workshop', 'WS', $2)`, [org, `g${n}`]);
		await q(`INSERT INTO platform.group_member (group_id, user_id, role) VALUES ($1, $2, 'Admin')`, [group, user]);
		const type = await id(`INSERT INTO platform.asset_type (org_id, asset_type_uid, type) VALUES ($1, $2, 'Pump')`, [org, `at${n}`]);
		const asset = await id(`INSERT INTO platform.asset (group_id, asset_uid, description, asset_type_id, space_id) VALUES ($1, $2, 'Pump 1', $3, $4)`, [group, `a${n}`, type, space]);
		const topic = await id(`INSERT INTO platform.topic (group_id, topic_type, topic_uid) VALUES ($1, 'dev2pdb', $2)`, [group, `t${n}`]);
		const sensorType = await id(`INSERT INTO platform.sensor_type (org_id, sensor_type_uid, type, default_measurements) VALUES ($1, $2, 'Temp', '{"t":1}')`, [org, `st${n}`]);
		const sensor = await id(`INSERT INTO platform.sensor (asset_id, topic_id, sensor_uid, sensor_type_id) VALUES ($1, $2, $3, $4)`, [asset, topic, `s${n}`, sensorType]);
		const twin = await id(`INSERT INTO platform.digital_twin (group_id, asset_id, digital_twin_uid) VALUES ($1, $2, $3)`, [group, asset, `d${n}`]);
		await q(`INSERT INTO platform.fem_job (id, org_id, group_id, kind, source) VALUES ($1, $2, $3, 'solve', 'agent')`, [`j${n}`, org, group]);
		await q(`INSERT INTO platform.fem_job_log (job_id, attempt, line_from, lines) VALUES ($1, 1, 0, '[]')`, [`j${n}`]);
		return { account, user, site, floor, space, org, group, type, asset, topic, sensor, twin };
	};
	const a = await seed(1);
	const b = await seed(2);
	check("two accounts may use the same names", true);
	for (const table of ["floor", "space", "group", "asset", "topic", "topic_message_schema", "sensor", "digital_twin", "fem_job_log"]) {
		const rows = await q(`SELECT array_agg(account_id ORDER BY account_id) AS ids FROM platform."${table}"`);
		check(`${table}: each row in its account`, JSON.stringify(rows[0].ids.map(Number)) === JSON.stringify([a.account, b.account]), rows);
	}
	check("a user of an organization is of its account", (await q("SELECT 1 FROM platform.account_member WHERE role = 'Member'")).length === 2);
	check("a new asset copies its template", (await q("SELECT type_name FROM platform.asset WHERE id = $1", [a.asset]))[0].type_name === "Pump");
	check("a new sensor copies the measurements", (await q("SELECT measurements FROM platform.sensor WHERE id = $1", [a.sensor]))[0].measurements.t === 1);

	await q("UPDATE platform.account_member SET role = 'Admin' WHERE user_id = $1", [b.user]);
	const third = await id(`INSERT INTO platform.org (account_id, name, acronym, org_hash) VALUES ($1, 'Third', 'TH', 'h3')`, [b.account]);
	const admins = await q("SELECT user_id FROM platform.org_admin WHERE org_id = $1", [third]);
	check("the administrator of an account administers its organizations", admins.length === 1 && Number(admins[0].user_id) === b.user, admins);

	const other = /is of another account/;
	await fails("a site of another account", `INSERT INTO platform.org_building (org_id, building_id) VALUES (${a.org}, ${b.site})`, other);
	await fails("a place of another account", `UPDATE platform.asset SET space_id = ${b.space} WHERE id = ${a.asset}`, other);
	await fails("a template of another account", `UPDATE platform.asset SET asset_type_id = ${b.type} WHERE id = ${a.asset}`, other);
	await fails("a topic of another account", `INSERT INTO platform.asset_topic (asset_id, topic_id, topic_ref) VALUES (${a.asset}, ${b.topic}, 'x')`, other);
	await fails("a group that does not exist", `INSERT INTO platform.topic (group_id, topic_type, topic_uid) VALUES (999, 'x', 'x')`, /does not exist/);
	await fails("the account of an organization changes", `UPDATE platform.org SET account_id = ${b.account} WHERE id = ${a.org}`, /cannot change/);
	await fails("an account with organizations is deleted", `DELETE FROM platform.account WHERE id = ${a.account}`, /violates foreign key/);
	await fails("the same name twice in an account", `INSERT INTO platform."group" (org_id, name, acronym, group_uid) VALUES (${a.org}, 'Workshop', 'X', 'x')`, /duplicate key/);
	await fails("the same email in capitals", `INSERT INTO platform."user" (login, email) VALUES ('x', 'U1@EXAMPLE.org')`, /duplicate key/);
	await q("UPDATE platform.asset SET account_id = $1 WHERE id = $2", [b.account, a.asset]);
	check("account_id cannot be forged", Number((await q("SELECT account_id FROM platform.asset WHERE id = $1", [a.asset]))[0].account_id) === a.account);

	const folder = await id(`INSERT INTO platform.s3_folder (group_id, asset_id, folderName, parquet_schema) VALUES ($1, $2, 'raw', '{"v":1}')`, [a.group, a.asset]);
	const same = (await q(`SELECT * FROM platform.update_s3_folder(p_id => $1, p_parquet_schema => NULL::jsonb, p_file_count => 3)`, [folder]))[0];
	const next = (await q(`SELECT * FROM platform.update_s3_folder(p_id => $1, p_parquet_schema => '{"v":2}'::jsonb)`, [folder]))[0];
	check("s3_folder: counters in the same version", Number(same.id) === folder && same.parquet_file_count === 3, same);
	check("s3_folder: another schema, another version", next.version === 2 && next.is_current && next.parquet_file_count === 0, next);
	await q(`UPDATE platform.topic SET message_schema = '{"a":1}' WHERE id = $1`, [a.topic]);
	await q(`UPDATE platform.topic SET message_schema = '{"a":2}' WHERE id = $1`, [a.topic]);
	const versions = await q("SELECT version, is_current FROM platform.topic_message_schema WHERE topic_id = $1 ORDER BY version", [a.topic]);
	check("topic: the versions of its message schema", versions.length === 2 && versions[1].is_current && !versions[0].is_current, versions);

	// a platform with the first version of the schema gets the changes, once
	await q("ALTER TABLE platform.org DROP CONSTRAINT org_role_check");
	await q("ALTER TABLE platform.org ADD CONSTRAINT org_role_check CHECK (role IN ('Main', 'Generic', 'Provider'))");
	await q("UPDATE platform.org SET role = 'Provider' WHERE id = $1", [third]);
	await q("DELETE FROM platform.schema_version");
	await q("INSERT INTO platform.schema_version (version, name) VALUES (1, 'the whole schema')");
	const changed = await preparePlatformSchema(db);
	check("the changes of the schema are applied", !changed.created && changed.applied.length === SCHEMA_VERSION - 1, changed);
	check("and only once", (await preparePlatformSchema(db)).applied.length === 0);
	check("no organization is Provider", (await q("SELECT role FROM platform.org WHERE id = $1", [third]))[0].role === "Generic");
	await fails("nor can be", `UPDATE platform.org SET role = 'Provider' WHERE id = ${third}`, /org_role_check/);

	await q("DELETE FROM platform.org WHERE id = $1", [a.org]);
	const left = await q(`SELECT (SELECT count(*) FROM platform.asset WHERE account_id = $1) + (SELECT count(*) FROM platform.sensor WHERE account_id = $1)
		+ (SELECT count(*) FROM platform.fem_job_log WHERE account_id = $1) + (SELECT count(*) FROM platform.digital_twin WHERE account_id = $1) AS n`, [a.account]);
	check("deleting an organization deletes what is its, and only that", Number(left[0].n) === 0 && (await q("SELECT 1 FROM platform.asset")).length === 1, left);
};

const main = async () => {
	const admin = new Pool({ connectionString: url, max: 1 });
	await admin.query(`CREATE DATABASE ${DATABASE}`);
	const testUrl = new URL(url);
	testUrl.pathname = `/${DATABASE}`;
	const db = new Pool({ connectionString: testUrl.toString(), max: 4 });
	try {
		await run(db);
	} finally {
		await db.end();
		await admin.query(`DROP DATABASE ${DATABASE}`);
		await admin.end();
	}
	console.log(failed === 0 ? "all right" : `${failed} failed`);
	process.exit(failed === 0 ? 0 : 1);
};
void main();
