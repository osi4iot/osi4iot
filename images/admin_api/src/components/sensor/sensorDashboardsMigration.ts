// Stage G2c of the asset graph (docs/grafo_assets.md §15, §20): the sensors no longer have a Grafana dashboard of
// their own. On platforms of older versions this deletes the dashboard of each sensor (in Grafana's tables) and the
// columns sensor.dashboard_id and sensor.dashboard_url, once (it does nothing when the columns are gone). The
// monitoring dashboards of the platform (those of the system monitoring sensors: logs, hosts, containers, volumes,
// WAL archiver) and those of the digital twins are kept: only their link with the sensor goes.
import pool from "../../config/dbconfig";
import { withoutCompatibilityView } from "../../initialization/platformSchema";

// the types of the sensors of the system monitoring asset, whose dashboards are the platform's monitoring
export const SYSTEM_MONITORING_SENSOR_TYPES = [
	"Service logs",
	"Host metrics",
	"Container metrics",
	"Volume metrics",
	"WAL archiver metrics",
];

// Grafana's tables that name a dashboard by its id: their rows of a deleted dashboard go with it
const DASHBOARD_TABLES = ["dashboard_tag", "dashboard_version", "dashboard_acl", "star", "alert", "annotation"];

// How many dashboards were deleted (null: nothing to do, the columns were already gone)
export const removeSensorDashboards = async (): Promise<number | null> => {
	const column = await pool.query(
		`SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'platform' AND table_name = 'sensor' AND column_name = 'dashboard_id'`
	);
	if (!column.rowCount) return null;
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		// no sensor is created or deleted meanwhile
		await client.query("LOCK TABLE platform.sensor IN SHARE ROW EXCLUSIVE MODE");
		const ids = await client.query<{ id: string }>(
			`SELECT DISTINCT s.dashboard_id AS id FROM platform.sensor s
			LEFT JOIN platform.sensor_type st ON st.id = s.sensor_type_id
			WHERE s.dashboard_id IS NOT NULL
			AND (st.type IS NULL OR st.type <> ALL($1::text[]))
			AND NOT EXISTS (SELECT 1 FROM platform.digital_twin dt WHERE dt.dashboard_id = s.dashboard_id)`,
			[SYSTEM_MONITORING_SENSOR_TYPES]
		);
		const dashboardIds = ids.rows.map((row) => Number(row.id));
		// first the columns: their foreign key deletes the sensor with its dashboard (ON DELETE CASCADE)
		await withoutCompatibilityView(client, "sensor", () =>
			client.query(`ALTER TABLE platform.sensor DROP COLUMN IF EXISTS dashboard_url, DROP COLUMN IF EXISTS dashboard_id`)
		);
		if (dashboardIds.length > 0) {
			const tables = await client.query<{ table: string }>(
				`SELECT table_name AS table FROM information_schema.columns
				WHERE table_schema = 'grafanadb' AND column_name = 'dashboard_id' AND table_name = ANY($1::text[])`,
				[DASHBOARD_TABLES]
			);
			for (const { table } of tables.rows) {
				await client.query(`DELETE FROM grafanadb."${table}" WHERE dashboard_id = ANY($1::bigint[])`, [dashboardIds]);
			}
			await client.query(`DELETE FROM grafanadb.dashboard WHERE id = ANY($1::bigint[]) AND is_folder = false`, [
				dashboardIds,
			]);
		}
		await client.query("COMMIT");
		return dashboardIds.length;
	} catch (error) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw error;
	} finally {
		client.release();
	}
};
