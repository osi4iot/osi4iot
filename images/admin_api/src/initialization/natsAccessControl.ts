import pool from "../config/dbconfig";

// The access control of the organizations, groups and topics was called mqtt_access_control: it is that of NATS
// (auth_callout gives with it the permissions of the clients, MQTT ones included). Its columns are renamed in the
// platforms of before. Every replica runs it before anything else: all the reads and writes take the new name.

const LOCK_KEY = 4_736_131; // pg_advisory_xact_lock of this migration

export const renameNatsAccessControlColumns = async (): Promise<number> => {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
		const old = await client.query<{ table: string }>(
			`SELECT o.table_name AS "table" FROM information_schema.columns o
			WHERE o.table_schema = 'grafanadb' AND o.table_name IN ('org', 'group', 'topic')
				AND o.column_name = 'mqtt_access_control'
				AND NOT EXISTS (SELECT 1 FROM information_schema.columns n WHERE n.table_schema = o.table_schema
					AND n.table_name = o.table_name AND n.column_name = 'nats_access_control')`
		);
		for (const { table } of old.rows) {
			await client.query(`ALTER TABLE grafanadb."${table}" RENAME COLUMN mqtt_access_control TO nats_access_control`);
		}
		await client.query("COMMIT");
		return old.rows.length;
	} catch (err) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw err;
	} finally {
		client.release();
	}
};
