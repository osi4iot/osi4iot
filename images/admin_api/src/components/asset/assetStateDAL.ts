// The row of each asset in the IoT DB's iot_data.assetState (patroni_metrics): created with the asset, with the
// default state, and removed with it. The nodes of pipelines (Alarm, Machine state, Asset state) and the AI
// agents read and update it; Grafana and SQL queries can rely on every asset having its row.
import timescaledb_pool from "../../config/timescaledb_config";
import pool from "../../config/dbconfig";
import { logger } from "../../config/winston";

export const DEFAULT_ASSET_STATE = {
	alarms: {},
	status: "OK",
	state_description: "No active alarms",
};

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// The row of an asset with the default state; an existing row is kept
export const createAssetStateRow = async (groupUid: string, assetUid: string): Promise<void> => {
	await timescaledb_pool.query(
		`INSERT INTO iot_data.assetState (group_uid, asset_uid, state, last_updated)
		 VALUES ($1, $2, $3::jsonb, NOW())
		 ON CONFLICT (group_uid, asset_uid) DO NOTHING`,
		[groupUid, assetUid, JSON.stringify(DEFAULT_ASSET_STATE)]
	);
};

interface GroupUidRow {
	groupUid: string;
}

interface AssetOfGroupRow {
	groupUid: string;
	assetUid: string;
}

const groupUidOf = async (groupId: number): Promise<string | null> => {
	const result = await pool.query<GroupUidRow>(`SELECT group_uid AS "groupUid" FROM grafanadb.group WHERE id = $1`, [
		groupId,
	]);
	return result.rows[0]?.groupUid ?? null;
};

// For a new asset: a failure is logged and does not undo the asset (pipelines also creates the row the first
// time it writes it, and admin_api creates the missing rows when it starts)
export const createAssetStateRowOfAsset = async (groupId: number, assetUid: string): Promise<void> => {
	try {
		const groupUid = await groupUidOf(groupId);
		if (!groupUid) throw new Error(`group ${groupId} not found`);
		await createAssetStateRow(groupUid, assetUid);
	} catch (error) {
		logger.log("error", `The asset state of asset ${assetUid} could not be created: ${describe(error)}`);
	}
};

export const deleteAssetStateRowOfAsset = async (groupId: number, assetUid: string): Promise<void> => {
	try {
		const groupUid = await groupUidOf(groupId);
		if (!groupUid) return;
		await timescaledb_pool.query("DELETE FROM iot_data.assetState WHERE group_uid = $1 AND asset_uid = $2", [
			groupUid,
			assetUid,
		]);
		// and the history of its states (an older cluster may not have it yet)
		await timescaledb_pool
			.query("DELETE FROM iot_data.asset_state_history WHERE group_uid = $1 AND asset_uid = $2", [groupUid, assetUid])
			.catch((error) => logger.log("warn", `The state history of asset ${assetUid}: ${describe(error)}`));
	} catch (error) {
		logger.log("error", `The asset state of asset ${assetUid} could not be deleted: ${describe(error)}`);
	}
};

export const deleteAssetStatesOfGroup = async (groupUid: string): Promise<void> => {
	try {
		await timescaledb_pool.query("DELETE FROM iot_data.assetState WHERE group_uid = $1", [groupUid]);
		await timescaledb_pool
			.query("DELETE FROM iot_data.asset_state_history WHERE group_uid = $1", [groupUid])
			.catch((error) => logger.log("warn", `The state history of group ${groupUid}: ${describe(error)}`));
	} catch (error) {
		logger.log("error", `The asset states of group ${groupUid} could not be deleted: ${describe(error)}`);
	}
};

// When a group gets a new uid, its assets' rows follow it
export const moveAssetStatesOfGroup = async (oldGroupUid: string, newGroupUid: string): Promise<void> => {
	try {
		await timescaledb_pool.query("UPDATE iot_data.assetState SET group_uid = $2 WHERE group_uid = $1", [
			oldGroupUid,
			newGroupUid,
		]);
		await timescaledb_pool
			.query("UPDATE iot_data.asset_state_history SET group_uid = $2 WHERE group_uid = $1", [oldGroupUid, newGroupUid])
			.catch((error) => logger.log("warn", `The state history of group ${oldGroupUid}: ${describe(error)}`));
	} catch (error) {
		logger.log("error", `The asset states of group ${oldGroupUid} could not be moved: ${describe(error)}`);
	}
};

// At start: the row of every asset that has none (assets created before this version, or whose row failed)
export const createMissingAssetStateRows = async (): Promise<number> => {
	const assets = await pool.query<AssetOfGroupRow>(
		`SELECT grafanadb.group.group_uid AS "groupUid", grafanadb.asset.asset_uid AS "assetUid"
	 FROM grafanadb.asset INNER JOIN grafanadb.group ON grafanadb.asset.group_id = grafanadb.group.id`
	);
	if (assets.rows.length === 0) return 0;
	const result = await timescaledb_pool.query(
		`INSERT INTO iot_data.assetState (group_uid, asset_uid, state, last_updated)
		 SELECT g, a, $3::jsonb, NOW() FROM unnest($1::text[], $2::text[]) AS t(g, a)
		 ON CONFLICT (group_uid, asset_uid) DO NOTHING`,
		[assets.rows.map((r) => r.groupUid), assets.rows.map((r) => r.assetUid), JSON.stringify(DEFAULT_ASSET_STATE)]
	);
	return result.rowCount ?? 0;
};

// The state of an asset as the Viewer's "Asset state" panel shows it: the stored state (status, state_description,
// the alarms and machines that nodes project into it and any field a pipeline sets) and when it was last written.
// Without a row (the asset is new and pipelines has not written it yet): the default state, never written.
export interface IAssetStateView {
	assetUid: string;
	description: string;
	state: Record<string, unknown>;
	lastUpdated: string | null;
}

interface AssetStateRow {
	state: Record<string, unknown> | null;
	lastUpdated: Date | string | null;
}

export const getAssetStateView = async (
	groupUid: string,
	assetUid: string,
	description: string
): Promise<IAssetStateView> => {
	const result = await timescaledb_pool.query<AssetStateRow>(
		`SELECT state, last_updated AS "lastUpdated" FROM iot_data.assetState WHERE group_uid = $1 AND asset_uid = $2`,
		[groupUid, assetUid]
	);
	const row = result.rows[0];
	const state = row?.state && typeof row.state === "object" && !Array.isArray(row.state) ? row.state : { ...DEFAULT_ASSET_STATE };
	const when = row?.lastUpdated ?? null;
	return {
		assetUid,
		description,
		state,
		lastUpdated: when === null ? null : new Date(when).toISOString(),
	};
};

// What is kept of an asset's states (iot_data.asset_state_history, written by pipelines): a row at every change of
// its status, and a copy of the whole state at most every snapshotMinutes (0 none). Both off by default (an asset
// of a digital twin used for teaching keeps nothing). Editors and administrators of the group set them.
export const ASSET_STATE_SNAPSHOT_MAX_MINUTES = 1440;

export interface IAssetStateHistorySettings {
	statusChanges: boolean;
	snapshotMinutes: number;
	// the route of the asset and of its subassets (a row at each position kept; set on a root asset for its whole
	// fleet: docs/grafo_assets.md, 10)
	geolocation: boolean;
	// what is kept now: rows and the newest one
	rows: number;
	lastRecorded: string | null;
}

interface HistorySettingsRow {
	statusChanges: boolean;
	snapshotMinutes: number;
	geolocation: boolean;
}

interface HistoryCountRow {
	rows: string;
	lastRecorded: Date | null;
}

export const getAssetStateHistorySettings = async (
	groupUid: string,
	assetUid: string
): Promise<IAssetStateHistorySettings> => {
	const settings = await timescaledb_pool.query<HistorySettingsRow>(
		`SELECT history_status_changes AS "statusChanges", history_snapshot_minutes AS "snapshotMinutes",
		        history_geolocation AS "geolocation"
		 FROM iot_data.assetState WHERE group_uid = $1 AND asset_uid = $2`,
		[groupUid, assetUid]
	);
	const kept = await timescaledb_pool.query<HistoryCountRow>(
		`SELECT count(*) AS rows, max(time) AS "lastRecorded"
		 FROM iot_data.asset_state_history WHERE group_uid = $1 AND asset_uid = $2`,
		[groupUid, assetUid]
	);
	const row = settings.rows[0];
	const last = kept.rows[0]?.lastRecorded ?? null;
	return {
		statusChanges: !!row?.statusChanges,
		snapshotMinutes: Number(row?.snapshotMinutes ?? 0),
		geolocation: !!row?.geolocation,
		rows: Number(kept.rows[0]?.rows ?? 0),
		lastRecorded: last ? new Date(last).toISOString() : null,
	};
};

// The row is created with the default state when it is missing; a new interval of copies starts now
export const setAssetStateHistorySettings = async (
	groupUid: string,
	assetUid: string,
	statusChanges: boolean,
	snapshotMinutes: number,
	geolocation?: boolean
): Promise<void> => {
	await timescaledb_pool.query(
		`INSERT INTO iot_data.assetState AS a (group_uid, asset_uid, state, last_updated,
		     history_status_changes, history_snapshot_minutes, history_last_snapshot)
		 VALUES ($1, $2, $3::jsonb, NOW(), $4, $5, NULL)
		 ON CONFLICT (group_uid, asset_uid) DO UPDATE SET
		     history_status_changes   = EXCLUDED.history_status_changes,
		     history_snapshot_minutes = EXCLUDED.history_snapshot_minutes,
		     history_last_snapshot    = CASE WHEN a.history_snapshot_minutes = EXCLUDED.history_snapshot_minutes
		                                     THEN a.history_last_snapshot ELSE NULL END`,
		[groupUid, assetUid, JSON.stringify(DEFAULT_ASSET_STATE), statusChanges, snapshotMinutes]
	);
	if (geolocation !== undefined) {
		await timescaledb_pool.query(
			`UPDATE iot_data.assetState SET history_geolocation = $3 WHERE group_uid = $1 AND asset_uid = $2`,
			[groupUid, assetUid, geolocation]
		);
	}
};
