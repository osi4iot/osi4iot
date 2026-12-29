import { newUid } from "../../utils/uid";
import type { Id } from "../../types/id";
import pool from "../../config/dbconfig";
import natsClient from "../../config/natsConfig";
import IGroup from "../group/interfaces/Group.interface";
import IAsset from "../asset/asset.interface";
import IDigitalTwin from "../digitalTwin/digitalTwin.interface";
import { createDigitalTwin } from "../digitalTwin/digitalTwinDAL";
import { missingSensorsRef } from "../digitalTwin/digitalTwinParts";
import { updateDigitalTwinPipeline } from "../digitalTwin/pipeline";
import PipelineDto from "../digitalTwin/pipeline.dto";
import { listObjects, modelFileOfKey, refreshTwinFromModels, setSlideModelRow, twinKeyBase } from "../digitalTwin/slideModels";
import { saveViewerLayout } from "../viewerLayout/viewerLayoutDAL";
import { IViewerLayout } from "../viewerLayout/viewerLayoutValidation";

// The digital twin of the file of an asset (assetFile.ts): its viewer configuration (layout and settings), the 3D
// models of its slides, the simulator format, the pipeline and the settings of its form, which are in the database; and
// its files, in the folder of the twin in the bucket. Not the data stored in S3 by its pipeline, nor its knowledge
// documents, nor the Telegram chat of its assistant, nor the ML models of the group its pipeline may use.

// the folders of a twin's S3 folder that go in the file
export const TWIN_FILE_FOLDERS = ["slides", "viewerImages"];

export interface IAssetTwin {
	description: string;
	type: string;
	maxNumResFemFiles: number;
	pipelineRequiresGpu: boolean;
	chatAssistantEnabled: boolean;
	chatAssistantLanguage: string;
	chatAssistantSecondLanguage: string;
	chatAssistantVoiceLanguage: string;
	chatMobileVoiceEnabled: boolean;
	viewerSettings: unknown;
	simulationFormat: unknown;
	simulationFormatFileName: string;
	simulationFormatLastModifDate: string;
	pipelineFileName: string;
	pipelineFileLastModifDate: string;
	pipelineFileData: string;
	layout: unknown;
	slideModels: { slideId: string; fileName: string; sensorsRef: string[] }[];
}

// The digital twin of an asset (its first one: a root asset has one), or null
export const twinOfAsset = async (assetId: Id): Promise<IDigitalTwin | null> => {
	const result = await pool.query<IDigitalTwin>(
		`SELECT dt.id, g.org_id AS "orgId", dt.group_id AS "groupId", dt.asset_id AS "assetId",
			dt.digital_twin_uid AS "digitalTwinUid", dt.description
		FROM platform.digital_twin dt JOIN platform.group g ON g.id = dt.group_id
		WHERE dt.asset_id = $1 ORDER BY dt.id LIMIT 1`,
		[assetId]
	);
	return result.rows[0] ?? null;
};

// what the database keeps of a twin
export const readTwin = async (twinId: Id): Promise<IAssetTwin> => {
	const row = await pool.query<Omit<IAssetTwin, "layout" | "slideModels">>(
		`SELECT description, type, max_num_resfem_files AS "maxNumResFemFiles",
			pipeline_requires_gpu AS "pipelineRequiresGpu",
			chat_assistant_enabled AS "chatAssistantEnabled", chat_assistant_language AS "chatAssistantLanguage",
			chat_assistant_second_language AS "chatAssistantSecondLanguage",
			chat_assistant_voice_language AS "chatAssistantVoiceLanguage",
			chat_mobile_voice_enabled AS "chatMobileVoiceEnabled", viewer_settings AS "viewerSettings",
			digital_twin_simulation_format AS "simulationFormat",
			digital_twin_simulation_format_file_name AS "simulationFormatFileName",
			digital_twin_simulation_format_last_modif_date AS "simulationFormatLastModifDate",
			pipeline_file_name AS "pipelineFileName", pipeline_file_last_modif_date AS "pipelineFileLastModifDate",
			pipeline_file_data AS "pipelineFileData"
		FROM platform.digital_twin WHERE id = $1`,
		[twinId]
	);
	const layout = await pool.query<{ layout: unknown }>(`SELECT layout FROM platform.viewer_layout WHERE digital_twin_id = $1`, [twinId]);
	const slides = await pool.query<{ slideId: string; fileName: string; sensorsRef: string[] }>(
		`SELECT slide_id AS "slideId", file_name AS "fileName", sensors_ref AS "sensorsRef"
		FROM platform.digital_twin_slide_model WHERE digital_twin_id = $1 ORDER BY slide_id`,
		[twinId]
	);
	return { ...row.rows[0], layout: layout.rows[0]?.layout ?? null, slideModels: slides.rows };
};

// The FEM results of a twin's files (paths in its folder) that are in JSON and not in Parquet: { scope, fem } of each
export const femResultsToConvert = (paths: string[]): { scope: string; fem: string }[] => {
	const json = new Map<string, { scope: string; fem: string }>();
	const parquet = new Set<string>();
	for (const path of paths) {
		if (!path.startsWith("slides/")) continue;
		// (femResParquet keeps each set in a folder of its own: the folder is found among the parts)
		const parts = path.slice("slides/".length).split("/");
		const at = parts.findIndex((p) => p === "femResJson" || p === "femResParquet");
		if (at < 1) continue;
		const found = modelFileOfKey([...parts.slice(0, at), "femResJson", "x"].join("/"));
		if (!found) continue;
		const id = `${found.scope}|${found.fem}`;
		if (parts[at] === "femResJson") json.set(id, { scope: found.scope, fem: found.fem });
		else parquet.add(id);
	}
	return [...json.entries()].filter(([id]) => !parquet.has(id)).map(([, r]) => r);
};

// A set of FEM results (femResParquet) or of a map (geo/<name>) has its manifest.json, which names its folder; the set
// it replaced stays beside it until the next one, for who was reading it
const SET_FILE = /^(slides\/.+\/(?:femResParquet|geo\/[^/]+))\/(set_[^/]+)\//;

// The files of a twin without the sets already replaced. A folder whose manifest cannot be read, or names a set that is
// not among the files (another came meanwhile), keeps all of its own
export const withoutReplacedSets = async <T extends { path: string }>(files: T[], readManifest: (path: string) => Promise<string>): Promise<T[]> => {
	const sets = new Map<string, Set<string>>();
	for (const f of files) {
		const found = SET_FILE.exec(f.path);
		if (found) sets.set(found[1], (sets.get(found[1]) ?? new Set<string>()).add(found[2]));
	}
	const current = new Map<string, string>();
	for (const [folder, names] of sets) {
		if (names.size < 2) continue;
		try {
			const manifest = JSON.parse(await readManifest(`${folder}/manifest.json`)) as { path?: unknown } | null;
			if (typeof manifest?.path === "string" && names.has(manifest.path)) current.set(folder, manifest.path);
		} catch {
			// kept whole
		}
	}
	return files.filter((f) => {
		const found = SET_FILE.exec(f.path);
		return !found || (current.get(found[1]) ?? found[2]) === found[2];
	});
};

// the nodes of a pipeline as it is stored (a JSON list), or null when there are none
export const pipelineNodesOf = (data: string | null | undefined): PipelineDto["nodes"] | null => {
	if (!data) return null;
	try {
		const nodes: unknown = JSON.parse(data);
		return Array.isArray(nodes) && nodes.length > 0 ? (nodes as PipelineDto["nodes"]) : null;
	} catch {
		return null;
	}
};

// The twin of a new asset made with a file, without its files, which come after; until then it has the default pipeline.
// missing: the sensors its 3D models point at that the asset does not have
export const twinFromFile = async (
	group: IGroup,
	asset: IAsset,
	twinData: IAssetTwin
): Promise<{ twin: IDigitalTwin; missing: string[] }> => {
	const sensorsRef = [...new Set(twinData.slideModels.flatMap((s) => s.sensorsRef ?? []))];
	// the sensors its models point at that the new asset does not have (its asset.json was changed)
	const missing = await missingSensorsRef(asset.id, sensorsRef);
	const created = await createDigitalTwin(group, asset, {
		description: `${asset.description || twinData.description}`.slice(0, 190),
		type: twinData.type || "No 3D model",
		digitalTwinUid: newUid(),
		topicSensorTypes: [],
		maxNumResFemFiles: Number(twinData.maxNumResFemFiles) || 1,
		chatAssistantEnabled: !!twinData.chatAssistantEnabled,
		chatAssistantLanguage: twinData.chatAssistantLanguage || "none",
		chatAssistantSecondLanguage: twinData.chatAssistantSecondLanguage,
		chatAssistantVoiceLanguage: twinData.chatAssistantVoiceLanguage,
		chatMobileVoiceEnabled: !!twinData.chatMobileVoiceEnabled,
		digitalTwinSimulationFormat:
			typeof twinData.simulationFormat === "string" ? twinData.simulationFormat : JSON.stringify(twinData.simulationFormat ?? {}),
		digitalTwinSimulationFormatFileName: twinData.simulationFormatFileName,
		digitalTwinSimulationFormatLastModifDate: twinData.simulationFormatLastModifDate,
		pipelineRequiresGpu: !!twinData.pipelineRequiresGpu,
		sensorsRef: sensorsRef.filter((ref) => !missing.includes(ref)),
		pipelineFileName: "-",
		pipelineFileLastModifDate: "-",
		pipelineFileData: "",
	} as never);
	if (!created) throw new Error("The digital twin could not be made");
	const twin: IDigitalTwin = { ...created, orgId: group.orgId, groupId: group.id, assetId: asset.id };
	await pool.query(`UPDATE platform.digital_twin SET viewer_settings = $1::jsonb, updated = NOW() WHERE id = $2`, [
		JSON.stringify(twinData.viewerSettings ?? {}),
		twin.id,
	]);
	if (twinData.layout) await saveViewerLayout(group.id, twin.id, twinData.layout as IViewerLayout, "asset file");
	for (const s of twinData.slideModels) await setSlideModelRow(twin.id, s.slideId, s.fileName, s.sensorsRef ?? []);
	return { twin, missing };
};

// The files of a twin are in their place: the FEM results in JSON without their Parquet (those of the examples, made with a
// viewer_data.zip) are converted by the pipelines, as when they are uploaded, and its own pipeline starts. Returns how
// many files it has, and why its pipeline cannot be here, if so (AI agents without LLM in the organization): the twin then
// keeps the default one
export const finishTwin = async (twin: IDigitalTwin, twinData: IAssetTwin): Promise<{ files: number; pipelineProblem: string }> => {
	const base = twinKeyBase(twin);
	const paths: string[] = [];
	for (const folder of TWIN_FILE_FOLDERS) paths.push(...(await listObjects(`${base}/${folder}`)).map((o) => o.key.slice(base.length + 1)));
	for (const r of femResultsToConvert(paths)) {
		await natsClient.jsPublish("femResults", "create", twin.id, {
			groupId: twin.groupId,
			digitalTwinId: twin.id,
			slideId: r.scope,
			femModel: r.fem,
		});
	}
	// (the checks of a pipeline saved in the Viewer: no cycles, LLM enabled in the group for AI agents)
	const nodes = pipelineNodesOf(twinData.pipelineFileData);
	let pipelineProblem = "";
	if (nodes) {
		try {
			await updateDigitalTwinPipeline(
				twin.id,
				{
					pipelineFileName: twinData.pipelineFileName || "-",
					pipelineFileLastModifDate: twinData.pipelineFileLastModifDate || "-",
					nodes,
					reinitialize: true,
				} as PipelineDto,
				twin.groupId
			);
		} catch (error) {
			pipelineProblem = error instanceof Error ? error.message : String(error);
		}
	}
	await refreshTwinFromModels(twin);
	return { files: paths.length, pipelineProblem };
};
