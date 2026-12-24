import { nanoid } from "nanoid";
import pool from "../../config/dbconfig";
import { insertAssetType } from "../asset/assetDAL";
import IAssetType from "../asset/assetType.interface";
import { removeTemplateTwinFiles, setTemplateTwin, snapshotTwin, twinOfAsset } from "./templateTwin";
import { measurementsProblems } from "../../utils/measurements/measurements";
import { assetTopicRefPrefix, assetTopicsRefProblems } from "../asset/assetTopicRefs";
import {
	AssetGraphRefused,
	createDevice,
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
//   { "topicsRef": [{ "topicRef": "dev2pdb_1", "topicType": "dev2pdb", "description": "...", "mqttAccessControl": "Pub & Sub" }],
//     "sensorsRef": [{ "sensorRef": "sensor_1", "topicRef": "dev2pdb_1", "sensorType": "Thermometer", "description": "...",
//                      "measurements": "[...]" }],
//     "devices": [{ "name": "PLC", "topicsRef": ["dev2pdb_1"] }] }

export interface ITemplateTopic {
	topicRef: string;
	topicType: string;
	description: string;
	mqttAccessControl: string;
	messageSchema?: string;
}

export interface ITemplateSensor {
	sensorRef: string;
	topicRef: string;
	sensorType: string;
	description: string;
	measurements?: string;
}

export interface ITemplateDevice {
	name: string;
	topicsRef: string[];
}

export interface ITemplateStructure {
	topicsRef: ITemplateTopic[];
	sensorsRef: ITemplateSensor[];
	devices: ITemplateDevice[];
}

export const EMPTY_STRUCTURE: ITemplateStructure = { topicsRef: [], sensorsRef: [], devices: [] };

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
	const str = (v: unknown): string => (typeof v === "string" ? v : "");
	const text = (v: unknown): string | undefined =>
		v === undefined || v === null ? undefined : typeof v === "string" ? v : JSON.stringify(v);
	return {
		topicsRef: topics.map((t) => {
			const r = (t ?? {}) as Record<string, unknown>;
			return {
				topicRef: str(r.topicRef),
				topicType: str(r.topicType),
				description: str(r.description),
				mqttAccessControl: str(r.mqttAccessControl) || "Pub & Sub",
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
		const m = measurementsProblems(s.measurements);
		if (m.length) problems.push(`Measurements of the sensor ${s.sensorRef}: ${m.join("; ")}`);
	}
	const types = [...new Set(structure.sensorsRef.map((s) => s.sensorType))];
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
	return [...new Set(problems)];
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

// The structure of an existing asset: its topics, its sensors and its devices in the asset graph
export const structureOfAsset = async (groupId: number, assetId: number): Promise<ITemplateStructure> => {
	const topics = await pool.query<ITemplateTopic & { messageSchema: unknown }>(
		`SELECT at.topic_ref AS "topicRef", t.topic_type AS "topicType", t.description,
			t.mqtt_access_control AS "mqttAccessControl", t.message_schema AS "messageSchema"
		FROM grafanadb.asset_topic at JOIN grafanadb.topic t ON t.id = at.topic_id
		WHERE at.asset_id = $1 ORDER BY at.topic_ref`,
		[assetId]
	);
	const sensors = await pool.query<{ sensorRef: string; topicRef: string; sensorType: string; description: string; measurements: unknown }>(
		`SELECT s.sensor_ref AS "sensorRef", at.topic_ref AS "topicRef", COALESCE(s.type_name, '') AS "sensorType",
			s.description, s.measurements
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
				mqttAccessControl: t.mqttAccessControl || "Pub & Sub",
				...(keepSchema ? { messageSchema: JSON.stringify(t.messageSchema) } : {}),
			};
		}),
		sensorsRef: sensors.rows.map((s) => ({
			sensorRef: s.sensorRef,
			topicRef: s.topicRef,
			sensorType: s.sensorType,
			description: s.description ?? "",
			measurements: JSON.stringify(s.measurements ?? {}),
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
	}
	return structure;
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
