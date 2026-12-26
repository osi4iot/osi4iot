import { copyAssetPlace } from "../place/placeDAL";
import { nanoid } from "nanoid";
import pool from "../../config/dbconfig";
import { CUSTOM_TYPE, iconProblem, markerOfIcon } from "../../utils/svgIcon";
import { createNewAsset, getAssetTypeByTypeAndOrgId, insertAssetType, isCustomSensorRef } from "../asset/assetDAL";
import IAsset from "../asset/asset.interface";
import IGroup from "../group/interfaces/Group.interface";
import IAssetType from "../asset/assetType.interface";
import { removeTemplateTwinFiles, setTemplateTwin, snapshotTwin, twinOfAsset } from "./templateTwin";
import { measurementsProblems } from "../../utils/measurements/measurements";
import { folderNameProblem } from "../assetGraph/graphRules";
import { assetTopicRefPrefix, assetTopicsRefProblems } from "../asset/assetTopicRefs";
import {
	AssetGraphRefused,
	createDevice,
	createFolder,
	deleteDevice,
	DEVICE_NAME_MAX,
	getAssetGraph,
	moveNode,
} from "../assetGraph/assetGraphDAL";

// The structure of an asset template (docs/grafo_assets.md §21, stage G3b): the topics, sensors and devices an asset
// made with it gets. The topics and sensors are those of the Create asset form (assetTopicsRef.json and
// assetSensorsRef.json); the devices say which of the device topics each device of the asset has. A device topic left
// out of every device goes to the asset's default device ("<asset> · device"), as for an asset without template.
//
//   { "topicsRef": [{ "topicRef": "dev2pdb_1", "topicType": "dev2pdb", "description": "...", "natsAccessControl": "Pub & Sub" }],
//     "sensorsRef": [{ "sensorRef": "sensor_1", "topicRef": "dev2pdb_1", "sensorType": "Thermometer", "description": "...",
//                      "measurements": "[...]" }],
//     "devices": [{ "name": "PLC", "topicsRef": ["dev2pdb_1"] }] }

export interface ITemplateTopic {
	topicRef: string;
	topicType: string;
	description: string;
	natsAccessControl: string;
	messageSchema?: string;
}

export interface ITemplateSensor {
	sensorRef: string;
	topicRef: string;
	// "Custom": without a template, with its own icon (§23)
	sensorType: string;
	description: string;
	measurements?: string;
	iconSvgString?: string;
}

export interface ITemplateDevice {
	name: string;
	topicsRef: string[];
}

// Its subtree (stage G3e): the folders inside the asset, by their path from it, and its subassets, each in a folder of
// those (or right under the asset), with the template of its look (by name; that of the asset when the organization
// has none of that name) and its own topics, sensors and devices. One level of subassets, as the graph allows.
//
//   "folders": [{ "path": ["North"] }, { "path": ["North", "Night shift"] }],
//   "subassets": [{ "name": "Taxi 01", "folder": ["North"], "template": "Taxi", "topicsRef": [...], "sensorsRef": [...],
//                   "devices": [...] }]
export interface ITemplateFolder {
	path: string[];
}

export interface ITemplateSubasset {
	name: string;
	folder: string[];
	// "" or "Custom" with an icon: without a template, with its own look (§23)
	template: string;
	iconSvgString?: string;
	geolocationMode?: string;
	topicsRef: ITemplateTopic[];
	sensorsRef: ITemplateSensor[];
	devices: ITemplateDevice[];
}

export interface ITemplateStructure {
	topicsRef: ITemplateTopic[];
	sensorsRef: ITemplateSensor[];
	devices: ITemplateDevice[];
	folders?: ITemplateFolder[];
	subassets?: ITemplateSubasset[];
}

export const EMPTY_STRUCTURE: ITemplateStructure = { topicsRef: [], sensorsRef: [], devices: [] };

const MAX_FOLDERS = 50;
const MAX_FOLDER_DEPTH = 5;
const MAX_SUBASSETS = 100;
const SUBASSET_NAME_MAX = 80;

// the topic types whose topics hang from a device in the asset graph (graphRules: deviceTopic)
const isDeviceTopicType = (topicType: string): boolean => topicType.startsWith("dev2") || topicType === "dtm2dev";

const MAX_TOPICS = 100;
const MAX_SENSORS = 300;
const MAX_DEVICES = 50;

// The structure as stored, or null when it is not one ("" and {} are an empty structure)
export const parseStructure = (value: unknown): ITemplateStructure | null => {
	let raw = value;
	if (raw === undefined || raw === null || raw === "") return { ...EMPTY_STRUCTURE };
	if (typeof raw === "string") {
		try {
			raw = JSON.parse(raw);
		} catch {
			return null;
		}
	}
	if (typeof raw !== "object" || Array.isArray(raw)) return null;
	const o = raw as Record<string, unknown>;
	const list = (v: unknown): unknown[] | null => (v === undefined ? [] : Array.isArray(v) ? v : null);
	const topics = list(o.topicsRef);
	const sensors = list(o.sensorsRef);
	const devices = list(o.devices);
	if (!topics || !sensors || !devices) return null;
	const own = ownPartsOf(topics, sensors, devices);
	const folders = list(o.folders);
	const subassets = list(o.subassets);
	if (!folders || !subassets) return null;
	const pathOf = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => str(x).trim()) : []);
	const structure: ITemplateStructure = { ...own };
	if (folders.length) structure.folders = folders.map((f) => ({ path: pathOf((f as Record<string, unknown>)?.path) }));
	if (subassets.length) {
		const subs: ITemplateSubasset[] = [];
		for (const item of subassets) {
			const r = (item ?? {}) as Record<string, unknown>;
			const t = list(r.topicsRef);
			const se = list(r.sensorsRef);
			const d = list(r.devices);
			if (!t || !se || !d) return null;
			subs.push({ name: str(r.name).trim(), folder: pathOf(r.folder), template: str(r.template).trim(), ...customLookOf(r), ...ownPartsOf(t, se, d) });
		}
		structure.subassets = subs;
	}
	return structure;
};

// the look of a subasset without template
const customLookOf = (r: Record<string, unknown>): { iconSvgString?: string; geolocationMode?: string } =>
	str(r.iconSvgString) ? { iconSvgString: str(r.iconSvgString), geolocationMode: r.geolocationMode === "dynamic" ? "dynamic" : "static" } : {};

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const text = (v: unknown): string | undefined => (v === undefined || v === null ? undefined : typeof v === "string" ? v : JSON.stringify(v));

// the topics, sensors and devices of an asset of a structure
const ownPartsOf = (topics: unknown[], sensors: unknown[], devices: unknown[]): ITemplateStructure => {
	return {
		topicsRef: topics.map((t) => {
			const r = (t ?? {}) as Record<string, unknown>;
			return {
				topicRef: str(r.topicRef),
				topicType: str(r.topicType),
				description: str(r.description),
				// (mqttAccessControl: the templates of before)
				natsAccessControl: str(r.natsAccessControl) || str(r.mqttAccessControl) || "Pub & Sub",
				...(text(r.messageSchema) !== undefined ? { messageSchema: text(r.messageSchema) } : {}),
			};
		}),
		sensorsRef: sensors.map((s) => {
			const r = (s ?? {}) as Record<string, unknown>;
			return {
				sensorRef: str(r.sensorRef),
				topicRef: str(r.topicRef),
				sensorType: str(r.sensorType),
				description: str(r.description),
				...(text(r.measurements) !== undefined ? { measurements: text(r.measurements) } : {}),
				...(str(r.iconSvgString) ? { iconSvgString: str(r.iconSvgString) } : {}),
			};
		}),
		devices: devices.map((d) => {
			const r = (d ?? {}) as Record<string, unknown>;
			return {
				name: str(r.name).trim(),
				topicsRef: Array.isArray(r.topicsRef) ? r.topicsRef.map((x) => str(x)) : [],
			};
		}),
	};
};

// the sensor templates a structure names, its subassets' included
export const sensorTypesOf = (structure: ITemplateStructure | null): string[] => [
	...new Set(
		[...(structure?.sensorsRef ?? []), ...(structure?.subassets ?? []).flatMap((s) => s.sensorsRef)]
			.filter((s) => !isCustomSensorRef(s))
			.map((s) => s.sensorType)
	),
];

// What is wrong in a structure for an organization (empty: nothing)
export const structureProblems = async (structure: ITemplateStructure, orgId: number): Promise<string[]> => {
	const problems: string[] = [];
	if (structure.topicsRef.length > MAX_TOPICS) problems.push(`At most ${MAX_TOPICS} topics`);
	if (structure.sensorsRef.length > MAX_SENSORS) problems.push(`At most ${MAX_SENSORS} sensors`);
	if (structure.devices.length > MAX_DEVICES) problems.push(`At most ${MAX_DEVICES} devices`);
	for (const t of structure.topicsRef) {
		if (!t.topicRef || !t.topicType) problems.push("Each topic needs its topicRef and topicType");
		else if (assetTopicRefPrefix(t.topicType) === null && !isDeviceTopicType(t.topicType)) {
			problems.push(`Topic ${t.topicRef}: type ${t.topicType} is not one of an asset`);
		}
	}
	problems.push(...assetTopicsRefProblems(structure.topicsRef, structure.sensorsRef));
	const sensorRefs = new Set<string>();
	for (const s of structure.sensorsRef) {
		if (!s.sensorRef) problems.push("Each sensor needs its sensorRef");
		if (sensorRefs.has(s.sensorRef)) problems.push(`Sensor reference ${s.sensorRef} is repeated`);
		sensorRefs.add(s.sensorRef);
		const icon = s.iconSvgString ? iconProblem(s.iconSvgString) : null;
		if (icon) problems.push(`Sensor ${s.sensorRef}: ${icon}`);
		const m = measurementsProblems(s.measurements);
		if (m.length) problems.push(`Measurements of the sensor ${s.sensorRef}: ${m.join("; ")}`);
	}
	const types = [...new Set(structure.sensorsRef.filter((s) => !isCustomSensorRef(s)).map((s) => s.sensorType))];
	if (types.length) {
		const known = await pool.query<{ type: string }>(
			`SELECT type FROM grafanadb.sensor_type WHERE org_id = $1 AND type = ANY($2::text[])`,
			[orgId, types]
		);
		const have = new Set(known.rows.map((r) => r.type));
		const missing = types.filter((t) => !have.has(t));
		if (missing.length) problems.push(`The organization has no sensor template for: ${missing.join(", ")}`);
	}
	const topicType = new Map(structure.topicsRef.map((t) => [t.topicRef, t.topicType]));
	const names = new Set<string>();
	const taken = new Set<string>();
	for (const d of structure.devices) {
		if (!d.name) problems.push("Each device needs its name");
		else if (d.name.length > 60) problems.push(`The device name "${d.name.slice(0, 20)}…" is longer than 60 characters`);
		if (names.has(d.name.toLowerCase())) problems.push(`The device name "${d.name}" is repeated`);
		names.add(d.name.toLowerCase());
		for (const ref of d.topicsRef) {
			const type = topicType.get(ref);
			if (!type) problems.push(`Device "${d.name}" has topic ${ref}, which is not in the topics`);
			else if (!isDeviceTopicType(type)) problems.push(`Device "${d.name}": ${ref} is a topic of the digital twin, not of a device`);
			if (taken.has(ref)) problems.push(`Topic ${ref} is in two devices`);
			taken.add(ref);
		}
	}
	problems.push(...(await subtreeProblems(structure, orgId)));
	return [...new Set(problems)];
};

const pathKey = (path: string[]): string => path.join("\u0000");

// What is wrong in the folders and subassets of a structure (stage G3e)
const subtreeProblems = async (structure: ITemplateStructure, orgId: number): Promise<string[]> => {
	const problems: string[] = [];
	const folders = structure.folders ?? [];
	const subassets = structure.subassets ?? [];
	if (folders.length > MAX_FOLDERS) problems.push(`At most ${MAX_FOLDERS} folders`);
	if (subassets.length > MAX_SUBASSETS) problems.push(`At most ${MAX_SUBASSETS} subassets`);
	const known = new Set<string>([pathKey([])]);
	// (a folder after its parent folder)
	for (const f of folders) {
		if (f.path.length === 0 || f.path.length > MAX_FOLDER_DEPTH) {
			problems.push(`A folder has from 1 to ${MAX_FOLDER_DEPTH} levels: ${f.path.join(" / ") || "(empty)"}`);
			continue;
		}
		const wrong = f.path.map((n) => folderNameProblem(n)).find((p) => p);
		if (wrong) problems.push(`Folder ${f.path.join(" / ")}: ${wrong}`);
		if (!known.has(pathKey(f.path.slice(0, -1)))) problems.push(`Folder ${f.path.join(" / ")}: its parent folder is not before it`);
		if (known.has(pathKey(f.path))) problems.push(`Folder ${f.path.join(" / ")} is repeated`);
		known.add(pathKey(f.path));
	}
	const names = new Set<string>();
	for (const s of subassets) {
		if (!s.name || s.name.length > SUBASSET_NAME_MAX) {
			problems.push(`Each subasset needs its name (at most ${SUBASSET_NAME_MAX} characters)`);
			continue;
		}
		if (names.has(s.name.toLowerCase())) problems.push(`The subasset name "${s.name}" is repeated`);
		names.add(s.name.toLowerCase());
		if (!known.has(pathKey(s.folder))) problems.push(`Subasset "${s.name}": its folder ${s.folder.join(" / ")} is not in the folders`);
		const icon = s.iconSvgString ? iconProblem(s.iconSvgString) : null;
		if (icon) problems.push(`Subasset "${s.name}": ${icon}`);
		const own = await structureProblems({ topicsRef: s.topicsRef, sensorsRef: s.sensorsRef, devices: s.devices }, orgId);
		problems.push(...own.map((p) => `Subasset "${s.name}": ${p}`));
	}
	return problems;
};

// the description of a topic without the trace of the asset it was made for ("… · dev2dtm_2 for Asset_<uid>")
const ownDescription = (description: string): string =>
	(description ?? "")
		.replace(/ · (dev2dtm|dtm2dev|dtm2pdb)_\d+ for Asset_\S+$/, "")
		.replace(/^(dev2dtm|dtm2dev|dtm2pdb)_\d+ for Asset_\S+$/, "")
		.trim();

// the name of a device of an asset, as a template keeps it: without the asset's name in front ("Taxi 01 · PLC" -> "PLC")
const deviceNameInTemplate = (name: string, assetName: string): string => {
	const prefix = `${assetName} · `;
	return name.startsWith(prefix) ? name.slice(prefix.length) : name;
};

// The structure of an existing asset: its topics, its sensors and its devices in the asset graph, and (withSubtree) the
// folders and subassets under it (stage G3e)
export const structureOfAsset = async (groupId: number, assetId: number, withSubtree = true): Promise<ITemplateStructure> => {
	const topics = await pool.query<ITemplateTopic & { messageSchema: unknown }>(
		`SELECT at.topic_ref AS "topicRef", t.topic_type AS "topicType", t.description,
			t.nats_access_control AS "natsAccessControl", t.message_schema AS "messageSchema"
		FROM grafanadb.asset_topic at JOIN grafanadb.topic t ON t.id = at.topic_id
		WHERE at.asset_id = $1 ORDER BY at.topic_ref`,
		[assetId]
	);
	const sensors = await pool.query<{ sensorRef: string; topicRef: string; sensorType: string; description: string; measurements: unknown; iconSvgString: string | null }>(
		`SELECT s.sensor_ref AS "sensorRef", at.topic_ref AS "topicRef", COALESCE(s.type_name, '') AS "sensorType",
			s.description, s.measurements,
			CASE WHEN s.sensor_type_id IS NULL THEN s.icon_svg_string END AS "iconSvgString"
		FROM grafanadb.sensor s
		JOIN grafanadb.asset_topic at ON at.topic_id = s.topic_id AND at.asset_id = s.asset_id
		WHERE s.asset_id = $1 ORDER BY s.sensor_ref`,
		[assetId]
	);
	const structure: ITemplateStructure = {
		topicsRef: topics.rows.map((t) => {
			// the platform computes the schema of the measurement topics; the others keep the one written by the user
			const keepSchema = assetTopicRefPrefix(t.topicType) !== "dev2pdb" && t.messageSchema && typeof t.messageSchema === "object"
				&& Object.keys(t.messageSchema as object).length > 0;
			return {
				topicRef: t.topicRef,
				topicType: t.topicType,
				description: ownDescription(t.description),
				natsAccessControl: t.natsAccessControl || "Pub & Sub",
				...(keepSchema ? { messageSchema: JSON.stringify(t.messageSchema) } : {}),
			};
		}),
		sensorsRef: sensors.rows.map((s) => ({
			sensorRef: s.sensorRef,
			topicRef: s.topicRef,
			// without a template (custom, or it was deleted): with its own icon
			sensorType: s.iconSvgString ? CUSTOM_TYPE : s.sensorType,
			description: s.description ?? "",
			measurements: JSON.stringify(s.measurements ?? {}),
			...(s.iconSvgString ? { iconSvgString: s.iconSvgString } : {}),
		})),
		devices: [],
	};
	const graph = await getAssetGraph(groupId);
	const assetNode = graph.nodes.find((n) => n.kind === "asset" && Number(n.assetId) === Number(assetId));
	if (assetNode) {
		const refs = new Set(structure.topicsRef.map((t) => t.topicRef));
		for (const d of graph.nodes.filter((n) => n.kind === "device" && n.parentUid === assetNode.nodeUid)) {
			const topicsRef = graph.nodes
				.filter((n) => n.kind === "topic" && n.parentUid === d.nodeUid && n.topicRef && refs.has(n.topicRef))
				.map((n) => n.topicRef);
			structure.devices.push({ name: deviceNameInTemplate(d.name, assetNode.name), topicsRef });
		}
		if (withSubtree) {
			const folders: ITemplateFolder[] = [];
			const subassets: ITemplateSubasset[] = [];
			const children = (uid: string) =>
				graph.nodes.filter((n) => n.parentUid === uid).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
			const walk = async (uid: string, path: string[]) => {
				for (const n of children(uid)) {
					if (n.kind === "folder") {
						folders.push({ path: [...path, n.name] });
						await walk(n.nodeUid, [...path, n.name]);
					} else if (n.kind === "asset" && n.assetId) {
						const own = await structureOfAsset(groupId, Number(n.assetId), false);
						const type = await pool.query<{ typeName: string | null; iconSvgString: string | null; geolocationMode: string }>(
							`SELECT type_name AS "typeName", geolocation_mode AS "geolocationMode",
								CASE WHEN asset_type_id IS NULL THEN icon_svg_string END AS "iconSvgString"
							FROM grafanadb.asset WHERE id = $1`,
							[n.assetId]
						);
						const ownLook = type.rows[0];
						subassets.push({
							name: deviceNameInTemplate(n.name, assetNode.name).slice(0, SUBASSET_NAME_MAX),
							folder: path,
							template: ownLook?.iconSvgString ? CUSTOM_TYPE : (ownLook?.typeName ?? ""),
							...(ownLook?.iconSvgString
								? { iconSvgString: ownLook.iconSvgString, geolocationMode: ownLook.geolocationMode }
								: {}),
							topicsRef: own.topicsRef,
							sensorsRef: own.sensorsRef,
							devices: own.devices,
						});
					}
				}
			};
			await walk(assetNode.nodeUid, []);
			if (folders.length) structure.folders = folders;
			if (subassets.length) structure.subassets = subassets;
		}
	}
	return structure;
};

// The folders and subassets of a template given to a new asset (stage G3e): the folders made under the asset, then
// each subasset (named as in the template, or "<asset> · <name>" when the group has an asset of that name; where the
// asset is, of its nature) with its topics, sensors and devices, placed
// in its folder. The template of a subasset is the one of its name in the organization (or of the platform); the
// asset's own when there is none. Returns what could not be done (the asset is made anyway).
export const applyTemplateSubtree = async (
	group: IGroup,
	parent: IAsset,
	structure: ITemplateStructure
): Promise<string[]> => {
	const warnings: string[] = [];
	const groupId = Number(group.id);
	const graph = await getAssetGraph(groupId);
	const parentNode = graph.nodes.find((n) => n.kind === "asset" && Number(n.assetId) === Number(parent.id));
	if (!parentNode) return structure.subassets?.length || structure.folders?.length ? ["The asset is not in the asset graph yet: its subtree was not made"] : [];
	const folderUid = new Map<string, string>([[pathKey([]), parentNode.nodeUid]]);
	for (const f of structure.folders ?? []) {
		const above = folderUid.get(pathKey(f.path.slice(0, -1)));
		if (!above) continue;
		try {
			folderUid.set(pathKey(f.path), await createFolder(groupId, above, f.path[f.path.length - 1], {}, null));
		} catch (e) {
			warnings.push(`Folder ${f.path.join(" / ")}: ${e instanceof Error ? e.message : String(e)}`);
		}
	}
	const taken = await pool.query<{ d: string }>(`SELECT lower(trim(description)) AS d FROM grafanadb.asset WHERE group_id = $1`, [groupId]);
	const descriptions = new Set(taken.rows.map((r) => r.d));
	for (const s of structure.subassets ?? []) {
		// its name, as the pipelines of the twin may name it ("Taxi 01"); "<asset> · <name>" when the group has one
		let description = s.name;
		if (descriptions.has(description.toLowerCase())) description = `${parent.description} · ${s.name}`.slice(0, 190);
		if (descriptions.has(description.toLowerCase())) {
			warnings.push(`Subasset "${s.name}": the group already has an asset "${description}"`);
			continue;
		}
		try {
			const custom = !!s.iconSvgString;
			for (const icon of [s.iconSvgString, ...s.sensorsRef.map((x) => x.iconSvgString)]) {
				const wrong = icon ? iconProblem(icon) : null;
				if (wrong) throw new Error(wrong);
			}
			const own = s.template && !custom ? await getAssetTypeByTypeAndOrgId(Number(group.orgId), s.template) : null;
			const sub = await createNewAsset(group, {
				assetTypeId: custom ? null : Number(own?.id ?? parent.assetTypeId),
				...(custom
					? { iconSvgString: s.iconSvgString, markerSvgString: markerOfIcon(s.iconSvgString), geolocationMode: s.geolocationMode ?? "static" }
					: {}),
				description,
				iconRadio: parent.iconRadio,
				iconSizeFactor: parent.iconSizeFactor,
				longitude: parent.longitude,
				latitude: parent.latitude,
				nature: parent.nature === "conceptual" ? "conceptual" : "physical",
				topicsRef: s.topicsRef.map((t) => ({ ...t, messageSchema: t.messageSchema ?? "{}" })),
				sensorsRef: s.sensorsRef.map((x) => ({ ...x, measurements: x.measurements ?? "{}" })),
			} as never);
			await copyAssetPlace(Number(parent.id), Number(sub.id));
			descriptions.add(description.toLowerCase());
			warnings.push(...(await applyTemplateDevices(groupId, Number(sub.id), s.devices)).map((w) => `Subasset "${s.name}": ${w}`));
			const now = await getAssetGraph(groupId);
			const subNode = now.nodes.find((n) => n.kind === "asset" && Number(n.assetId) === Number(sub.id));
			const target = folderUid.get(pathKey(s.folder)) ?? parentNode.nodeUid;
			if (subNode) await moveNode(groupId, subNode.nodeUid, target, null);
		} catch (e) {
			warnings.push(`Subasset "${s.name}": ${e instanceof Error ? e.message : String(e)}`);
		}
	}
	return warnings;
};

// The devices of a template given to a new asset: each one made ("<asset> · <name>") with its topics, moved from the
// default device, which goes away if it is left empty. Returns what could not be done (the asset is made anyway).
export const applyTemplateDevices = async (groupId: number, assetId: number, devices: ITemplateDevice[]): Promise<string[]> => {
	const warnings: string[] = [];
	if (!devices.length) return warnings;
	let graph = await getAssetGraph(groupId);
	const assetNode = graph.nodes.find((n) => n.kind === "asset" && Number(n.assetId) === Number(assetId));
	if (!assetNode) return ["The asset is not in the asset graph yet: its devices were not made"];
	const defaults = graph.nodes.filter((n) => n.kind === "device" && n.parentUid === assetNode.nodeUid).map((n) => n.nodeUid);
	for (const d of devices) {
		try {
			const name = `${assetNode.name} · ${d.name}`.slice(0, DEVICE_NAME_MAX);
			// the default device has this name already ("<asset> · device"): that one is the template's
			const existing = graph.nodes.find((n) => n.kind === "device" && n.name === name && n.parentUid === assetNode.nodeUid);
			const deviceUid = existing ? existing.deviceUid : await createDevice(groupId, assetNode.nodeUid, name, "");
			graph = await getAssetGraph(groupId);
			const deviceNode = graph.nodes.find((n) => n.kind === "device" && n.deviceUid === deviceUid) ??
				graph.nodes.find((n) => n.kind === "device" && n.name === name && n.parentUid === assetNode.nodeUid);
			if (!deviceNode) continue;
			for (const ref of d.topicsRef) {
				const topic = graph.nodes.find((n) => n.kind === "topic" && n.topicRef === ref && n.parentUid && defaults.includes(n.parentUid));
				if (topic) await moveNode(groupId, topic.nodeUid, deviceNode.nodeUid, null);
			}
		} catch (e) {
			warnings.push(`Device "${d.name}": ${e instanceof AssetGraphRefused || e instanceof Error ? e.message : String(e)}`);
		}
	}
	graph = await getAssetGraph(groupId);
	for (const uid of defaults) {
		if (!graph.nodes.some((n) => n.parentUid === uid)) await deleteDevice(groupId, uid).catch((): void => undefined);
	}
	return warnings;
};

// A new template of the organization made from an asset (Save as template): its look (its own copy of its template's
// icon, marker, geolocation mode and state format), its nature and its structure. Only the viewer data of its digital
// twin will be added (stage G3c).
export const templateFromAsset = async (groupId: number, orgId: number, assetId: number, type: string): Promise<IAssetType> => {
	const look = await pool.query<{
		iconSvgFileName: string | null;
		iconSvgString: string | null;
		geolocationMode: string;
		markerSvgFileName: string | null;
		markerSvgString: string | null;
		assetStateFormat: unknown;
		nature: string;
	}>(
		`SELECT icon_svg_file_name AS "iconSvgFileName", icon_svg_string AS "iconSvgString",
			geolocation_mode AS "geolocationMode", marker_svg_file_name AS "markerSvgFileName",
			marker_svg_string AS "markerSvgString", asset_state_format AS "assetStateFormat", nature
		FROM grafanadb.asset WHERE id = $1`,
		[assetId]
	);
	const a = look.rows[0];
	if (!a) throw new AssetGraphRefused(404, "The asset does not exist");
	const structure = await structureOfAsset(groupId, assetId);
	const template = await insertAssetType({
		orgId,
		assetTypeUid: nanoid(20).replace(/-/g, "x").replace(/_/g, "X"),
		type,
		iconSvgFileName: a.iconSvgFileName ?? "-",
		iconSvgString: a.iconSvgString ?? "",
		geolocationMode: a.geolocationMode || "static",
		markerSvgFileName: a.markerSvgFileName ?? "-",
		markerSvgString: a.markerSvgString ?? "",
		assetStateFormat: JSON.stringify(a.assetStateFormat ?? {}),
		isPredefined: false,
		nature: a.nature === "conceptual" ? "conceptual" : "physical",
		structure: JSON.stringify(structure),
	});
	// and its digital twin's viewer data (stage G3c), copied on the server
	const twin = await twinOfAsset(assetId);
	if (twin) {
		try {
			const snapshot = await snapshotTwin(twin, orgId, template.assetTypeUid);
			await setTemplateTwin(Number(template.id), snapshot);
			const { files, savedFrom, savedAt, description } = snapshot;
			template.twinSummary = { files, savedFrom, savedAt, description, slides: snapshot.slideModels.length };
		} catch (error) {
			await pool.query(`DELETE FROM grafanadb.asset_type WHERE id = $1`, [template.id]);
			await removeTemplateTwinFiles(orgId, template.assetTypeUid).catch((): void => undefined);
			throw error;
		}
	}
	return template;
};
