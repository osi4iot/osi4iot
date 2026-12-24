import { nanoid } from "nanoid";
import pool from "../../config/dbconfig";
import { logger } from "../../config/winston";
import natsClient from "../../config/natsConfig";
import IGroup from "../group/interfaces/Group.interface";
import IAsset from "../asset/asset.interface";
import IDigitalTwin from "../digitalTwin/digitalTwin.interface";
import { createDigitalTwin } from "../digitalTwin/digitalTwinDAL";
import { missingSensorsRef } from "../digitalTwin/digitalTwinParts";
import { updateDigitalTwinPipeline } from "../digitalTwin/pipeline";
import PipelineDto from "../digitalTwin/pipeline.dto";
import {
	copyObject,
	copyPrefix,
	IS3Object,
	listObjects,
	modelFileOfKey,
	refreshTwinFromModels,
	removePrefix,
	setSlideModelRow,
	twinKeyBase,
} from "../digitalTwin/slideModels";
import { saveViewerLayout } from "../viewerLayout/viewerLayoutDAL";
import { IViewerLayout } from "../viewerLayout/viewerLayoutValidation";

// The digital twin of an asset template (docs/grafo_assets.md §21, stage G3c): only its viewer data, the same parts as
// the Viewer's "Download all (.zip)" — its viewer configuration (layout and settings, with the images of its Picture
// panels), the 3D models, FEM models and FEM results of each slide and frame, the canvases, the simulator format and
// the pipeline — and the settings of its form. Not the data stored in S3 by its pipeline, nor its knowledge
// documents, nor its chat's Telegram chat.
//
// The database parts are kept in asset_type.twin (ITemplateTwin); the files are copied, server side, to the
// template's folder in the bucket (templateTwinKeyBase), with the same relative keys as in the twin's folder. An
// asset made with the template gets a new twin with all of it; the copy of the files runs on the server, so the
// user may close the page.

// the folders of a twin's S3 folder that are viewer data
export const TWIN_TEMPLATE_FOLDERS = ["slides", "viewerImages"];

export interface ITemplateTwin {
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
	files: number;
	savedFrom: string;
	savedAt: string;
	// false while an imported template's files are being uploaded (stage G3c2): not given to new assets
	complete?: boolean;
}

// (a template of the platform, of every organization: org_id NULL, stage G3d; one folder for all of them)
export const templateTwinKeyBase = (orgId: number | null, assetTypeUid: string): string =>
	orgId === null ? `platform_templates/${assetTypeUid}/twin` : `org_data/org_${orgId}/templates/${assetTypeUid}/twin`;

// the organization of a template as the database gives it: null for a template of the platform
export const templateOrgOf = (orgId: unknown): number | null => (orgId === null || orgId === undefined ? null : Number(orgId));

// The digital twin of an asset (its first one: a root asset has one), or null
export const twinOfAsset = async (assetId: number): Promise<IDigitalTwin | null> => {
	const result = await pool.query<IDigitalTwin>(
		`SELECT dt.id, g.org_id AS "orgId", dt.group_id AS "groupId", dt.asset_id AS "assetId",
			dt.digital_twin_uid AS "digitalTwinUid", dt.description
		FROM grafanadb.digital_twin dt JOIN grafanadb.group g ON g.id = dt.group_id
		WHERE dt.asset_id = $1 ORDER BY dt.id LIMIT 1`,
		[assetId]
	);
	return result.rows[0] ?? null;
};

// What a template keeps of a twin: its database parts, and its viewer files copied to the template's folder
export const snapshotTwin = async (twin: IDigitalTwin, orgId: number, assetTypeUid: string): Promise<ITemplateTwin> => {
	const row = await pool.query<Omit<ITemplateTwin, "layout" | "slideModels" | "files" | "savedFrom" | "savedAt">>(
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
		FROM grafanadb.digital_twin WHERE id = $1`,
		[twin.id]
	);
	const layout = await pool.query<{ layout: unknown }>(`SELECT layout FROM grafanadb.viewer_layout WHERE digital_twin_id = $1`, [twin.id]);
	const slides = await pool.query<{ slideId: string; fileName: string; sensorsRef: string[] }>(
		`SELECT slide_id AS "slideId", file_name AS "fileName", sensors_ref AS "sensorsRef"
		FROM grafanadb.digital_twin_slide_model WHERE digital_twin_id = $1 ORDER BY slide_id`,
		[twin.id]
	);
	const target = templateTwinKeyBase(orgId, assetTypeUid);
	await removePrefix(target);
	let files = 0;
	for (const folder of TWIN_TEMPLATE_FOLDERS) files += await copyPrefix(`${twinKeyBase(twin)}/${folder}`, `${target}/${folder}`);
	return {
		...row.rows[0],
		layout: layout.rows[0]?.layout ?? null,
		slideModels: slides.rows,
		files,
		savedFrom: twin.digitalTwinUid ?? "",
		savedAt: new Date().toISOString(),
	};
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

export const removeTemplateTwinFiles = async (orgId: number | null, assetTypeUid: string): Promise<void> => {
	await removePrefix(templateTwinKeyBase(orgId, assetTypeUid));
};

// A new twin for an asset made with a template, with the template's viewer data. The twin is made at once; its files
// are copied after (returned promise), and the pipelines learn it when they are there.
export const twinFromTemplate = async (
	group: IGroup,
	asset: IAsset,
	template: { assetTypeUid: string; orgId: number | null; type?: string },
	twinData: ITemplateTwin
): Promise<{ twin: IDigitalTwin; copied: Promise<void>; missing: string[] }> => {
	const sensorsRef = [...new Set(twinData.slideModels.flatMap((s) => s.sensorsRef ?? []))];
	// the sensors its models point at that the new asset does not have (its form changed the template's sensors)
	const missing = await missingSensorsRef(Number(asset.id), sensorsRef);
	const created = await createDigitalTwin(group, asset, {
		description: `${asset.description || twinData.description}`.slice(0, 190),
		type: twinData.type || "Grafana dashboard",
		digitalTwinUid: nanoid(20).replace(/-/g, "x").replace(/_/g, "X"),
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
	const twin: IDigitalTwin = { ...created, orgId: Number(group.orgId), groupId: Number(group.id), assetId: Number(asset.id) };
	await pool.query(`UPDATE grafanadb.digital_twin SET viewer_settings = $1::jsonb, updated = NOW() WHERE id = $2`, [
		JSON.stringify(twinData.viewerSettings ?? {}),
		twin.id,
	]);
	if (twinData.layout) await saveViewerLayout(Number(group.id), twin.id, twinData.layout as IViewerLayout, "template");
	for (const s of twinData.slideModels) await setSlideModelRow(twin.id, s.slideId, s.fileName, s.sensorsRef ?? []);
	const orgId = templateOrgOf(template.orgId);
	const from = templateTwinKeyBase(orgId, template.assetTypeUid);
	const objects: IS3Object[] = [];
	for (const folder of TWIN_TEMPLATE_FOLDERS) objects.push(...(await listObjects(`${from}/${folder}`)));
	await setCopyProgress(twin.id, { template: template.type ?? "", total: objects.length, copied: 0, status: "copying" });
	const copied = (async () => {
		// object by object, the progress in digital_twin_template_copy (Create asset shows it while the page is open)
		let done = 0;
		let reported = Date.now();
		for (const o of objects) {
			await copyObject(o.key, `${twinKeyBase(twin)}/${o.key.slice(from.length + 1)}`);
			done++;
			if (Date.now() - reported > 1000) {
				reported = Date.now();
				await setCopyProgress(twin.id, { copied: done });
			}
		}
		await setCopyProgress(twin.id, { copied: done, status: "pipeline" });
		// FEM results in JSON without their Parquet (the templates of the examples, made from a viewer_data.zip): the
		// pipelines convert them, as when they are uploaded
		for (const r of femResultsToConvert(objects.map((o) => o.key.slice(from.length + 1)))) {
			await natsClient.jsPublish("femResults", "create", twin.id, {
				groupId: twin.groupId,
				digitalTwinId: twin.id,
				slideId: r.scope,
				femModel: r.fem,
			});
		}
		// the pipeline last: it starts with everything in place (a template without one keeps the default pipeline)
		// (the checks of a pipeline saved in the Viewer: no cycles, LLM enabled in the group for AI agents)
		const nodes = pipelineNodesOf(twinData.pipelineFileData);
		if (nodes) {
			await updateDigitalTwinPipeline(
				twin.id,
				{
					pipelineFileName: twinData.pipelineFileName || "-",
					pipelineFileLastModifDate: twinData.pipelineFileLastModifDate || "-",
					nodes,
					reinitialize: true,
				} as PipelineDto,
				Number(group.id)
			);
		}
		await refreshTwinFromModels(twin);
		await setCopyProgress(twin.id, { status: "done" });
	})().catch(async (error) => {
		const message = error instanceof Error ? error.message : String(error);
		logger.log("error", `The viewer data of the template could not be copied to the digital twin ${twin.id}: %s`, message);
		await setCopyProgress(twin.id, { status: "error", error: message.slice(0, 500) }).catch((): void => undefined);
	});
	return { twin, copied, missing };
};

export const getTemplateTwin = async (
	assetTypeId: number
): Promise<{ assetTypeUid: string; orgId: number | null; type: string; twin: ITemplateTwin | null } | null> => {
	const result = await pool.query<{ assetTypeUid: string; orgId: number | null; type: string; twin: ITemplateTwin | null }>(
		`SELECT asset_type_uid AS "assetTypeUid", org_id AS "orgId", type, twin FROM grafanadb.asset_type WHERE id = $1`,
		[assetTypeId]
	);
	return result.rows[0] ?? null;
};

export const setTemplateTwin = async (assetTypeId: number, twin: ITemplateTwin | null): Promise<void> => {
	await pool.query(`UPDATE grafanadb.asset_type SET twin = $1::jsonb, updated = NOW() WHERE id = $2`, [
		twin ? JSON.stringify(twin) : null,
		assetTypeId,
	]);
};

// The copy of a template's viewer data to a new twin (digital_twin_template_copy, made by ensureTemplateColumns)
export interface ITwinCopyProgress {
	template: string;
	total: number;
	copied: number;
	// copying → pipeline → done, or error
	status: "copying" | "pipeline" | "done" | "error";
	error: string;
	updatedAt?: string;
}

export const setCopyProgress = async (digitalTwinId: number, progress: Partial<ITwinCopyProgress>): Promise<void> => {
	await pool.query(
		`INSERT INTO grafanadb.digital_twin_template_copy AS c (digital_twin_id, template, total, copied, status, error, updated_at)
		VALUES ($1, COALESCE($2, ''), COALESCE($3, 0), COALESCE($4, 0), COALESCE($5, 'copying'), COALESCE($6, ''), NOW())
		ON CONFLICT (digital_twin_id) DO UPDATE SET template = COALESCE($2, c.template), total = COALESCE($3, c.total),
			copied = COALESCE($4, c.copied), status = COALESCE($5, c.status), error = COALESCE($6, c.error), updated_at = NOW()`,
		[
			digitalTwinId,
			progress.template ?? null,
			progress.total ?? null,
			progress.copied ?? null,
			progress.status ?? null,
			progress.error ?? null,
		]
	);
};

// the copy to the twin of an asset, or null when its twin was not made from a template
export const copyProgressOfAsset = async (assetId: number): Promise<(ITwinCopyProgress & { digitalTwinId: number }) | null> => {
	const result = await pool.query<ITwinCopyProgress & { digitalTwinId: number }>(
		`SELECT c.digital_twin_id AS "digitalTwinId", c.template, c.total, c.copied, c.status, c.error, c.updated_at AS "updatedAt"
		FROM grafanadb.digital_twin_template_copy c JOIN grafanadb.digital_twin dt ON dt.id = c.digital_twin_id
		WHERE dt.asset_id = $1 ORDER BY c.updated_at DESC LIMIT 1`,
		[assetId]
	);
	return result.rows[0] ?? null;
};

// the copy to a twin, or null when it was not made from a template
export const copyProgressOfTwin = async (digitalTwinId: number): Promise<(ITwinCopyProgress & { digitalTwinId: number }) | null> => {
	const result = await pool.query<ITwinCopyProgress & { digitalTwinId: number }>(
		`SELECT digital_twin_id AS "digitalTwinId", template, total, copied, status, error, updated_at AS "updatedAt"
		FROM grafanadb.digital_twin_template_copy WHERE digital_twin_id = $1`,
		[digitalTwinId]
	);
	return result.rows[0] ?? null;
};
