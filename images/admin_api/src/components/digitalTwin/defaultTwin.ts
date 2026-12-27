// The digital twin of each root asset (docs/grafo_assets.md §22.3, stage G4b): made with the asset (its template's,
// or this one: the default pipeline, which stores the asset's measurements, and an empty viewer), removed with it,
// removed when the asset becomes a subasset (by itself when it was never touched, else after a confirmation) and made
// again when a subasset becomes a root asset. Assets of before G4b get theirs at start.
import pool from "../../config/dbconfig";
import IGroup from "../group/interfaces/Group.interface";
import { getGroupByProp } from "../group/groupDAL";
import { getAssetByPropName } from "../asset/assetDAL";
import IAsset from "../asset/asset.interface";
import IDigitalTwin from "./digitalTwin.interface";
import CreateDigitalTwinDto from "./digitalTwin.dto";
import {
	createDigitalTwin,
	deleteDigitalTwinById,
	generateDigitalTwinUid,
	getDigitalTwinByProp,
	removeFilesFromBucketFolder,
} from "./digitalTwinDAL";
import { cancelFemJobsOfDigitalTwin } from "../femJob/femJobEvents";
import { getBucketFolderInfoFileList } from "./digitalTwinDAL";
import { DEFAULT_PIPELINE_FILE_NAMES } from "./pipeline";

export const twinBucketFolder = (twin: Pick<IDigitalTwin, "orgId" | "groupId" | "id">): string =>
	`org_data/org_${twin.orgId}/group_${twin.groupId}/digitalTwin_${twin.id}`;

// The default digital twin of an asset: no 3D model (its type follows the model loaded later), no chat, the default
// pipeline, an empty viewer and no Grafana dashboard
export const createDefaultTwin = async (group: IGroup, asset: IAsset): Promise<IDigitalTwin | null> => {
	const data: CreateDigitalTwinDto = {
		digitalTwinUid: generateDigitalTwinUid(),
		description: (asset.description || "Digital twin").slice(0, 190),
		type: "Grafana dashboard",
		maxNumResFemFiles: 5,
		chatAssistantEnabled: false,
		chatAssistantLanguage: "none",
		digitalTwinSimulationFormat: "{}",
		sensorsRef: [],
		pipelineRequiresGpu: false,
	};
	return createDigitalTwin(group, asset, data, null, false, false);
};

// Whether a twin was never touched: the default pipeline, no viewer layout saved, no file in its folder
export const isUntouchedTwin = async (twin: IDigitalTwin): Promise<boolean> => {
	const row = await pool.query<{ pipelineFileName: string | null; layouts: string }>(
		`SELECT d.pipeline_file_name AS "pipelineFileName",
			(SELECT count(*) FROM grafanadb.viewer_layout l WHERE l.digital_twin_id = d.id) AS layouts
		FROM grafanadb.digital_twin d WHERE d.id = $1`,
		[twin.id]
	);
	const r = row.rows[0];
	if (!r) return true;
	if (Number(r.layouts) > 0) return false;
	if (r.pipelineFileName && !DEFAULT_PIPELINE_FILE_NAMES.includes(r.pipelineFileName)) return false;
	const files = await getBucketFolderInfoFileList(twinBucketFolder(twin)).catch((): unknown[] => [1]);
	return files.length === 0;
};

// Removes a twin with what it has: its calculations, topics, dashboard and files
export const removeTwin = async (twin: IDigitalTwin): Promise<void> => {
	await cancelFemJobsOfDigitalTwin(Number(twin.id));
	await deleteDigitalTwinById(twin);
	await removeFilesFromBucketFolder(twinBucketFolder(twin));
};

export const twinOfAssetId = async (assetId: number): Promise<IDigitalTwin | null> =>
	(await getDigitalTwinByProp("asset_id", assetId)) ?? null;

// The root assets without a digital twin (not the control rooms, which have theirs): of a group, or of all; with
// minutes, only the assets made before them (the twin of one just made may be on its way)
export const rootAssetsWithoutTwin = async (
	groupId: number | null = null,
	minutes = 0
): Promise<{ assetId: number; groupId: number }[]> => {
	const result = await pool.query<{ assetId: string; groupId: string }>(
		`SELECT a.id AS "assetId", a.group_id AS "groupId" FROM grafanadb.asset a
		JOIN grafanadb.asset_graph_node n ON n.asset_id = a.id
		WHERE ($1::bigint IS NULL OR a.group_id = $1)
		AND COALESCE(a.context, 'asset') = 'asset'
		AND ($2::int = 0 OR a.created IS NULL OR a.created < NOW() - make_interval(mins => $2::int))
		AND NOT EXISTS (SELECT 1 FROM grafanadb.digital_twin d WHERE d.asset_id = a.id)
		AND NOT EXISTS (
			WITH RECURSIVE up(id) AS (
				SELECT e.parent_id FROM grafanadb.asset_graph_edge e WHERE e.child_id = n.id AND e.relation = 'contains'
				UNION
				SELECT e.parent_id FROM grafanadb.asset_graph_edge e JOIN up ON e.child_id = up.id WHERE e.relation = 'contains'
			)
			SELECT 1 FROM up JOIN grafanadb.asset_graph_node p ON p.id = up.id WHERE p.kind = 'asset'
		)
		ORDER BY a.id`,
		[groupId, minutes]
	);
	return result.rows.map((r) => ({ assetId: Number(r.assetId), groupId: Number(r.groupId) }));
};

// The default twin of each root asset without one (at start, one replica: the assets of before G4b)
export const createMissingRootTwins = async (log: (message: string) => void, minutes = 0): Promise<number> => {
	let made = 0;
	for (const { assetId, groupId } of await rootAssetsWithoutTwin(null, minutes)) {
		try {
			const group = await getGroupByProp("id", groupId);
			const asset = await getAssetByPropName("id", assetId);
			if (!group || !asset) continue;
			if (await createDefaultTwin(group, asset)) made++;
		} catch (error) {
			log(`The asset ${assetId} got no digital twin: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return made;
};

const TWINS_CHECK_MINUTES = 5;
const NEW_ASSET_MINUTES = 10;

// A root asset always has a digital twin: one whose twin could not be made with it, or was deleted by the API, gets the
// default one in a few minutes (one replica)
export const scheduleRootTwinsCheck = (log: (level: "info" | "warn" | "error", message: string) => void): void => {
	let running = false;
	const check = async () => {
		if (running) return;
		running = true;
		try {
			const made = await createMissingRootTwins((message) => log("warn", message), NEW_ASSET_MINUTES);
			if (made > 0) log("info", `Default digital twins made for ${made} root assets`);
		} catch (error) {
			log("error", `The digital twins of the root assets could not be checked: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			running = false;
		}
	};
	setInterval(() => void check(), TWINS_CHECK_MINUTES * 60 * 1000).unref();
};
