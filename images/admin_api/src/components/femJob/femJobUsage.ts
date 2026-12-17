// What the FEM jobs of an organization consumed in a period (docs/fem_runner.md, 6.2): iot_data.fem_runner_usage, one
// row per job that ended, by day, group, asset, digital twin, user, kind and source. GET /fem_runner_usage/:orgId.
import { readQuery } from "../../config/dbconfig";
import { timescaledbReadQuery } from "../../config/timescaledb_config";

export interface IFemUsageTotals {
	jobs: number;
	done: number; // the others failed, were cancelled or took too long
	cpuSeconds: number;
	wallSeconds: number;
	peakMemoryMb: number; // the largest of a job
	resultBytes: number;
}

export interface IFemUsageSummary {
	from: string;
	to: string;
	totals: IFemUsageTotals;
	byGroup: (IFemUsageTotals & { groupId: number; groupName: string })[];
	byAsset: (IFemUsageTotals & { assetId: number; assetName: string; groupName: string })[];
	byDigitalTwin: (IFemUsageTotals & { digitalTwinId: number; digitalTwinName: string; groupName: string })[];
	byUser: (IFemUsageTotals & { userName: string })[];
	byKind: (IFemUsageTotals & { kind: string })[];
	bySource: (IFemUsageTotals & { source: string })[];
	byPool: (IFemUsageTotals & { pool: string })[];
	daily: (IFemUsageTotals & { day: string })[];
}

const TOTALS_SQL = `COUNT(*) AS jobs, COUNT(*) FILTER (WHERE status = 'done') AS done,
	COALESCE(SUM(cpu_seconds), 0) AS cpu_seconds, COALESCE(SUM(wall_seconds), 0) AS wall_seconds,
	COALESCE(MAX(peak_memory_mb), 0) AS peak_memory_mb, COALESCE(SUM(result_bytes), 0) AS result_bytes`;

export const femTotalsOf = (row: Record<string, unknown>): IFemUsageTotals => ({
	jobs: Number(row.jobs ?? 0),
	done: Number(row.done ?? 0),
	cpuSeconds: Number(row.cpu_seconds ?? 0),
	wallSeconds: Number(row.wall_seconds ?? 0),
	peakMemoryMb: Number(row.peak_memory_mb ?? 0),
	resultBytes: Number(row.result_bytes ?? 0),
});

const namesOf = async (sql: string, ids: number[]): Promise<Map<number, string>> => {
	if (ids.length === 0) return new Map();
	const result = await readQuery(sql, [ids]);
	return new Map(result.rows.map((row) => [Number(row.id), String(row.name ?? "")]));
};

export const getFemUsageSummary = async (orgId: number, from: Date, to: Date): Promise<IFemUsageSummary> => {
	const where = "org_id = $1 AND time >= $2 AND time < $3";
	const params = [orgId, from.toISOString(), to.toISOString()];
	const by = (columns: string, extra = "", limit = "") =>
		timescaledbReadQuery(
			`SELECT ${columns}, ${TOTALS_SQL} FROM iot_data.fem_runner_usage WHERE ${where} ${extra}
			 GROUP BY ${columns.split(",")[0]} ORDER BY SUM(cpu_seconds) DESC ${limit};`,
			params
		);
	const [totals, byGroup, byAsset, byDigitalTwin, byUser, byKind, bySource, byPool, daily] = await Promise.all([
		timescaledbReadQuery(`SELECT ${TOTALS_SQL} FROM iot_data.fem_runner_usage WHERE ${where};`, params),
		by("group_id"),
		by("asset_id, MAX(group_id) AS group_id", "AND asset_id IS NOT NULL", "LIMIT 100"),
		by("digital_twin_id, MAX(group_id) AS group_id", "AND digital_twin_id IS NOT NULL", "LIMIT 100"),
		by("user_name", "AND user_name <> ''", "LIMIT 100"),
		by("kind"),
		by("source"),
		by("pool"),
		timescaledbReadQuery(
			`SELECT to_char(date_trunc('day', time AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, ${TOTALS_SQL}
			 FROM iot_data.fem_runner_usage WHERE ${where} GROUP BY 1 ORDER BY 1;`,
			params
		),
	]);
	// the names are in the admin database (they may have changed or been deleted since: then the id is shown)
	const groupIds = Array.from(
		new Set(
			[...byGroup.rows, ...byAsset.rows, ...byDigitalTwin.rows]
				.map((row) => Number(row.group_id))
				.filter((n) => n > 0)
		)
	);
	const [groupName, assetName, dtName] = await Promise.all([
		namesOf("SELECT id, name FROM grafanadb.group WHERE id = ANY($1::bigint[]);", groupIds),
		namesOf(
			"SELECT id, description AS name FROM grafanadb.asset WHERE id = ANY($1::bigint[]);",
			byAsset.rows.map((row) => Number(row.asset_id))
		),
		namesOf(
			"SELECT id, description AS name FROM grafanadb.digital_twin WHERE id = ANY($1::bigint[]);",
			byDigitalTwin.rows.map((row) => Number(row.digital_twin_id))
		),
	]);
	return {
		from: from.toISOString(),
		to: to.toISOString(),
		totals: femTotalsOf(totals.rows[0] ?? {}),
		byGroup: byGroup.rows.map((row) => ({
			...femTotalsOf(row),
			groupId: Number(row.group_id),
			groupName: groupName.get(Number(row.group_id)) ?? "",
		})),
		byAsset: byAsset.rows.map((row) => ({
			...femTotalsOf(row),
			assetId: Number(row.asset_id),
			assetName: assetName.get(Number(row.asset_id)) ?? "",
			groupName: groupName.get(Number(row.group_id)) ?? "",
		})),
		byDigitalTwin: byDigitalTwin.rows.map((row) => ({
			...femTotalsOf(row),
			digitalTwinId: Number(row.digital_twin_id),
			digitalTwinName: dtName.get(Number(row.digital_twin_id)) ?? "",
			groupName: groupName.get(Number(row.group_id)) ?? "",
		})),
		byUser: byUser.rows.map((row) => ({ ...femTotalsOf(row), userName: String(row.user_name ?? "") })),
		byKind: byKind.rows.map((row) => ({ ...femTotalsOf(row), kind: String(row.kind ?? "") })),
		bySource: bySource.rows.map((row) => ({ ...femTotalsOf(row), source: String(row.source ?? "") })),
		byPool: byPool.rows.map((row) => ({ ...femTotalsOf(row), pool: String(row.pool ?? "") })),
		daily: daily.rows.map((row) => ({ ...femTotalsOf(row), day: String(row.day ?? "") })),
	};
};
