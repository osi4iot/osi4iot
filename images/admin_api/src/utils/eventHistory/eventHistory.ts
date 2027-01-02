// The history of the alarms and approvals in the IoT database (patroni_metrics, iot_data_db): the hypertables
// iot_data.alarm and iot_data.approval, one row per event, written by pipelines (iotdb/history.go) and kept
// HISTORY_RETENTION_DAYS. Their tables are made with the cluster, by patroni_metrics/templates/init_metrics.sql.template.
import { type Id, isId } from "../../types/id";
import timescaledb_pool from "../../config/timescaledb_config";
import { logger } from "../../config/winston";
import { FEM_RUNNER_USAGE_RETENTION_DAYS } from "../../components/femJob/femJobDAL";
import { ACTION_RETENTION_DAYS } from "../../components/pipelineAction/pipelineActionDAL";
import { LLM_USAGE_RETENTION_DAYS } from "../../components/llmUsage/llmUsageDAL";

export const HISTORY_RETENTION_DAYS = 730;

// The rows shown in the table at most (newest first) and exported at most (oldest first)
export const HISTORY_LIST_MAX_ROWS = 10000;
export const HISTORY_EXPORT_MAX_ROWS = 200000;

export interface IHistoryFilter {
	groupId: Id;
	from: Date;
	to: Date;
	digitalTwinId?: Id;
	digitalTwinIds?: Id[] | null; // only of these: what a role by folders sees (null: the whole group)
}

// The WHERE of a filter, with its parameters
export const historyWhere = (f: IHistoryFilter): { sql: string; params: unknown[] } => {
	const params: unknown[] = [f.groupId, f.from, f.to];
	let sql = "group_id = $1 AND time >= $2 AND time < $3";
	if (f.digitalTwinId) {
		params.push(f.digitalTwinId);
		sql += ` AND digital_twin_id = $${params.length}`;
	}
	if (f.digitalTwinIds) {
		params.push(f.digitalTwinIds);
		sql += ` AND digital_twin_id::text = ANY($${params.length}::text[])`;
	}
	return { sql, params };
};

// The retention policy of a hypertable, set to the interval if it has another one (add_retention_policy with
// if_not_exists does not change an existing policy). Answers whether it changed it.
export const ensureRetentionPolicy = async (table: string, days: number): Promise<boolean> => {
	const [schema, name] = table.split(".");
	const result = await timescaledb_pool.query(
		`SELECT config->>'drop_after' AS "dropAfter" FROM timescaledb_information.jobs
		WHERE proc_name = 'policy_retention' AND hypertable_schema = $1 AND hypertable_name = $2`,
		[schema, name]
	);
	const current = result.rows[0]?.dropAfter as string | undefined;
	if (current === `${days} days`) return false;
	await timescaledb_pool.query("SELECT remove_retention_policy($1::regclass, if_exists => TRUE)", [table]);
	await timescaledb_pool.query("SELECT add_retention_policy($1::regclass, drop_after => make_interval(days => $2))", [
		table,
		days,
	]);
	logger.log("info", `Retention of ${table}: ${current ?? "none"} -> ${days} days`);
	return true;
};

// How long the histories are kept, when these constants change
export const ensureHistoryRetention = async (): Promise<void> => {
	await ensureRetentionPolicy("iot_data.asset_state_history", HISTORY_RETENTION_DAYS);
	await ensureRetentionPolicy("iot_data.alarm", HISTORY_RETENTION_DAYS);
	await ensureRetentionPolicy("iot_data.approval", HISTORY_RETENTION_DAYS);
	await ensureRetentionPolicy("iot_data.action_run", ACTION_RETENTION_DAYS);
	await ensureRetentionPolicy("iot_data.llm_usage", LLM_USAGE_RETENTION_DAYS);
	await ensureRetentionPolicy("iot_data.fem_runner_usage", FEM_RUNNER_USAGE_RETENTION_DAYS);
};

// [from, to) in UTC from two days (YYYY-MM-DD), both included; by default the last 30 days. Null when they
// are not days, from is after to, or they are more than the retention apart.
export const historyRange = (fromDay: unknown, toDay: unknown, now = new Date()): { from: Date; to: Date } | null => {
	const day = (value: unknown): Date | null => {
		if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
		const date = new Date(`${value}T00:00:00Z`);
		return Number.isNaN(date.getTime()) ? null : date;
	};
	const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
	const dayMs = 24 * 3600 * 1000;
	const toIncluded = toDay === undefined || toDay === "" ? today : day(toDay);
	const from = fromDay === undefined || fromDay === "" ? new Date(today.getTime() - 29 * dayMs) : day(fromDay);
	if (!from || !toIncluded) return null;
	const to = new Date(toIncluded.getTime() + dayMs);
	if (to <= from || to.getTime() - from.getTime() > (HISTORY_RETENTION_DAYS + 1) * dayMs) return null;
	return { from, to };
};

// A CSV cell: objects as JSON, dates as ISO, quoted when needed (RFC 4180)
const csvCell = (value: unknown): string => {
	if (value === null || value === undefined) return "";
	let text: string;
	if (value instanceof Date) text = value.toISOString();
	else if (typeof value === "object") text = JSON.stringify(value);
	else text = String(value);
	return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const toCsv = (rows: Record<string, unknown>[], columns: string[]): string =>
	[columns.join(","), ...rows.map((row) => columns.map((c) => csvCell(row[c])).join(","))].join("\r\n") + "\r\n";

// The filter of a request: ?from=YYYY-MM-DD&to=YYYY-MM-DD&digitalTwinId=n (a text with what is wrong otherwise)
export const historyFilterOf = (groupId: Id, query: Record<string, unknown>, digitalTwinIds: Id[] | null = null): IHistoryFilter | string => {
	const range = historyRange(query.from, query.to);
	if (!range) {
		return `from and to must be days (YYYY-MM-DD), from not after to, at most ${HISTORY_RETENTION_DAYS} days apart`;
	}
	const filter: IHistoryFilter = { groupId, ...range, digitalTwinIds };
	if (query.digitalTwinId !== undefined && query.digitalTwinId !== "") {
		const id = query.digitalTwinId;
		if (!isId(id)) return "digitalTwinId must be a digital twin id";
		filter.digitalTwinId = id;
	}
	return filter;
};

// The rows of a list request (?limit=n): by default and at most HISTORY_LIST_MAX_ROWS
export const historyLimitOf = (value: unknown): number => {
	const n = Number(value);
	return Number.isInteger(n) && n > 0 ? Math.min(n, HISTORY_LIST_MAX_ROWS) : HISTORY_LIST_MAX_ROWS;
};

// The panels of the Viewer page (active alarms, pending approvals): the latest event of each alarm or request
// of the last `days` days (by default PANEL_DAYS), of a digital twin or of the whole group
export const PANEL_DAYS = 30;
export const PANEL_MAX_ROWS = 200;

export interface IPanelFilter {
	groupId: Id;
	days: number;
	digitalTwinId?: Id;
	digitalTwinIds?: Id[] | null; // only of these: what a role by folders sees (null: the whole group)
}

export const panelFilterOf = (groupId: Id, query: Record<string, unknown>, digitalTwinIds: Id[] | null = null): IPanelFilter | string => {
	const filter: IPanelFilter = { groupId, days: PANEL_DAYS, digitalTwinIds };
	if (query.days !== undefined && query.days !== "") {
		const days = Number(query.days);
		if (!Number.isInteger(days) || days < 1 || days > HISTORY_RETENTION_DAYS) {
			return `days must be a whole number from 1 to ${HISTORY_RETENTION_DAYS}`;
		}
		filter.days = days;
	}
	if (query.digitalTwinId !== undefined && query.digitalTwinId !== "") {
		const id = query.digitalTwinId;
		if (!isId(id)) return "digitalTwinId must be a digital twin id";
		filter.digitalTwinId = id;
	}
	return filter;
};

// The WHERE of a panel filter, with its parameters
export const panelWhere = (f: IPanelFilter): { sql: string; params: unknown[] } => {
	const params: unknown[] = [f.groupId, f.days];
	let sql = "group_id = $1 AND time >= NOW() - make_interval(days => $2)";
	if (f.digitalTwinId) {
		params.push(f.digitalTwinId);
		sql += ` AND digital_twin_id = $${params.length}`;
	}
	if (f.digitalTwinIds) {
		params.push(f.digitalTwinIds);
		sql += ` AND digital_twin_id::text = ANY($${params.length}::text[])`;
	}
	return { sql, params };
};

export const EVENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The history of a group goes with it (deleted group), and that of all the groups of a deleted organization.
// A failure is logged and does not stop the deletion (the rows would go anyway with the retention).
const deleteHistoryWhere = async (column: "group_id" | "org_id", id: Id, what: string): Promise<void> => {
	for (const table of ["iot_data.alarm", "iot_data.approval", "iot_data.action_run"]) {
		try {
			await timescaledb_pool.query(`DELETE FROM ${table} WHERE ${column} = $1`, [id]);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			logger.log("error", `The history of ${what} could not be deleted from ${table}: ${message}`);
		}
	}
};

export const deleteHistoryOfGroup = (groupId: Id): Promise<void> => deleteHistoryWhere("group_id", groupId, `group ${groupId}`);

export const deleteHistoryOfOrg = (orgId: Id): Promise<void> => deleteHistoryWhere("org_id", orgId, `organization ${orgId}`);
