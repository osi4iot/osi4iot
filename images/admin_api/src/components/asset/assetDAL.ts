import { nanoid } from "nanoid";
import pointOnFeature from "@turf/point-on-feature";
import rhumbDestination from "@turf/rhumb-destination";
import { point, polygon } from "@turf/helpers";
import pool, { readQuery } from "../../config/dbconfig";
import IGroup from "../group/interfaces/Group.interface";
import CreateAssetDto from "./asset.dto";
import IAsset, { AssetContext } from "./asset.interface";
import IAssetType from "./assetType.interface";
import CreateAssetTypeDto from "./assetType.dto";
import { findGroupGeojsonData } from "../../utils/geolocation.ts/geolocation";
import { setAssetPlace } from "../place/placeDAL";
import { getFloorByOrgIdAndFloorNumber } from "../building/buildingDAL";
import { createTopic } from "../topic/topicDAL";
import ITopic from "../topic/topic.interface";
import { createNewSensor, getSensorTypeByPropName } from "../sensor/sensorDAL";
import IAssetTopic from "./assetTopic.interface";
import IMqttDigitalTwinTopicInfo from "../digitalTwin/mqttDigitalTwinTopicInfo.interface";
import IDigitalTwinTopic from "../digitalTwin/digitalTwinTopic.interface";
import { assetTopicDescription } from "./assetTopicRefs";
import natsClient from "../../config/natsConfig";
import { logger } from "../../config/winston";
import { createAssetStateRowOfAsset, deleteAssetStateRowOfAsset } from "./assetStateDAL";
import { announceAssetGraph, createAssetNode, createMissingGraphNodes, foldersOfAsset, removeEmptyFolders, syncAssetGraph } from "../assetGraph/assetGraphDAL";
import { CUSTOM_TYPE } from "../../utils/svgIcon";

export const insertAssetType = async (assetTypeData: IAssetType): Promise<IAssetType> => {
	const queryString = `INSERT INTO grafanadb.asset_type (org_id, asset_type_uid,
		type, icon_svg_file_name, icon_svg_string, geolocation_mode, marker_svg_file_name,
		marker_svg_string, is_predefined, asset_state_format, nature, structure, created, updated)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())
		RETURNING id, org_id AS "orgId",
		asset_type_uid AS "assetTypeUid", type,
		icon_svg_file_name AS "iconSvgFileName",
		icon_svg_string AS "iconSvgString", 
		geolocation_mode AS "geolocationMode",
		marker_svg_file_name AS "markerSvgFileName",
		marker_svg_string  AS "markerSvgString",
        is_predefined AS "isPredefined",
		asset_state_format AS "assetStateFormat",
		nature, structure, created, updated`;

	const result = await pool.query(queryString, [
		assetTypeData.orgId,
		assetTypeData.assetTypeUid,
		assetTypeData.type,
		assetTypeData.iconSvgFileName,
		assetTypeData.iconSvgString,
		assetTypeData.geolocationMode,
		assetTypeData.markerSvgFileName,
		assetTypeData.markerSvgString,
		assetTypeData.isPredefined || false,
		assetTypeData.assetStateFormat,
		assetTypeData.nature === "conceptual" ? "conceptual" : "physical",
		structureJson(assetTypeData.structure) ?? "{}",
	]);
	return result.rows[0] as IAssetType;
};

// the structure of a template as stored (null: not given)
const structureJson = (value: unknown): string | null =>
	value === undefined || value === null || value === "" ? null : typeof value === "string" ? value : JSON.stringify(value);

export const updateAssetTypeByPropName = async (
	propName: string,
	propValue: string | number,
	assetType: IAssetType
): Promise<void> => {
	const query = `UPDATE grafanadb.asset_type SET type = $1,
	            icon_svg_file_name = $2, icon_svg_string = $3,
				marker_svg_file_name = $4, marker_svg_string = $5,
				geolocation_mode = $6, asset_state_format = $7,
				nature = COALESCE($9, nature), structure = COALESCE($10::jsonb, structure), updated = NOW()
				WHERE grafanadb.asset_type.${propName} = $8;`;
	await pool.query(query, [
		assetType.type,
		assetType.iconSvgFileName,
		assetType.iconSvgString,
		assetType.markerSvgFileName,
		assetType.markerSvgString,
		assetType.geolocationMode,
		assetType.assetStateFormat,
		propValue,
		assetType.nature === "conceptual" || assetType.nature === "physical" ? assetType.nature : null,
		structureJson(assetType.structure),
	]);
};

export const deleteAssetTypeByPropName = async (propName: string, propValue: string | number): Promise<void> => {
	await pool.query(`DELETE FROM grafanadb.asset_type WHERE ${propName} = $1`, [propValue]);
};

export const createNewAssetType = async (assetTypeData: CreateAssetTypeDto): Promise<IAssetType> => {
	const assetTypeUid = nanoid(20).replace(/-/g, "x").replace(/_/g, "X");
	const assetTypeInput: IAssetType = { ...assetTypeData, assetTypeUid };
	const newAssetType = await insertAssetType(assetTypeInput);
	return newAssetType;
};

export const getAllAssetTypes = async (): Promise<IAssetType[]> => {
	const response = await readQuery(
		`SELECT grafanadb.asset_type.id, 
		grafanadb.asset_type.org_id AS "orgId",
		grafanadb.asset_type.asset_type_uid AS "assetTypeUid",
		grafanadb.asset_type.type,
		grafanadb.asset_type.icon_svg_file_name AS "iconSvgFileName",
		grafanadb.asset_type.icon_svg_string AS "iconSvgString",
		grafanadb.asset_type.geolocation_mode AS "geolocationMode",
		grafanadb.asset_type.marker_svg_file_name AS "markerSvgFileName",
		grafanadb.asset_type.marker_svg_string AS "markerSvgString",
		grafanadb.asset_type.asset_state_format AS "assetStateFormat",
		grafanadb.asset_type.is_predefined AS "isPredefined",
		grafanadb.asset_type.org_id IS NULL AS "isPlatform",
		grafanadb.asset_type.nature,
		grafanadb.asset_type.structure,
		CASE WHEN grafanadb.asset_type.twin IS NULL THEN NULL ELSE jsonb_build_object(
			'files', grafanadb.asset_type.twin->'files', 'savedFrom', grafanadb.asset_type.twin->'savedFrom',
			'savedAt', grafanadb.asset_type.twin->'savedAt', 'description', grafanadb.asset_type.twin->'description',
			'slides', jsonb_array_length(COALESCE(grafanadb.asset_type.twin->'slideModels', '[]'::jsonb)),
			'complete', COALESCE(grafanadb.asset_type.twin->'complete', 'true'::jsonb)) END AS "twinSummary",
		grafanadb.asset_type.created, grafanadb.asset_type.updated
		FROM grafanadb.asset_type
		ORDER BY grafanadb.asset_type.id  ASC;`
	);
	return response.rows as IAssetType[];
};

export const getAssetTypesByOrgsIdArray = async (orgsIdArray: number[]): Promise<IAssetType[]> => {
	const response = await readQuery(
		`SELECT grafanadb.asset_type.id, 
		grafanadb.asset_type.org_id AS "orgId",
		grafanadb.asset_type.asset_type_uid AS "assetTypeUid",
		grafanadb.asset_type.type,
		grafanadb.asset_type.icon_svg_file_name AS "iconSvgFileName",
		grafanadb.asset_type.icon_svg_string AS "iconSvgString",
		grafanadb.asset_type.geolocation_mode AS "geolocationMode",
		grafanadb.asset_type.marker_svg_file_name AS "markerSvgFileName",
		grafanadb.asset_type.marker_svg_string AS "markerSvgString",
		grafanadb.asset_type.asset_state_format AS "assetStateFormat",
		grafanadb.asset_type.is_predefined AS "isPredefined",
		grafanadb.asset_type.org_id IS NULL AS "isPlatform",
		grafanadb.asset_type.nature,
		grafanadb.asset_type.structure,
		CASE WHEN grafanadb.asset_type.twin IS NULL THEN NULL ELSE jsonb_build_object(
			'files', grafanadb.asset_type.twin->'files', 'savedFrom', grafanadb.asset_type.twin->'savedFrom',
			'savedAt', grafanadb.asset_type.twin->'savedAt', 'description', grafanadb.asset_type.twin->'description',
			'slides', jsonb_array_length(COALESCE(grafanadb.asset_type.twin->'slideModels', '[]'::jsonb)),
			'complete', COALESCE(grafanadb.asset_type.twin->'complete', 'true'::jsonb)) END AS "twinSummary",
		grafanadb.asset_type.created, grafanadb.asset_type.updated
		FROM grafanadb.asset_type
		-- (and the platform's templates, of every organization: org_id NULL, stage G3d)
		WHERE (grafanadb.asset_type.org_id = ANY($1::bigint[]) OR grafanadb.asset_type.org_id IS NULL)
		ORDER BY grafanadb.asset_type.id  ASC;`,
		[orgsIdArray]
	);
	return response.rows as IAssetType[];
};

export const getAssetTypesByOrgId = async (orgId: number): Promise<IAssetType[]> => {
	const response = await readQuery(
		`SELECT grafanadb.asset_type.id, 
			grafanadb.asset_type.org_id AS "orgId",
			grafanadb.asset_type.asset_type_uid AS "assetTypeUid",
			grafanadb.asset_type.type,
			grafanadb.asset_type.icon_svg_file_name AS "iconSvgFileName",
			grafanadb.asset_type.icon_svg_string AS "iconSvgString",
			grafanadb.asset_type.geolocation_mode AS "geolocationMode",
			grafanadb.asset_type.marker_svg_file_name AS "markerSvgFileName",
			grafanadb.asset_type.marker_svg_string AS "markerSvgString",
			grafanadb.asset_type.asset_state_format AS "assetStateFormat",
			grafanadb.asset_type.is_predefined AS "isPredefined",
		grafanadb.asset_type.org_id IS NULL AS "isPlatform",
		grafanadb.asset_type.nature,
		grafanadb.asset_type.structure,
		CASE WHEN grafanadb.asset_type.twin IS NULL THEN NULL ELSE jsonb_build_object(
			'files', grafanadb.asset_type.twin->'files', 'savedFrom', grafanadb.asset_type.twin->'savedFrom',
			'savedAt', grafanadb.asset_type.twin->'savedAt', 'description', grafanadb.asset_type.twin->'description',
			'slides', jsonb_array_length(COALESCE(grafanadb.asset_type.twin->'slideModels', '[]'::jsonb)),
			'complete', COALESCE(grafanadb.asset_type.twin->'complete', 'true'::jsonb)) END AS "twinSummary",
			grafanadb.asset_type.created, grafanadb.asset_type.updated
			FROM grafanadb.asset_type
			WHERE (grafanadb.asset_type.org_id = $1 OR grafanadb.asset_type.org_id IS NULL)
			ORDER BY grafanadb.asset_type.id  ASC;`,
		[orgId]
	);
	return response.rows as IAssetType[];
};

export const getAssetTypeByPropName = async (
	orgId: number,
	propName: string,
	propValue: string | number
): Promise<IAssetType> => {
	const response = await readQuery(
		`SELECT grafanadb.asset_type.id, 
		grafanadb.asset_type.org_id AS "orgId",
		grafanadb.asset_type.asset_type_uid AS "assetTypeUid",
		grafanadb.asset_type.type,
		grafanadb.asset_type.icon_svg_file_name AS "iconSvgFileName",
		grafanadb.asset_type.icon_svg_string AS "iconSvgString",
		grafanadb.asset_type.geolocation_mode AS "geolocationMode",
		grafanadb.asset_type.marker_svg_file_name AS "markerSvgFileName",
		grafanadb.asset_type.marker_svg_string AS "markerSvgString",
		grafanadb.asset_type.asset_state_format AS "assetStateFormat",
		grafanadb.asset_type.is_predefined AS "isPredefined",
		grafanadb.asset_type.org_id IS NULL AS "isPlatform",
		grafanadb.asset_type.nature,
		grafanadb.asset_type.structure,
		CASE WHEN grafanadb.asset_type.twin IS NULL THEN NULL ELSE jsonb_build_object(
			'files', grafanadb.asset_type.twin->'files', 'savedFrom', grafanadb.asset_type.twin->'savedFrom',
			'savedAt', grafanadb.asset_type.twin->'savedAt', 'description', grafanadb.asset_type.twin->'description',
			'slides', jsonb_array_length(COALESCE(grafanadb.asset_type.twin->'slideModels', '[]'::jsonb)),
			'complete', COALESCE(grafanadb.asset_type.twin->'complete', 'true'::jsonb)) END AS "twinSummary",
		grafanadb.asset_type.created, grafanadb.asset_type.updated
		FROM grafanadb.asset_type
		WHERE grafanadb.asset_type.${propName} = $1 AND
		(grafanadb.asset_type.org_id = $2 OR grafanadb.asset_type.org_id IS NULL)`,
		[propValue, orgId]
	);
	return response.rows[0] as IAssetType;
};

export const getAssetTypeByTypeAndOrgId = async (orgId: number, type: string): Promise<IAssetType> => {
	const response = await readQuery(
		`SELECT grafanadb.asset_type.id, 
		grafanadb.asset_type.org_id AS "orgId",
		grafanadb.asset_type.asset_type_uid AS "assetTypeUid",
		grafanadb.asset_type.type,
		grafanadb.asset_type.icon_svg_file_name AS "iconSvgFileName",
		grafanadb.asset_type.icon_svg_string AS "iconSvgString",
		grafanadb.asset_type.geolocation_mode AS "geolocationMode",
		grafanadb.asset_type.marker_svg_file_name AS "markerSvgFileName",
		grafanadb.asset_type.marker_svg_string AS "markerSvgString",
		grafanadb.asset_type.asset_state_format AS "assetStateFormat",
		grafanadb.asset_type.is_predefined AS "isPredefined",
		grafanadb.asset_type.org_id IS NULL AS "isPlatform",
		grafanadb.asset_type.nature,
		grafanadb.asset_type.structure,
		CASE WHEN grafanadb.asset_type.twin IS NULL THEN NULL ELSE jsonb_build_object(
			'files', grafanadb.asset_type.twin->'files', 'savedFrom', grafanadb.asset_type.twin->'savedFrom',
			'savedAt', grafanadb.asset_type.twin->'savedAt', 'description', grafanadb.asset_type.twin->'description',
			'slides', jsonb_array_length(COALESCE(grafanadb.asset_type.twin->'slideModels', '[]'::jsonb)),
			'complete', COALESCE(grafanadb.asset_type.twin->'complete', 'true'::jsonb)) END AS "twinSummary",
		grafanadb.asset_type.created, grafanadb.asset_type.updated
		FROM grafanadb.asset_type
		WHERE grafanadb.asset_type.type = $1 AND
		(grafanadb.asset_type.org_id = $2 OR grafanadb.asset_type.org_id IS NULL)`,
		[type, orgId]
	);
	return response.rows[0] as IAssetType;
};

export const getNumAssetTypes = async (): Promise<number> => {
	const result = await readQuery(`SELECT COUNT(*) FROM grafanadb.asset_type;`);
	return parseInt(result.rows[0].count, 10);
};

export const getNumAssetTypesByOrgsIdArray = async (orgsIdArray: number[]): Promise<number> => {
	const result = await readQuery(
		`SELECT COUNT(*) FROM grafanadb.asset_type
		WHERE grafanadb.asset_type.org_id = ANY($1::bigint[])`,
		[orgsIdArray]
	);
	return parseInt(result.rows[0].count, 10);
};

// Whether another asset of the group has this description (ignoring case
// and the spaces around it): assets are chosen by their description.
// Asked to the primary, not a replica, to see an asset just created.
export const isAssetDescriptionTaken = async (
	groupId: number,
	description: string,
	exceptAssetId: number | null = null
): Promise<boolean> => {
	const result = await pool.query(
		`SELECT 1 FROM grafanadb.asset
		WHERE group_id = $1 AND lower(btrim(description)) = lower(btrim($2))
		AND ($3::bigint IS NULL OR id <> $3)
		LIMIT 1`,
		[groupId, description, exceptAssetId]
	);
	return result.rows.length !== 0;
};

// the position as it is stored: none for a conceptual asset
const positionOf = (asset: IAsset): string | null =>
	asset.nature === "conceptual" ? null : `(${asset.longitude},${asset.latitude})`;

export const insertAsset = async (assetData: IAsset): Promise<IAsset> => {
	const queryString = `INSERT INTO grafanadb.asset (group_id, asset_uid,
		asset_type_id, description, geolocation, icon_radio, icon_size_factor,
		context, nature, type_name, icon_svg_file_name, icon_svg_string, marker_svg_string, geolocation_mode,
		created, updated)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW(), NOW())
		RETURNING id, group_id AS "groupId",
		asset_uid AS "assetUid",
		asset_type_id AS "assetTypeId",
		description, icon_radio AS "iconRadio",
		icon_size_factor AS "iconSizeFactor", context, nature,
		COALESCE(geolocation[0], 0) AS longitude,
		COALESCE(geolocation[1], 0) AS latitude,
		created, updated`;

	const result = await pool.query(queryString, [
		assetData.groupId,
		assetData.assetUid,
		assetData.assetTypeId,
		assetData.description,
		positionOf(assetData),
		assetData.iconRadio,
		assetData.iconSizeFactor,
		assetData.context ?? "asset",
		assetData.nature ?? "physical",
		// with a template, the trigger copy_asset_template puts those of the template
		CUSTOM_TYPE,
		assetData.iconSvgFileName ?? null,
		assetData.iconSvgString ?? null,
		assetData.markerSvgString ?? null,
		assetData.geolocationMode ?? "static",
	]);
	const newAsset = result.rows[0] as IAsset;
	// the floor and space its position is in, of those of its group
	await setAssetPlace(Number(newAsset.groupId), Number(newAsset.id)).catch((error) =>
		logger.log("error", `The place of the asset ${newAsset.id} was not found: %s`, error instanceof Error ? error.message : String(error))
	);
	// its row in the IoT DB's asset states, with the default state (OK, no alarms)
	await createAssetStateRowOfAsset(newAsset.groupId, newAsset.assetUid);
	// its node of the asset graph: a root asset (docs/grafo_assets.md)
	await createAssetNode(Number(newAsset.groupId), Number(newAsset.id));
	// pipelines keeps the assets in memory: without this, a new asset is unknown to it until it restarts
	await announceAssetToPipelines("create", newAsset);
	return newAsset;
};

// Tells pipelines that an asset was created or changed (it reads it from this API). A failure is logged
// and does not undo the change: pipelines also asks for an asset it does not know when it needs it.
const announceAssetToPipelines = async (action: "create" | "update", asset: IAsset): Promise<void> => {
	try {
		await natsClient.jsPublish("asset", action, asset.id, { groupId: asset.groupId });
	} catch (error) {
		logger.log("error", `Pipelines was not told of the ${action} of asset ${asset.id}: %O`, error);
	}
};

// a sensor of a structure without a template: with its own icon (docs/grafo_assets.md §23)
export const isCustomSensorRef = (sensorRef: { sensorType?: string; iconSvgString?: string }): boolean =>
	sensorRef.sensorType === CUSTOM_TYPE && !!sensorRef.iconSvgString;

// the sensors whose type the organization of the group does not have: "sensor_1 (Mobile motion)"
export const checkSensorReferences = async (group: IGroup, assetData: CreateAssetDto): Promise<string[]> => {
	const wrong: string[] = [];
	for (const sensorRef of assetData.sensorsRef ?? []) {
		if (isCustomSensorRef(sensorRef)) continue;
		const sensorType = await getSensorTypeByPropName(group.orgId, "type", sensorRef.sensorType);
		if (!sensorType) wrong.push(`${sensorRef.sensorRef} ("${sensorRef.sensorType}")`);
	}
	return wrong;
};

// context: only controlRoom.ts creates the virtual assets (a "context" in the body of a request is ignored)
export const createNewAsset = async (
	group: IGroup,
	assetData: CreateAssetDto,
	isDefault = false,
	context: AssetContext = "asset"
): Promise<IAsset> => {
	const assetUid = nanoid(20).replace(/-/g, "x").replace(/_/g, "X");
	const groupId = group.id;

	const assetInput: IAsset = { ...assetData, assetTypeId: assetData.assetTypeId ?? null, groupId, assetUid, context };
	const newAsset = await insertAsset(assetInput);

	const topicsRef = assetData.topicsRef;
	const topics: ITopic[] = [];
	const assetTopics: IAssetTopic[] = [];
	for (let i = 0; i < topicsRef.length; i++) {
		// device topics, traceable in the topic lists: "Mobile video · dev2dtm_2 for Asset_<uid>"
		topicsRef[i].description = assetTopicDescription(
			topicsRef[i].topicType,
			topicsRef[i].topicRef,
			topicsRef[i].description,
			assetUid
		);
		topics[i] = await createTopic(group.id, topicsRef[i], isDefault);
		const assetTopic = await createAssetTopic(newAsset.id, topics[i].id, topicsRef[i].topicRef, isDefault);
		assetTopics.push(assetTopic);
	}

	// its sensors, without Grafana dashboards of their own (docs/grafo_assets.md, G2c)
	const sensorsRef = assetData.sensorsRef;
	for (const sensorRef of sensorsRef) {
		const sensorUid = nanoid(20).replace(/-/g, "x").replace(/_/g, "X");
		sensorRef.topicId = assetTopics.filter((assetTopic) => assetTopic.topicRef === sensorRef.topicRef)[0].topicId;
		const sensorType = await getSensorTypeByPropName(group.orgId, "type", sensorRef.sensorType);
		// (a custom sensor of a template has none: it has its own icon)
		sensorRef.sensorTypeId = isCustomSensorRef(sensorRef) ? null : sensorType.id;
		await createNewSensor(newAsset.id, sensorRef, sensorUid);
	}

	// its devices, topics and sensors in the asset graph (docs/grafo_assets.md, G2)
	await syncAssetGraph(Number(group.id));
	return newAsset;
};

export const createSystemMonitoringAsset = async (
	group: IGroup,
	assetData: CreateAssetDto,
	isDefault = false
): Promise<IAsset> => {
	const assetUid = nanoid(20).replace(/-/g, "x").replace(/_/g, "X");
	const groupId = group.id;

	const assetInput: IAsset = { ...assetData, assetTypeId: assetData.assetTypeId ?? null, groupId, assetUid, context: "asset" };
	const newAsset = await insertAsset(assetInput);

	const topicsRef = assetData.topicsRef;
	const topics: ITopic[] = [];
	const assetTopics: IAssetTopic[] = [];
	for (let i = 0; i < topicsRef.length; i++) {
		// device topics, traceable in the topic lists: "Mobile video · dev2dtm_2 for Asset_<uid>"
		topicsRef[i].description = assetTopicDescription(
			topicsRef[i].topicType,
			topicsRef[i].topicRef,
			topicsRef[i].description,
			assetUid
		);
		topics[i] = await createTopic(group.id, topicsRef[i], isDefault);
		const assetTopic = await createAssetTopic(newAsset.id, topics[i].id, topicsRef[i].topicRef, isDefault);
		assetTopics.push(assetTopic);
	}

	// the monitoring sensors of the platform (logs, hosts, containers, volumes, WAL archiver) without Grafana
	// dashboards (G4d: the System metrics panel of the twin of System monitoring shows them)
	const sensorsRef = assetData.sensorsRef;
	for (const sensorRef of sensorsRef) {
		const sensorUid = nanoid(20).replace(/-/g, "x").replace(/_/g, "X");
		sensorRef.topicId = assetTopics.filter((assetTopic) => assetTopic.topicRef === sensorRef.topicRef)[0].topicId;
		const sensorType = await getSensorTypeByPropName(group.orgId, "type", sensorRef.sensorType);
		sensorRef.sensorTypeId = sensorType.id;
		await createNewSensor(newAsset.id, sensorRef, sensorUid);
	}

	return newAsset;
};

export interface ICustomLook {
	typeName?: string;
	iconSvgString?: string;
	iconSvgFileName?: string;
	markerSvgString?: string;
	geolocationMode?: string;
}

export const updateAssetByPropName = async (
	propName: string,
	propValue: string | number,
	asset: IAsset,
	// what changes in the look of a custom asset; null: it is not changed here (that of a template, by its trigger)
	look: ICustomLook | null = null
): Promise<void> => {
	const query = `UPDATE grafanadb.asset SET description = $1,
				geolocation = $2, icon_radio = $3,
				icon_size_factor = $4,
				asset_type_id = $5, nature = $7,
				type_name = COALESCE($8, type_name), icon_svg_string = COALESCE($9, icon_svg_string),
				icon_svg_file_name = COALESCE($10, icon_svg_file_name),
				marker_svg_string = COALESCE($11, marker_svg_string),
				geolocation_mode = COALESCE($12, geolocation_mode), updated = NOW()
				WHERE grafanadb.asset.${propName} = $6;`;
	await pool.query(query, [
		asset.description,
		positionOf(asset),
		asset.iconRadio,
		asset.iconSizeFactor,
		asset.assetTypeId,
		propValue,
		asset.nature ?? "physical",
		look?.typeName ?? null,
		look?.iconSvgString ?? null,
		look?.iconSvgFileName ?? null,
		look?.markerSvgString ?? null,
		look?.geolocationMode ?? null,
	]);
	await announceAssetToPipelines("update", asset);
};

export const deleteAssetByPropName = async (propName: string, propValue: string | number): Promise<void> => {
	const before = await pool.query<{ id: string }>(`SELECT id FROM grafanadb.asset WHERE ${propName} = $1`, [propValue]);
	const folders = before.rows[0] ? await foldersOfAsset(Number(before.rows[0].id)) : [];
	const result = await pool.query(`DELETE FROM grafanadb.asset WHERE ${propName} = $1 RETURNING id, group_id AS "groupId", asset_uid AS "assetUid"`, [propValue]);
	const context = {
		groupId: result.rows[0].groupId,
	};
	await natsClient.jsPublish("asset", "delete", result.rows[0].id, context);
	await deleteAssetStateRowOfAsset(result.rows[0].groupId, result.rows[0].assetUid);
	// its node went with it: its subassets are roots now; its folders left empty go, those holding them stay as
	// folders of the group (docs/grafo_assets.md, 4.3 and §18)
	await removeEmptyFolders(folders);
	// its devices go with it (their nodes lost their parent)
	await createMissingGraphNodes(Number(result.rows[0].groupId));
	await announceAssetGraph(Number(result.rows[0].groupId));
};

export const checkInitialAssetGeolocation = async (group: IGroup, assetData: CreateAssetDto) => {
	if (assetData.longitude === 0 && assetData.latitude === 0) {
		const featureIndex = group.featureIndex;
		const floorData = await getFloorByOrgIdAndFloorNumber(group.orgId, group.floorNumber);
		const geoJsonDataString = findGroupGeojsonData(floorData, featureIndex);
		if (geoJsonDataString !== "{}") {
			const geojsonObj = JSON.parse(geoJsonDataString);
			const geoPolygon = polygon(geojsonObj.features[0].geometry.coordinates);
			const center = pointOnFeature(geoPolygon);
			assetData.longitude = center.geometry.coordinates[0];
			assetData.latitude = center.geometry.coordinates[1];
		}
	}
};

export const getAssetByPropName = async (propName: string, propValue: string | number): Promise<IAsset> => {
	const response = await readQuery(
		`SELECT grafanadb.asset.id, grafanadb.group.org_id AS "orgId",
		grafanadb.asset.group_id AS "groupId", grafanadb.asset.asset_uid AS "assetUid",
		grafanadb.asset.description,
		grafanadb.asset.type_name AS "assetType",
		grafanadb.asset.asset_type_id AS "assetTypeId",
		grafanadb.asset.icon_svg_string AS "iconSvgString",
		grafanadb.asset.marker_svg_string AS "markerSvgString",
		grafanadb.asset.floor_id AS "floorId", grafanadb.asset.space_id AS "spaceId",
		grafanadb.asset.geolocation_mode AS "geolocationMode",
		grafanadb.asset.icon_radio AS "iconRadio",
		grafanadb.asset.icon_size_factor AS "iconSizeFactor",
		grafanadb.asset.context,
		graph_parent.parent_asset_id AS "parentAssetId",
		grafanadb.asset.nature,
		COALESCE(grafanadb.asset.geolocation[0], 0) AS longitude,
		COALESCE(grafanadb.asset.geolocation[1], 0) AS latitude, 
		grafanadb.asset.created, grafanadb.asset.updated
		FROM grafanadb.asset
		INNER JOIN grafanadb.group ON grafanadb.asset.group_id = grafanadb.group.id
		LEFT JOIN grafanadb.asset_graph_parent graph_parent ON graph_parent.asset_id = grafanadb.asset.id
		WHERE grafanadb.asset.${propName} = $1`,
		[propValue]
	);
	return response.rows[0] as IAsset;
};

export const getAllAssets = async (): Promise<IAsset[]> => {
	const response = await readQuery(
		`SELECT grafanadb.asset.id, grafanadb.group.org_id AS "orgId",
		grafanadb.asset.group_id AS "groupId", grafanadb.asset.asset_uid AS "assetUid",
		grafanadb.asset.description,
		grafanadb.asset.type_name AS "assetType",
		grafanadb.asset.asset_type_id AS "assetTypeId",
		grafanadb.asset.icon_svg_string AS "iconSvgString",
		grafanadb.asset.marker_svg_string AS "markerSvgString",
		grafanadb.asset.floor_id AS "floorId", grafanadb.asset.space_id AS "spaceId",
		grafanadb.asset.geolocation_mode AS "geolocationMode",
		grafanadb.asset.icon_radio AS "iconRadio",
		grafanadb.asset.icon_size_factor AS "iconSizeFactor",
		grafanadb.asset.context,
		graph_parent.parent_asset_id AS "parentAssetId",
		grafanadb.asset.nature,
		COALESCE(grafanadb.asset.geolocation[0], 0) AS longitude,
		COALESCE(grafanadb.asset.geolocation[1], 0) AS latitude, 
		grafanadb.asset.created, grafanadb.asset.updated
		FROM grafanadb.asset
		INNER JOIN grafanadb.group ON grafanadb.asset.group_id = grafanadb.group.id
		LEFT JOIN grafanadb.asset_graph_parent graph_parent ON graph_parent.asset_id = grafanadb.asset.id
		ORDER BY grafanadb.asset.id  ASC;`);
	return response.rows as IAsset[];
};

export const getNumAssets = async (): Promise<number> => {
	const result = await readQuery(`SELECT COUNT(*) FROM grafanadb.asset;`);
	return parseInt(result.rows[0].count, 10);
};

export const getAssetsByGroupId = async (groupId: number): Promise<IAsset[]> => {
	// This function is used to update Group. For this reason it used pool instead of readPool.
	const response = await pool.query(
		`SELECT grafanadb.asset.id, grafanadb.group.org_id AS "orgId",
		grafanadb.asset.group_id AS "groupId", grafanadb.asset.asset_uid AS "assetUid",
		grafanadb.asset.description,
		grafanadb.asset.type_name AS "assetType",
		grafanadb.asset.asset_type_id AS "assetTypeId",
		grafanadb.asset.icon_svg_string AS "iconSvgString",
		grafanadb.asset.marker_svg_string AS "markerSvgString",
		grafanadb.asset.floor_id AS "floorId", grafanadb.asset.space_id AS "spaceId",
		grafanadb.asset.geolocation_mode AS "geolocationMode",
		grafanadb.asset.icon_radio AS "iconRadio",
		grafanadb.asset.icon_size_factor AS "iconSizeFactor",
		grafanadb.asset.context,
		graph_parent.parent_asset_id AS "parentAssetId",
		grafanadb.asset.nature,
		COALESCE(grafanadb.asset.geolocation[0], 0) AS longitude,
		COALESCE(grafanadb.asset.geolocation[1], 0) AS latitude, 
		grafanadb.asset.created, grafanadb.asset.updated
		FROM grafanadb.asset
		INNER JOIN grafanadb.group ON grafanadb.asset.group_id = grafanadb.group.id
		LEFT JOIN grafanadb.asset_graph_parent graph_parent ON graph_parent.asset_id = grafanadb.asset.id
		WHERE grafanadb.asset.group_id = $1
		ORDER BY grafanadb.asset.id  ASC;`,
		[groupId]
	);
	return response.rows as IAsset[];
};

export const getAssetsByGroupsIdArray = async (groupsIdArray: number[]): Promise<IAsset[]> => {
	const response = await readQuery(
		`SELECT grafanadb.asset.id, grafanadb.group.org_id AS "orgId",
		grafanadb.asset.group_id AS "groupId", grafanadb.asset.asset_uid AS "assetUid",
		grafanadb.asset.description,
		grafanadb.asset.type_name AS "assetType",
		grafanadb.asset.asset_type_id AS "assetTypeId",
		grafanadb.asset.icon_svg_string AS "iconSvgString",
		grafanadb.asset.marker_svg_string AS "markerSvgString",
		grafanadb.asset.floor_id AS "floorId", grafanadb.asset.space_id AS "spaceId",
		grafanadb.asset.geolocation_mode AS "geolocationMode",
		grafanadb.asset.icon_radio AS "iconRadio",
		grafanadb.asset.icon_size_factor AS "iconSizeFactor",
		grafanadb.asset.context,
		graph_parent.parent_asset_id AS "parentAssetId",
		grafanadb.asset.nature,
		COALESCE(grafanadb.asset.geolocation[0], 0) AS longitude,
		COALESCE(grafanadb.asset.geolocation[1], 0) AS latitude, 
		grafanadb.asset.created, grafanadb.asset.updated
		FROM grafanadb.asset
		INNER JOIN grafanadb.group ON grafanadb.asset.group_id = grafanadb.group.id
		LEFT JOIN grafanadb.asset_graph_parent graph_parent ON graph_parent.asset_id = grafanadb.asset.id
		WHERE grafanadb.asset.group_id = ANY($1::bigint[])
		ORDER BY grafanadb.asset.id  ASC`,
		[groupsIdArray]
	);
	return response.rows as IAsset[];
};

export const getNumAssetsByGroupsIdArray = async (groupsIdArray: number[]): Promise<number> => {
	const result = await readQuery(
		`SELECT COUNT(*) FROM grafanadb.asset
		WHERE grafanadb.asset.group_id = ANY($1::bigint[])`,
		[groupsIdArray]
	);
	return parseInt(result.rows[0].count, 10);
};

export const getAssetsByOrgId = async (orgId: number): Promise<IAsset[]> => {
	const response = await readQuery(
		`SELECT grafanadb.asset.id, grafanadb.group.org_id AS "orgId",
		grafanadb.asset.group_id AS "groupId", grafanadb.asset.asset_uid AS "assetUid",
		grafanadb.asset.description,
		grafanadb.asset.type_name AS "assetType",
		grafanadb.asset.asset_type_id AS "assetTypeId",
		grafanadb.asset.icon_svg_string AS "iconSvgString",
		grafanadb.asset.marker_svg_string AS "markerSvgString",
		grafanadb.asset.floor_id AS "floorId", grafanadb.asset.space_id AS "spaceId",
		grafanadb.asset.geolocation_mode AS "geolocationMode",
		grafanadb.asset.icon_radio AS "iconRadio",
		grafanadb.asset.icon_size_factor AS "iconSizeFactor",
		grafanadb.asset.context,
		graph_parent.parent_asset_id AS "parentAssetId",
		grafanadb.asset.nature,
		COALESCE(grafanadb.asset.geolocation[0], 0) AS longitude,
		COALESCE(grafanadb.asset.geolocation[1], 0) AS latitude, 
		grafanadb.asset.created, grafanadb.asset.updated
		FROM grafanadb.asset
		INNER JOIN grafanadb.group ON grafanadb.asset.group_id = grafanadb.group.id
		LEFT JOIN grafanadb.asset_graph_parent graph_parent ON graph_parent.asset_id = grafanadb.asset.id
		WHERE grafanadb.group.org_id = $1
		ORDER BY grafanadb.asset.id  ASC`,
		[orgId]
	);
	return response.rows as IAsset[];
};

export const createAssetTopic = async (
	assetId: number,
	topicId: number,
	topicRef: string,
	isDefault?: boolean
): Promise<IAssetTopic> => {
	const queryString = `INSERT INTO grafanadb.asset_topic (
		asset_id, topic_id, topic_ref)
		VALUES ($1, $2, $3)
	    RETURNING  asset_id AS "assetId", topic_id AS "topicId", 
		topic_ref AS "topicRef"`;
	const result = await pool.query(queryString, [assetId, topicId, topicRef]);

	if (!isDefault) {
		const context = {
			topicRef: result.rows[0].topicRef,
			topicId: result.rows[0].topicId,
		};
		await natsClient.jsPublish("asset_topic", "create", result.rows[0].assetId, context);
	}
	return result.rows[0] as IAssetTopic;
};

export const getAllAssetTopics = async (): Promise<IAssetTopic[]> => {
	const queryString = `SELECT asset_id AS "assetId",
						topic_id AS "topicId", topic_ref AS "topicRef"
						FROM grafanadb.asset_topic
						ORDER BY grafanadb.asset_topic.asset_id ASC,
						         grafanadb.asset_topic.topic_id ASC;`;
	const response = await readQuery(queryString);
	return response.rows as IAssetTopic[];
};

export const getAssetTopicsUsingAssetId = async (assetId: number): Promise<IAssetTopic[]> => {
	const queryString = `SELECT asset_id AS "assetId",
						topic_id AS "topicId", topic_ref AS "topicRef"
						FROM grafanadb.asset_topic
						WHERE grafanadb.asset_topic.asset_id = $1
						ORDER BY grafanadb.asset_topic.asset_id ASC,
						         grafanadb.asset_topic.topic_id ASC;`;
	const response = await readQuery(queryString, [assetId]);
	return response.rows as IAssetTopic[];
};

export const getAssetTopicsByGroupsIdArray = async (groupsIdArray: number[]): Promise<IAssetTopic[]> => {
	const queryString = `SELECT asset_id AS "assetId",
						topic_id AS "topicId", topic_ref AS "topicRef"
						FROM grafanadb.asset_topic
						INNER JOIN grafanadb.asset ON grafanadb.asset.id = grafanadb.asset_topic.asset_id
						WHERE grafanadb.asset.group_id = ANY($1::bigint[])
						ORDER BY grafanadb.asset_topic.asset_id ASC,
						         grafanadb.asset_topic.topic_id ASC;`;
	const response = await readQuery(queryString, [groupsIdArray]);
	return response.rows as IAssetTopic[];
};

export const getAssetTopicsByAssetId = async (assetId: number): Promise<IAssetTopic[]> => {
	const queryString = `SELECT asset_id AS "assetId",
						topic_id AS "topicId", topic_ref AS "topicRef"
						FROM grafanadb.asset_topic
						WHERE grafanadb.asset_topic.asset_id = $1
						ORDER BY grafanadb.asset_topic.asset_id ASC,
						         grafanadb.asset_topic.topic_id ASC;`;
	const response = await readQuery(queryString, [assetId]);
	return response.rows as IAssetTopic[];
};

export const getAssetTopicByAssetIdAndTopicRef = async (assetId: number, topicRef: string): Promise<IAssetTopic> => {
	const queryString = `SELECT asset_id AS "assetId",
						topic_id AS "topicId", topic_ref AS "topicRef"
						FROM grafanadb.asset_topic
						WHERE grafanadb.asset_topic.asset_id = $1 AND
						grafanadb.asset_topic.topic_ref =$2
						ORDER BY grafanadb.asset_topic.asset_id ASC,
						         grafanadb.asset_topic.topic_id ASC;`;
	const response = await readQuery(queryString, [assetId, topicRef]);
	return response.rows[0] as IAssetTopic;
};

export const deleteAssetTopics = async (assetId: number): Promise<void> => {
	const queryString = `DELETE FROM grafanadb.topic USING grafanadb.asset_topic
						WHERE grafanadb.asset_topic.topic_id = grafanadb.topic.id AND
						grafanadb.asset_topic.asset_id = $1;`;
	await pool.query(queryString, [assetId]);
};

export const getAssetTopicsInfoFromByDTIdsArray = async (
	digitalTwinIdsArray: number[]
): Promise<IMqttDigitalTwinTopicInfo[]> => {
	const response = await readQuery(
		`SELECT grafanadb.digital_twin.digital_twin_uid AS "digitalTwinUid",
		grafanadb.asset_topic.topic_id AS "topicId", 
		grafanadb.topic.topic_type AS "topicType",
		grafanadb.asset_topic.topic_ref AS "topicRef",
		grafanadb.group.group_uid AS "groupHash",
		grafanadb.topic.topic_uid AS "topicHash"
		FROM grafanadb.asset_topic
		INNER JOIN grafanadb.digital_twin ON grafanadb.digital_twin.asset_id = grafanadb.asset_topic.asset_id
		INNER JOIN grafanadb.topic ON grafanadb.topic.id = grafanadb.asset_topic.topic_id
		INNER JOIN grafanadb.group ON grafanadb.topic.group_id = grafanadb.group.id
		WHERE grafanadb.digital_twin.id = ANY($1::bigint[])
		ORDER BY grafanadb.asset_topic.topic_id ASC;`,
		[digitalTwinIdsArray]
	);

	return response.rows as IMqttDigitalTwinTopicInfo[];
};

export const getAssetTopicsByDigitalTwinId = async (digitalTwinId: number): Promise<IDigitalTwinTopic[]> => {
	const queryString = `SELECT grafanadb.digital_twin.id AS "digitalTwinId",
						grafanadb.asset_topic.topic_id AS "topicId", 
						grafanadb.asset_topic.topic_ref AS "topicRef"
						FROM grafanadb.asset_topic
						INNER JOIN grafanadb.digital_twin ON grafanadb.digital_twin.asset_id = grafanadb.asset_topic.asset_id
						WHERE grafanadb.digital_twin.id = $1
						ORDER BY grafanadb.digital_twin.id ASC,
						grafanadb.asset_topic.topic_id ASC;`;
	const response = await readQuery(queryString, [digitalTwinId]);
	return response.rows as IDigitalTwinTopic[];
};

// the sensor types that give a position: a conceptual asset has none (docs/grafo_assets.md §18)
export const GEOLOCATION_SENSOR_TYPES = ["Mobile geolocation", "Geolocation"];

// The geolocation sensors of some assets: "sensor_1 of Taxi 01"
export const geolocationSensorsOfAssets = async (assetIds: number[]): Promise<string[]> => {
	if (assetIds.length === 0) return [];
	const result = await pool.query<{ sensorRef: string; description: string }>(
		`SELECT s.sensor_ref AS "sensorRef", a.description
		FROM grafanadb.sensor s
		JOIN grafanadb.asset a ON a.id = s.asset_id
		WHERE s.asset_id = ANY($1::bigint[]) AND s.type_name = ANY($2::text[])
		ORDER BY a.description, s.sensor_ref`,
		[assetIds, GEOLOCATION_SENSOR_TYPES]
	);
	return result.rows.map((row) => `${row.sensorRef} of ${row.description}`);
};

// Why a sensor of a type cannot be on an asset: a conceptual asset (and its subassets, of its nature) has no position,
// so no geolocation sensors (docs/grafo_assets.md §18). "" when it can.
export const conceptualAssetSensorProblem = async (assetId: number, sensorTypeId: unknown): Promise<string> => {
	const result = await pool.query<{ nature: string; type: string | null }>(
		`SELECT a.nature, st.type FROM grafanadb.asset a
		LEFT JOIN grafanadb.sensor_type st ON st.id = $2
		WHERE a.id = $1`,
		[assetId, Number(sensorTypeId) || 0]
	);
	const row = result.rows[0];
	if (!row || row.nature !== "conceptual" || !GEOLOCATION_SENSOR_TYPES.includes(row.type ?? "")) return "";
	return `A conceptual asset has no position: it cannot have a sensor of type "${row.type}"`;
};

// The subassets of a root follow its nature: a conceptual one loses its position, a physical one starts at its root's
export const setNatureOfSubassets = async (
	groupId: number,
	subassetIds: number[],
	nature: "physical" | "conceptual",
	longitude: number,
	latitude: number
): Promise<void> => {
	if (subassetIds.length === 0) return;
	await pool.query(
		`UPDATE grafanadb.asset SET nature = $2, geolocation = $3, updated = NOW() WHERE id = ANY($1::bigint[])`,
		[subassetIds, nature, nature === "conceptual" ? null : `(${longitude},${latitude})`]
	);
	for (const id of subassetIds) await announceAssetToPipelines("update", { id, groupId } as IAsset);
};

export const updateGroupAssetsLocation = async (geoJsonDataString: string, group: IGroup): Promise<void> => {
	// the conceptual assets have no position
	const groupAssets = (await getAssetsByGroupId(group.id)).filter((asset) => asset.nature !== "conceptual");
	if (groupAssets.length !== 0) {
		const geojsonObj = JSON.parse(geoJsonDataString);
		const geoPolygon = polygon(geojsonObj.features[0].geometry.coordinates);
		const center = pointOnFeature(geoPolygon);
		const centerGroupAreaLongitude = center.geometry.coordinates[0];
		const centerGroupAreaLatitude = center.geometry.coordinates[1];
		const ptCenterGroupArea = point([centerGroupAreaLongitude, centerGroupAreaLatitude]);
		let interAssetDistance = 0.0;
		for (const asset of groupAssets) {
			if (0.0025 * asset.iconRadio > interAssetDistance) {
				interAssetDistance = 0.0025 * asset.iconRadio;
			}
		}
		const pt = rhumbDestination(ptCenterGroupArea, 0.5 * interAssetDistance, 180);
		const totalLongitude = (groupAssets.length - 1) * interAssetDistance;
		const assetsLocationQueries = [];

		for (let i = 0; i < groupAssets.length; i++) {
			let bearing: number;
			const distance = -totalLongitude * 0.5 + i * interAssetDistance;
			if (distance > 0) bearing = -90;
			else bearing = 90;
			const positionCoords = rhumbDestination(pt, Math.abs(distance), bearing);
			const assetLongitude = positionCoords.geometry.coordinates[0];
			const assetLatitude = positionCoords.geometry.coordinates[1];
			const assetId = groupAssets[i].id;
			const query = pool.query(`UPDATE grafanadb.asset SET geolocation = $1, updated = NOW() WHERE id = $2;`, [
				`(${assetLongitude},${assetLatitude})`,
				assetId,
			]);
			assetsLocationQueries.push(query);
		}
		await Promise.all(assetsLocationQueries);
	}
};
