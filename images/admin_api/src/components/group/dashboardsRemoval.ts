// Stage G4d of the asset graph (docs/grafo_assets.md §22.4): the platform no longer has Grafana dashboards, all the
// charts are in the Viewer (the System metrics panel shows what the monitoring dashboards showed). At start (one
// replica) this deletes the dashboards admin_api made (insertDashboard writes created_by = -1: those of the digital
// twins, the control rooms, the platform's monitoring and the organizations' home), with their rows in Grafana's
// tables, the home preference that names them and the link of the digital twins. The dashboards made by people in
// Grafana (created_by: their user) and the folders stay. Nothing to do once they are gone.
import pool from "../../config/dbconfig";

// Grafana's tables that name a dashboard by its id: their rows of a deleted dashboard go with it
const DASHBOARD_TABLES = ["dashboard_tag", "dashboard_version", "dashboard_acl", "star", "alert", "annotation", "dashboard_provisioning"];

// How many dashboards were deleted
export const removePlatformDashboards = async (): Promise<number> => {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		const ids = await client.query<{ id: string }>(
			`SELECT id FROM grafanadb.dashboard WHERE is_folder = false AND created_by = -1
			UNION SELECT dashboard_id FROM grafanadb.digital_twin WHERE dashboard_id IS NOT NULL`
		);
		const dashboardIds = ids.rows.map((row) => Number(row.id)).filter((id) => Number.isSafeInteger(id) && id > 0);
		if (dashboardIds.length === 0) {
			await client.query("COMMIT");
			return 0;
		}
		await client.query(`UPDATE grafanadb.digital_twin SET dashboard_id = NULL WHERE dashboard_id = ANY($1::bigint[])`, [dashboardIds]);
		const tables = await client.query<{ table: string }>(
			`SELECT table_name AS table FROM information_schema.columns
			WHERE table_schema = 'grafanadb' AND column_name = 'dashboard_id' AND table_name = ANY($1::text[])`,
			[DASHBOARD_TABLES]
		);
		for (const { table } of tables.rows) {
			await client.query(`DELETE FROM grafanadb."${table}" WHERE dashboard_id = ANY($1::bigint[])`, [dashboardIds]);
		}
		// the home of the organizations: Grafana's own again
		await client.query(
			`UPDATE grafanadb.preferences SET home_dashboard_id = 0, home_dashboard_uid = NULL WHERE home_dashboard_id = ANY($1::bigint[])`,
			[dashboardIds]
		);
		const deleted = await client.query(`DELETE FROM grafanadb.dashboard WHERE id = ANY($1::bigint[]) AND is_folder = false`, [
			dashboardIds,
		]);
		await client.query("COMMIT");
		return deleted.rowCount ?? 0;
	} catch (error) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw error;
	} finally {
		client.release();
	}
};
