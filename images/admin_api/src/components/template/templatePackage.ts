import { nanoid } from "nanoid";
import pool from "../../config/dbconfig";
import IAssetType from "../asset/assetType.interface";
import { insertAssetType } from "../asset/assetDAL";
import { createNewSensorType } from "../sensor/sensorDAL";
import { measurementsProblems } from "../../utils/measurements/measurements";
import { MODEL_SCOPE } from "../digitalTwin/slideModels";
import { listObjects } from "../digitalTwin/slideModels";
import { validateViewerLayout } from "../viewerLayout/viewerLayoutValidation";
import { parseStructure, structureProblems } from "./templateStructure";
import { predefinedSensorTypes } from "../../initialization/predefinedSensorTypes";
import { getTemplateTwin, ITemplateTwin, setTemplateTwin, templateOrgOf, templateTwinKeyBase, TWIN_TEMPLATE_FOLDERS } from "./templateTwin";

// The .zip of an asset template, to take it to another platform (docs/grafo_assets.md §21, stage G3c2). The browser
// writes and reads the zip (it already does it for the Viewer's data); admin_api gives and takes its parts:
//   template.json   exportPackage: the template, the sensor templates its structure names, its twin's database parts
//                   and the list of its twin's files
//   twin/<path>     each file of the twin, with its path in the template's folder (slides/…, viewerImages/…), read
//                   with asset_type_file and written with asset_type_upload_file
// An import makes the template with its twin marked incomplete; the files are uploaded one by one, and
// asset_type_import_done counts them and completes it. An incomplete twin is not given to new assets.

export const TEMPLATE_PACKAGE_FORMAT = "osi4iot-asset-template";
export const TEMPLATE_PACKAGE_VERSION = 1;
export const TEMPLATE_MAX_FILES = 300;
export const TEMPLATE_MAX_FILE_BYTES = 2000 * 1024 * 1024;
const PIPELINE_MAX_BYTES = 20 * 1024 * 1024;
const SVG_MAX_BYTES = 1024 * 1024;

export interface ITemplateSensorTemplate {
	type: string;
	iconSvgFileName: string;
	iconSvgString: string;
	defaultMeasurements: unknown;
}

export interface ITemplatePackage {
	format: string;
	version: number;
	template: {
		type: string;
		iconSvgFileName: string;
		iconSvgString: string;
		markerSvgFileName: string;
		markerSvgString: string;
		geolocationMode: string;
		assetStateFormat: unknown;
		nature: string;
		structure: unknown;
	};
	sensorTemplates: ITemplateSensorTemplate[];
	twin: ITemplateTwin | null;
	files: { path: string; size: number }[];
}

// a path of a template's twin file: under one of its folders, without empty, "." or ".." parts
export const templateFilePath = (value: unknown): string | null => {
	if (typeof value !== "string" || value.length === 0 || value.length > 500 || value.includes("\\")) return null;
	const parts = value.split("/");
	if (parts.length < 2 || !TWIN_TEMPLATE_FOLDERS.includes(parts[0])) return null;
	if (parts.some((p) => p === "" || p === "." || p === ".." || /[\u0000-\u001f]/.test(p))) return null;
	return value;
};

// an SVG of an icon or marker that does not run anything when the browser shows it
export const svgProblem = (svg: unknown, what: string): string | null => {
	if (svg === undefined || svg === null || svg === "") return null;
	if (typeof svg !== "string" || svg.length > SVG_MAX_BYTES) return `${what} must be an SVG of at most 1 MB`;
	if (/<script|<foreignObject|javascript:|\son[a-z]+\s*=/i.test(svg)) return `${what} has scripts or event handlers`;
	return null;
};

const str = (v: unknown, max = 255): string => (typeof v === "string" ? v.slice(0, max) : "");

export const exportPackage = async (orgId: number, assetTypeId: number): Promise<ITemplatePackage | null> => {
	const row = await pool.query<ITemplatePackage["template"] & { assetTypeUid: string; orgId: number | null }>(
		`SELECT asset_type_uid AS "assetTypeUid", org_id AS "orgId", type, icon_svg_file_name AS "iconSvgFileName",
			icon_svg_string AS "iconSvgString", marker_svg_file_name AS "markerSvgFileName",
			marker_svg_string AS "markerSvgString", geolocation_mode AS "geolocationMode",
			asset_state_format AS "assetStateFormat", nature, structure
		FROM grafanadb.asset_type WHERE id = $1 AND (org_id = $2 OR org_id IS NULL)`,
		[assetTypeId, orgId]
	);
	if (!row.rows[0]) return null;
	const { assetTypeUid, orgId: templateOrg, ...template } = row.rows[0];
	const structure = parseStructure(template.structure);
	const names = [...new Set((structure?.sensorsRef ?? []).map((s) => s.sensorType))];
	const sensors = names.length
		? await pool.query<ITemplateSensorTemplate>(
				`SELECT type, icon_svg_file_name AS "iconSvgFileName", icon_svg_string AS "iconSvgString",
					default_measurements AS "defaultMeasurements"
				FROM grafanadb.sensor_type WHERE org_id = $1 AND type = ANY($2::text[]) ORDER BY type`,
				[orgId, names]
			)
		: { rows: [] as ITemplateSensorTemplate[] };
	const twin = (await getTemplateTwin(assetTypeId))?.twin ?? null;
	const files: ITemplatePackage["files"] = [];
	if (twin && twin.complete !== false) {
		const base = templateTwinKeyBase(templateOrgOf(templateOrg), assetTypeUid);
		for (const folder of TWIN_TEMPLATE_FOLDERS) {
			for (const o of await listObjects(`${base}/${folder}`)) files.push({ path: o.key.slice(base.length + 1), size: o.size });
		}
	}
	return {
		format: TEMPLATE_PACKAGE_FORMAT,
		version: TEMPLATE_PACKAGE_VERSION,
		template,
		sensorTemplates: sensors.rows,
		twin: twin && twin.complete !== false ? twin : null,
		files,
	};
};

// the twin of a package, checked: what the database keeps (layout, slide models, pipeline), or why it cannot
const checkedTwin = (raw: unknown): ITemplateTwin | string => {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "twin must be an object";
	const t = raw as Partial<ITemplateTwin>;
	let layout: unknown = null;
	if (t.layout) {
		const checked = validateViewerLayout(t.layout);
		if (typeof checked === "string") return `The viewer layout of the twin: ${checked}`;
		layout = checked;
	}
	if (!Array.isArray(t.slideModels ?? []) || (t.slideModels ?? []).length > 500) return "twin.slideModels must be a list";
	const slideModels: ITemplateTwin["slideModels"] = [];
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
		try {
			if (!Array.isArray(JSON.parse(pipelineFileData))) return "The pipeline of the twin must be a list of nodes";
		} catch {
			return "The pipeline of the twin is not valid JSON";
		}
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
		files: 0,
		savedFrom: str(t.savedFrom, 40),
		savedAt: str(t.savedAt, 40),
		complete: false,
	};
};

// The problems of a package before anything is made (a list), or the template it makes. Sensor templates it names
// that the organization lacks are made; those it has are kept as they are.
export const importPackage = async (
	orgId: number,
	raw: unknown,
	type: string,
	// a template of the platform, of every organization (org_id NULL, stage G3d): it names only predefined sensor
	// templates (every organization has them), and makes none
	platform = false
): Promise<{ problems: string[] } | { template: IAssetType; sensorTemplatesMade: string[]; files: number }> => {
	const pkg = raw as Partial<ITemplatePackage>;
	if (!pkg || pkg.format !== TEMPLATE_PACKAGE_FORMAT) return { problems: ["This is not the template.json of an asset template"] };
	if (Number(pkg.version) > TEMPLATE_PACKAGE_VERSION) {
		return { problems: [`The template was made by a newer platform (version ${String(pkg.version)})`] };
	}
	const t = pkg.template;
	if (!t || typeof t !== "object") return { problems: ["template is missing"] };
	const problems: string[] = [];
	for (const [svg, what] of [
		[t.iconSvgString, "The icon"],
		[t.markerSvgString, "The marker"],
	] as const) {
		const p = svgProblem(svg, what);
		if (p) problems.push(p);
	}
	const sensorTemplates = Array.isArray(pkg.sensorTemplates) ? pkg.sensorTemplates.slice(0, 300) : [];
	for (const s of sensorTemplates) {
		if (!s || typeof s.type !== "string" || !s.type.trim() || s.type.length > 40) {
			problems.push("A sensor template has no valid name");
			continue;
		}
		const p = svgProblem(s.iconSvgString, `The icon of the sensor template ${s.type}`);
		if (p) problems.push(p);
		const m = measurementsProblems(s.defaultMeasurements);
		if (m.length) problems.push(`The measurements of the sensor template ${s.type}: ${m.join("; ")}`);
	}
	const structure = parseStructure(t.structure ?? {});
	if (!structure) problems.push("The structure is not valid");
	if (platform && structure) {
		const predefined = new Set(predefinedSensorTypes.map((s) => s.type));
		const others = [...new Set(structure.sensorsRef.map((s) => s.sensorType))].filter((s) => !predefined.has(s));
		if (others.length) problems.push(`A template of the platform names only predefined sensor templates, not: ${others.join(", ")}`);
	}
	let twin: ITemplateTwin | null = null;
	if (pkg.twin) {
		const checked = checkedTwin(pkg.twin);
		if (typeof checked === "string") problems.push(checked);
		else twin = checked;
	}
	const files = Array.isArray(pkg.files) ? pkg.files : [];
	if (files.length > TEMPLATE_MAX_FILES) problems.push(`A template has at most ${TEMPLATE_MAX_FILES} files`);
	if (files.some((f) => !templateFilePath(f?.path))) problems.push("A file of the twin has a path that is not valid");
	if (problems.length) return { problems };

	// the sensor templates the structure names that the organization does not have
	const existing = await pool.query<{ type: string }>(`SELECT type FROM grafanadb.sensor_type WHERE org_id = $1`, [orgId]);
	const have = new Set(existing.rows.map((r) => r.type));
	const made: string[] = [];
	for (const s of platform ? [] : sensorTemplates) {
		if (have.has(s.type)) continue;
		await createNewSensorType({
			orgId,
			type: s.type,
			iconSvgFileName: str(s.iconSvgFileName) || "-",
			iconSvgString: str(s.iconSvgString, SVG_MAX_BYTES),
			defaultMeasurements: typeof s.defaultMeasurements === "string" ? s.defaultMeasurements : JSON.stringify(s.defaultMeasurements ?? {}),
		} as never);
		have.add(s.type);
		made.push(s.type);
	}
	const structureIssues = structure ? await structureProblems(structure, orgId) : [];
	if (structureIssues.length) return { problems: structureIssues.map((p) => `The structure: ${p}`) };

	const template = await insertAssetType({
		orgId: platform ? null : orgId,
		assetTypeUid: nanoid(20).replace(/-/g, "x").replace(/_/g, "X"),
		type,
		iconSvgFileName: str(t.iconSvgFileName) || "-",
		iconSvgString: str(t.iconSvgString, SVG_MAX_BYTES),
		markerSvgFileName: str(t.markerSvgFileName) || "-",
		markerSvgString: str(t.markerSvgString, SVG_MAX_BYTES),
		geolocationMode: str(t.geolocationMode, 40) || "static",
		assetStateFormat: typeof t.assetStateFormat === "string" ? t.assetStateFormat : JSON.stringify(t.assetStateFormat ?? {}),
		isPredefined: false,
		nature: t.nature === "conceptual" ? "conceptual" : "physical",
		structure: JSON.stringify(structure ?? {}),
	} as IAssetType);
	if (twin) await setTemplateTwin(Number(template.id), twin);
	return { template, sensorTemplatesMade: made, files: files.length };
};

// After its files: the twin of an imported template is complete, with the number of files it has
export const finishImport = async (assetTypeId: number): Promise<number | null> => {
	const found = await getTemplateTwin(assetTypeId);
	if (!found || !found.twin) return null;
	const base = templateTwinKeyBase(templateOrgOf(found.orgId), found.assetTypeUid);
	let files = 0;
	for (const folder of TWIN_TEMPLATE_FOLDERS) files += (await listObjects(`${base}/${folder}`)).length;
	await setTemplateTwin(assetTypeId, { ...found.twin, files, complete: true });
	return files;
};
