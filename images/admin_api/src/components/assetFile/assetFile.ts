import type { Id } from "../../types/id";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import pool from "../../config/dbconfig";
import s3Client from "../../config/s3Config";
import process_env from "../../config/api_config";
import { iconProblem } from "../../utils/svgIcon";
import IAsset from "../asset/asset.interface";
import { isReservedAssetType } from "../asset/controlRoom";
import IDigitalTwin from "../digitalTwin/digitalTwin.interface";
import { parsePipelineTabs, pipelineTabsProblem } from "../digitalTwin/pipelineTabs";
import { listObjects, MODEL_SCOPE, twinKeyBase } from "../digitalTwin/slideModels";
import { validateViewerLayout } from "../viewerLayout/viewerLayoutValidation";
import { IAssetStructure, parseStructure, structureOfAsset, structureProblems } from "./assetStructure";
import { IAssetTwin, readTwin, TWIN_FILE_FOLDERS, withoutReplacedSets } from "./assetTwin";

// The file of an asset (docs/grafo_assets.md §26): a .zip with all that a root asset is, to make it again in another
// group or platform. The browser writes and reads the .zip; admin_api gives and takes its parts:
//   asset.json      the asset (its icon, nature and mobility), its structure (topics, sensors, devices, folders and
//                   subassets, each with its icon), what the database keeps of its digital twin (viewer, pipeline,
//                   simulator, chat) and the list of the files of the twin
//   twin/<path>     each file of the twin (3D models, FEM models and results, canvases, images), with its path in the
//                   folder of the twin: slides/…, viewerImages/…
// An asset is made with asset.json (POST /asset/:groupId, field "file"); its files go one by one to its twin
// (asset_file_part) and asset_file_done starts its pipeline, with all in its place.

export const ASSET_FILE_FORMAT = "osi4iot-asset";
export const ASSET_FILE_VERSION = 1;
export const ASSET_FILE_MAX_FILES = 5000;
export const ASSET_FILE_MAX_BYTES = 2000 * 1024 * 1024;
const PIPELINE_MAX_BYTES = 20 * 1024 * 1024;

export interface IAssetFile {
	format: string;
	version: number;
	created?: string;
	asset: {
		description: string;
		type: string;
		iconSvgString: string;
		markerSvgString: string;
		geolocationMode: string;
		nature: string;
		iconRadio: number;
		iconSizeFactor: number;
	};
	structure: IAssetStructure;
	twin: IAssetTwin | null;
	files: { path: string; size: number }[];
}

// a path of a file of a twin: under one of its folders, without empty, "." or ".." parts
export const twinFilePath = (value: unknown): string | null => {
	if (typeof value !== "string" || value.length === 0 || value.length > 500 || value.includes("\\")) return null;
	const parts = value.split("/");
	if (parts.length < 2 || !TWIN_FILE_FOLDERS.includes(parts[0])) return null;
	if (parts.some((p) => p === "" || p === "." || p === ".." || /[\u0000-\u001f]/.test(p))) return null;
	return value;
};

const str = (v: unknown, max = 255): string => (typeof v === "string" ? v.slice(0, max) : "");

const readText = async (key: string): Promise<string> => {
	const object = await s3Client.send(new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: key }));
	return (await object.Body?.transformToString("utf-8")) ?? "";
};

export const exportAsset = async (groupId: Id, asset: IAsset, twin: IDigitalTwin): Promise<IAssetFile> => {
	const look = await pool.query<{ iconSvgString: string | null; markerSvgString: string | null }>(
		`SELECT icon_svg_string AS "iconSvgString", marker_svg_string AS "markerSvgString" FROM platform.asset WHERE id = $1`,
		[asset.id]
	);
	const base = twinKeyBase(twin);
	const files: IAssetFile["files"] = [];
	for (const folder of TWIN_FILE_FOLDERS) {
		for (const o of await listObjects(`${base}/${folder}`)) files.push({ path: o.key.slice(base.length + 1), size: o.size });
	}
	return {
		format: ASSET_FILE_FORMAT,
		version: ASSET_FILE_VERSION,
		created: new Date().toISOString(),
		asset: {
			description: asset.description,
			type: asset.assetType ?? "",
			iconSvgString: look.rows[0]?.iconSvgString ?? "",
			markerSvgString: look.rows[0]?.markerSvgString ?? "",
			geolocationMode: asset.geolocationMode ?? "static",
			nature: asset.nature ?? "physical",
			iconRadio: asset.iconRadio,
			iconSizeFactor: asset.iconSizeFactor,
		},
		structure: await structureOfAsset(groupId, asset.id),
		twin: await readTwin(twin.id),
		files: await withoutReplacedSets(files, (path) => readText(`${base}/${path}`)),
	};
};

// the twin of a file, checked: what the database keeps (layout, slide models, pipeline), or why it cannot
export const checkedTwin = (raw: unknown): IAssetTwin | string => {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "twin must be an object";
	const t = raw as Partial<IAssetTwin>;
	let layout: unknown = null;
	if (t.layout) {
		const checked = validateViewerLayout(t.layout);
		if (typeof checked === "string") return `The viewer layout of the twin: ${checked}`;
		layout = checked;
	}
	if (!Array.isArray(t.slideModels ?? []) || (t.slideModels ?? []).length > 500) return "twin.slideModels must be a list";
	const slideModels: IAssetTwin["slideModels"] = [];
	for (const s of t.slideModels ?? []) {
		const ok =
			s &&
			typeof s.slideId === "string" &&
			MODEL_SCOPE.test(s.slideId) &&
			typeof s.fileName === "string" &&
			s.fileName.length <= 200 &&
			!/[/\\]/.test(s.fileName) &&
			Array.isArray(s.sensorsRef) &&
			s.sensorsRef.every((r) => typeof r === "string" && r.length <= 190);
		if (!ok) return `A slide model of the twin is not valid: ${JSON.stringify(s).slice(0, 120)}`;
		slideModels.push({ slideId: s.slideId, fileName: s.fileName, sensorsRef: s.sensorsRef.slice(0, 500) });
	}
	const pipelineFileData = str(t.pipelineFileData, PIPELINE_MAX_BYTES + 1);
	if (pipelineFileData.length > PIPELINE_MAX_BYTES) return "The pipeline of the twin is too big";
	if (pipelineFileData) {
		const tabs = parsePipelineTabs(pipelineFileData);
		if (!tabs) return "The pipeline of the twin is not valid";
		const problem = pipelineTabsProblem(tabs);
		if (problem) return problem;
	}
	const isObject = (v: unknown) => v !== null && typeof v === "object" && !Array.isArray(v);
	return {
		description: str(t.description, 190),
		type: str(t.type, 40),
		maxNumResFemFiles: Math.min(Math.max(Number(t.maxNumResFemFiles) || 1, 1), 100),
		pipelineRequiresGpu: t.pipelineRequiresGpu === true,
		chatAssistantEnabled: t.chatAssistantEnabled === true,
		chatAssistantLanguage: str(t.chatAssistantLanguage, 20) || "none",
		chatAssistantSecondLanguage: str(t.chatAssistantSecondLanguage, 20) || "none",
		chatAssistantVoiceLanguage: str(t.chatAssistantVoiceLanguage, 20) || "question",
		chatMobileVoiceEnabled: t.chatMobileVoiceEnabled === true,
		viewerSettings: isObject(t.viewerSettings) ? t.viewerSettings : {},
		simulationFormat: isObject(t.simulationFormat) ? t.simulationFormat : {},
		simulationFormatFileName: str(t.simulationFormatFileName) || "-",
		simulationFormatLastModifDate: str(t.simulationFormatLastModifDate, 100) || "-",
		pipelineFileName: str(t.pipelineFileName) || "-",
		pipelineFileLastModifDate: str(t.pipelineFileLastModifDate, 100) || "-",
		pipelineFileData,
		layout,
		slideModels,
	};
};

export interface IAssetToMake {
	type: string;
	markerSvgString: string;
	structure: IAssetStructure;
	twin: IAssetTwin | null;
	files: number;
}

// The asset.json of a file, checked before anything is made: what it makes, or its problems
export const readAssetFile = (raw: unknown): { problems: string[] } | IAssetToMake => {
	const file = raw as Partial<IAssetFile> | null;
	if (!file || typeof file !== "object" || file.format !== ASSET_FILE_FORMAT) return { problems: ["This is not the asset.json of an asset"] };
	if (Number(file.version) > ASSET_FILE_VERSION) {
		return { problems: [`The file was made by a newer platform (version ${String(file.version)})`] };
	}
	const problems: string[] = [];
	const type = str(file.asset?.type, 40).trim();
	const marker = file.asset?.markerSvgString;
	const markerProblem = marker ? iconProblem(marker) : null;
	if (markerProblem) problems.push(`The marker of the asset: ${markerProblem}`);
	const structure = parseStructure(file.structure);
	if (!structure) problems.push("The structure of the asset is not valid");
	else problems.push(...structureProblems(structure));
	let twin: IAssetTwin | null = null;
	if (file.twin) {
		const checked = checkedTwin(file.twin);
		if (typeof checked === "string") problems.push(checked);
		else twin = checked;
	}
	const files = Array.isArray(file.files) ? file.files : [];
	if (files.length > ASSET_FILE_MAX_FILES) problems.push(`The digital twin of a file has at most ${ASSET_FILE_MAX_FILES} files`);
	if (files.some((f) => !twinFilePath(f?.path))) problems.push("A file of the digital twin has a path that is not valid");
	if (problems.length) return { problems };
	return {
		type: isReservedAssetType(type) ? "" : type,
		markerSvgString: typeof marker === "string" ? marker : "",
		structure,
		twin,
		files: files.length,
	};
};
