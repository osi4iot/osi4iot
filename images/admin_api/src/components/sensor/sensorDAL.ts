import pool, { readQuery } from "../../config/dbconfig";
import CreateSensorDto from "./sensor.dto";
import ISensor from "./sensor.interface";
import ISensorState from "./sensorState.interface";
import natsClient from "../../config/natsConfig";
import { sensorMeasurementsString } from "../../utils/measurements/measurements";
import { refreshTopicsMessageSchema, topicIdsOfSensors } from "../topic/messageSchema";
import { CUSTOM_TYPE } from "../../utils/svgIcon";
import { measuresPositionSql } from "../../utils/sensorLook";

export const insertSensor = async (sensorData: Partial<ISensor>): Promise<ISensor> => {
	const queryString = `INSERT INTO platform.sensor (asset_id,
		sensor_uid, sensor_ref, topic_id, description,
		measurements, type_name, icon_svg_file_name, icon_svg_string, created, updated)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
		RETURNING  id, asset_id AS "assetId", sensor_uid AS "sensorUid",
		sensor_ref AS "sensorRef", 
		topic_id AS "topicId", description,
		measurements,
		created, updated`;

	const result = await pool.query(queryString, [
		sensorData.assetId,
		sensorData.sensorUid,
		sensorData.sensorRef,
		sensorData.topicId,
		sensorData.description,
		sensorMeasurementsString(sensorData),
		sensorData.sensorType || CUSTOM_TYPE,
		sensorData.iconSvgFileName ?? null,
		sensorData.iconSvgString ?? null,
	]);
	await refreshTopicsMessageSchema([sensorData.topicId]);
	return result.rows[0] as ISensor;
};

export const updateSensorByPropName = async (
	propName: string,
	propValue: string | number,
	sensor: ISensor,
	// what changes in its look; null: nothing
	look: { iconSvgString?: string; iconSvgFileName?: string } | null = null
): Promise<void> => {
	const previousTopicIds = await topicIdsOfSensors(`platform.sensor.${propName} = $1`, [propValue]);
	const query = `UPDATE platform.sensor SET description = $1,
				topic_id = $2, measurements = $3,
				icon_svg_string = COALESCE($5, icon_svg_string),
				icon_svg_file_name = COALESCE($6, icon_svg_file_name), updated = NOW()
				WHERE platform.sensor.${propName} = $4;`;
	await pool.query(query, [
		sensor.description,
		sensor.topicId,
		sensorMeasurementsString(sensor),
		propValue,
		look?.iconSvgString ?? null,
		look?.iconSvgFileName ?? null,
	]);
	await refreshTopicsMessageSchema([...previousTopicIds, sensor.topicId]);
};

export const deleteSensorByPropName = async (propName: string, propValue: string | number): Promise<void> => {
	const result = await pool.query<{ id: number; topicId: number; groupId: number }>(
		`DELETE FROM platform.sensor WHERE ${propName} = $1
		RETURNING id, topic_id AS "topicId",
		(SELECT platform.asset.group_id FROM platform.asset WHERE platform.asset.id = platform.sensor.asset_id) AS "groupId"`,
		[propValue]
	);
	await refreshTopicsMessageSchema(result.rows.map((row) => row.topicId));
	for (const row of result.rows) {
		const context = {
			groupId: row.groupId,
		};
		await natsClient.jsPublish("sensor", "delete", row.id, context);
	}
};

export const createNewSensor = async (
	assetId: number,
	sensorData: Partial<CreateSensorDto>,
	sensorUid: string
): Promise<ISensor> => {
	const sensorInput: Partial<ISensor> = { ...sensorData, assetId, sensorUid };
	const newSensor = await insertSensor(sensorInput);
	return newSensor;
};

export const getSensorByPropName = async (propName: string, propValue: string | number): Promise<ISensor> => {
	const response = await readQuery(
		`SELECT platform.sensor.id, 
		platform.group.org_id AS "orgId",
		platform.group.id AS "groupId", 
		platform.group.group_uid AS "groupUid", 
		platform.sensor.asset_id AS "assetId",
		platform.asset.asset_uid AS "assetUid",
		platform.sensor.sensor_uid AS "sensorUid",
		platform.sensor.sensor_ref AS "sensorRef",
		platform.sensor.type_name AS "sensorType",
		platform.sensor.icon_svg_string AS "iconSvgString",
		platform.sensor.topic_id AS "topicId",
		platform.topic.topic_uid AS "topicUid",
		platform.asset_topic.topic_ref AS "topicRef",
		platform.sensor.description,
		platform.sensor.measurements,
		platform.sensor.created, platform.sensor.updated
		FROM platform.sensor
		INNER JOIN platform.asset ON platform.sensor.asset_id = platform.asset.id
		INNER JOIN platform.group ON platform.asset.group_id = platform.group.id
		INNER JOIN platform.topic ON platform.topic.id = platform.sensor.topic_id
		INNER JOIN platform.asset_topic ON platform.topic.id = platform.asset_topic.topic_id
		WHERE platform.sensor.${propName} = $1`,
		[propValue]
	);
	return response.rows[0] as ISensor;
};

export const getAllSensors = async (): Promise<ISensor[]> => {
	const response = await readQuery(
		`SELECT platform.sensor.id, 
		platform.group.org_id AS "orgId",
		platform.group.id AS "groupId", 
		platform.group.group_uid AS "groupUid",
		platform.sensor.asset_id AS "assetId",
		platform.asset.asset_uid AS "assetUid",
		platform.sensor.sensor_uid AS "sensorUid",
		platform.sensor.sensor_ref AS "sensorRef",
		platform.sensor.type_name AS "sensorType",
		platform.sensor.icon_svg_string AS "iconSvgString",
		platform.sensor.topic_id AS "topicId",
		platform.topic.topic_uid AS "topicUid",
		platform.asset_topic.topic_ref AS "topicRef",
		platform.sensor.description,
		platform.sensor.measurements,
		platform.sensor.created, platform.sensor.updated
		FROM platform.sensor
		INNER JOIN platform.asset ON platform.sensor.asset_id = platform.asset.id
		INNER JOIN platform.group ON platform.asset.group_id = platform.group.id
		INNER JOIN platform.topic ON platform.topic.id = platform.sensor.topic_id
		INNER JOIN platform.asset_topic ON platform.topic.id = platform.asset_topic.topic_id
		ORDER BY platform.sensor.asset_id ASC,
		platform.sensor.sensor_ref ASC;`
	);
	return response.rows as ISensor[];
};

export const getNumSensors = async (): Promise<number> => {
	const result = await readQuery(`SELECT COUNT(*) FROM platform.sensor;`);
	return parseInt(result.rows[0].count, 10);
};

export const getSensorsByGroupId = async (groupId: number): Promise<ISensor[]> => {
	const response = await readQuery(
		`SELECT platform.sensor.id, 
		platform.group.org_id AS "orgId",
		platform.group.id AS "groupId",
		platform.group.group_uid AS "groupUid",
		platform.sensor.asset_id AS "assetId",
		platform.asset.asset_uid AS "assetUid",
		platform.sensor.sensor_uid AS "sensorUid",
		platform.sensor.sensor_ref AS "sensorRef",
		platform.sensor.type_name AS "sensorType",
		platform.sensor.icon_svg_string AS "iconSvgString",
		platform.sensor.topic_id AS "topicId",
		platform.topic.topic_uid AS "topicUid",
		platform.asset_topic.topic_ref AS "topicRef",
		platform.sensor.description,
		platform.sensor.measurements,
		platform.sensor.created, platform.sensor.updated
		FROM platform.sensor
		INNER JOIN platform.asset ON platform.sensor.asset_id = platform.asset.id
		INNER JOIN platform.group ON platform.asset.group_id = platform.group.id
		INNER JOIN platform.topic ON platform.topic.id = platform.sensor.topic_id
		INNER JOIN platform.asset_topic ON platform.topic.id = platform.asset_topic.topic_id
		WHERE platform.asset.group_id = $1
		ORDER BY platform.sensor.asset_id ASC,
		platform.sensor.sensor_ref ASC;`,
		[groupId]
	);
	return response.rows as ISensor[];
};

export const getSensorsByAssetId = async (assetId: number): Promise<ISensor[]> => {
	const response = await readQuery(
		`SELECT platform.sensor.id, 
		platform.group.org_id AS "orgId",
		platform.group.id AS "groupId",
		platform.group.group_uid AS "groupUid",
		platform.sensor.asset_id AS "assetId",
		platform.asset.asset_uid AS "assetUid",
		platform.sensor.sensor_uid AS "sensorUid",
		platform.sensor.sensor_ref AS "sensorRef",
		platform.sensor.type_name AS "sensorType",
		platform.sensor.icon_svg_string AS "iconSvgString",
		platform.sensor.topic_id AS "topicId",
		platform.topic.topic_uid AS "topicUid",
		platform.asset_topic.topic_ref AS "topicRef",
		platform.sensor.description,
		platform.sensor.measurements,
		platform.sensor.created, platform.sensor.updated
		FROM platform.sensor
		INNER JOIN platform.asset ON platform.sensor.asset_id = platform.asset.id
		INNER JOIN platform.group ON platform.asset.group_id = platform.group.id
		INNER JOIN platform.topic ON platform.topic.id = platform.sensor.topic_id
		INNER JOIN platform.asset_topic ON platform.topic.id = platform.asset_topic.topic_id
		WHERE platform.asset.id = $1
		ORDER BY platform.sensor.asset_id ASC,
		platform.sensor.sensor_ref ASC;`,
		[assetId]
	);
	return response.rows as ISensor[];
};

export const getSensorsByGroupsIdArray = async (groupsIdArray: number[]): Promise<ISensor[]> => {
	const response = await readQuery(
		`SELECT platform.sensor.id, 
		platform.group.org_id AS "orgId",
		platform.group.id AS "groupId",
		platform.group.group_uid AS "groupUid", 
		platform.sensor.asset_id AS "assetId",
		platform.asset.asset_uid AS "assetUid",
		platform.sensor.sensor_uid AS "sensorUid",
		platform.sensor.sensor_ref AS "sensorRef",
		platform.sensor.type_name AS "sensorType",
		platform.sensor.icon_svg_string AS "iconSvgString",
		platform.sensor.topic_id AS "topicId",
		platform.topic.topic_uid AS "topicUid",
		platform.asset_topic.topic_ref AS "topicRef",
		platform.sensor.description,
		platform.sensor.measurements,
		platform.sensor.created, platform.sensor.updated
		FROM platform.sensor
		INNER JOIN platform.asset ON platform.sensor.asset_id = platform.asset.id
		INNER JOIN platform.group ON platform.asset.group_id = platform.group.id
		INNER JOIN platform.topic ON platform.topic.id = platform.sensor.topic_id
		INNER JOIN platform.asset_topic ON platform.topic.id = platform.asset_topic.topic_id
		WHERE platform.asset.group_id = ANY($1::bigint[])
		ORDER BY platform.sensor.asset_id ASC,
		platform.sensor.sensor_ref ASC;`,
		[groupsIdArray]
	);
	return response.rows as ISensor[];
};

export const getSensorsByOrgId = async (orgId: number): Promise<ISensor[]> => {
	const response = await readQuery(
		`SELECT platform.sensor.id, 
		platform.group.org_id AS "orgId",
		platform.group.id AS "groupId",
		platform.group.group_uid AS "groupUid",
		platform.sensor.asset_id AS "assetId",
		platform.asset.asset_uid AS "assetUid",
		platform.sensor.sensor_uid AS "sensorUid",
		platform.sensor.sensor_ref AS "sensorRef",
		platform.sensor.type_name AS "sensorType",
		platform.sensor.icon_svg_string AS "iconSvgString",
		platform.sensor.topic_id AS "topicId",
		platform.topic.topic_uid AS "topicUid",
		platform.asset_topic.topic_ref AS "topicRef",
		platform.sensor.description,
		platform.sensor.measurements,
		platform.sensor.created, platform.sensor.updated
		FROM platform.sensor
		INNER JOIN platform.asset ON platform.sensor.asset_id = platform.asset.id
		INNER JOIN platform.group ON platform.asset.group_id = platform.group.id
		INNER JOIN platform.topic ON platform.topic.id = platform.sensor.topic_id
		INNER JOIN platform.asset_topic ON platform.topic.id = platform.asset_topic.topic_id
		WHERE platform.group.org_id = $1
		ORDER BY platform.sensor.asset_id ASC,
		platform.sensor.sensor_ref ASC;`,
		[orgId]
	);
	return response.rows as ISensor[];
};

export const getAllGeolocationSensors = async (): Promise<ISensor[]> => {
	const response = await readQuery(
		`SELECT platform.sensor.id, 
		platform.group.org_id AS "orgId",
		platform.group.id AS "groupId",
		platform.group.group_uid AS "groupUid",
		platform.sensor.asset_id AS "assetId",
		platform.asset.asset_uid AS "assetUid",
		platform.sensor.sensor_uid AS "sensorUid",
		platform.sensor.sensor_ref AS "sensorRef",
		platform.sensor.type_name AS "sensorType",
		platform.sensor.icon_svg_string AS "iconSvgString",
		platform.sensor.topic_id AS "topicId",
		platform.topic.topic_uid AS "topicUid",
		platform.topic.topic_type AS "topicType",
		platform.asset_topic.topic_ref AS "topicRef",
		platform.sensor.description,
		platform.sensor.measurements,
		platform.sensor.created, platform.sensor.updated
		FROM platform.sensor
		INNER JOIN platform.asset ON platform.sensor.asset_id = platform.asset.id
		INNER JOIN platform.group ON platform.asset.group_id = platform.group.id
		INNER JOIN platform.topic ON platform.topic.id = platform.sensor.topic_id
		INNER JOIN platform.asset_topic ON platform.topic.id = platform.asset_topic.topic_id
		WHERE platform.asset.geolocation_mode = $1 AND 
		${measuresPositionSql("platform.sensor")}
		ORDER BY platform.sensor.asset_id ASC,
		platform.sensor.sensor_ref ASC;`,
		["dynamic"]
	);
	return response.rows as ISensor[];
};

export const getGeolocationSensorsByGroupsIdArray = async (groupsIdArray: number[]): Promise<ISensor[]> => {
	const response = await readQuery(
		`SELECT platform.sensor.id, 
		platform.group.org_id AS "orgId",
		platform.group.id AS "groupId",
		platform.group.group_uid AS "groupUid",
		platform.sensor.asset_id AS "assetId",
		platform.asset.asset_uid AS "assetUid",
		platform.sensor.sensor_uid AS "sensorUid",
		platform.sensor.sensor_ref AS "sensorRef",
		platform.sensor.type_name AS "sensorType",
		platform.sensor.icon_svg_string AS "iconSvgString",
		platform.sensor.topic_id AS "topicId",
		platform.topic.topic_uid AS "topicUid",
		platform.topic.topic_type AS "topicType",
		platform.asset_topic.topic_ref AS "topicRef",
		platform.sensor.description,
		platform.sensor.measurements,
		platform.sensor.created, platform.sensor.updated
		FROM platform.sensor
		INNER JOIN platform.asset ON platform.sensor.asset_id = platform.asset.id
		INNER JOIN platform.group ON platform.asset.group_id = platform.group.id
		INNER JOIN platform.topic ON platform.topic.id = platform.sensor.topic_id
		INNER JOIN platform.asset_topic ON platform.topic.id = platform.asset_topic.topic_id
		WHERE platform.asset.group_id = ANY($1::bigint[]) AND
		platform.asset.geolocation_mode = $2 AND 
		${measuresPositionSql("platform.sensor")}
		ORDER BY platform.sensor.asset_id ASC,
		platform.sensor.sensor_ref ASC;`,
		[groupsIdArray, "dynamic"]
	);
	return response.rows as ISensor[];
};

// The geolocation sensors of some assets (the subassets of an asset: asset graph)
export const getGeolocationSensorsOfAssets = async (assetIds: number[]): Promise<ISensor[]> => {
	const response = await readQuery(
		`SELECT platform.sensor.id, 
		platform.group.org_id AS "orgId",
		platform.group.id AS "groupId",
		platform.group.group_uid AS "groupUid",
		platform.sensor.asset_id AS "assetId",
		platform.asset.asset_uid AS "assetUid",
		platform.sensor.sensor_uid AS "sensorUid",
		platform.sensor.sensor_ref AS "sensorRef",
		platform.sensor.type_name AS "sensorType",
		platform.sensor.icon_svg_string AS "iconSvgString",
		platform.sensor.topic_id AS "topicId",
		platform.topic.topic_uid AS "topicUid",
		platform.topic.topic_type AS "topicType",
		platform.asset_topic.topic_ref AS "topicRef",
		platform.sensor.description,
		platform.sensor.measurements,
		platform.sensor.created, platform.sensor.updated
		FROM platform.sensor
		INNER JOIN platform.asset ON platform.sensor.asset_id = platform.asset.id
		INNER JOIN platform.group ON platform.asset.group_id = platform.group.id
		INNER JOIN platform.topic ON platform.topic.id = platform.sensor.topic_id
		INNER JOIN platform.asset_topic ON platform.topic.id = platform.asset_topic.topic_id
		WHERE platform.asset.id = ANY($1::bigint[]) AND
		platform.asset.geolocation_mode = $2 AND 
		${measuresPositionSql("platform.sensor")}
		ORDER BY platform.sensor.asset_id ASC,
		platform.sensor.sensor_ref ASC;`,
		[assetIds, "dynamic"]
	);
	return response.rows as ISensor[];
};

export const getNumSensorsByGroupsIdArray = async (groupsIdArray: number[]): Promise<number> => {
	const result = await readQuery(
		`SELECT COUNT(*) FROM platform.sensor
		INNER JOIN platform.asset ON platform.sensor.asset_id = platform.asset.id
		WHERE platform.asset.group_id = ANY($1::bigint[])`,
		[groupsIdArray]
	);
	return parseInt(result.rows[0].count, 10);
};

export const getStateOfAllSensors = async (): Promise<ISensorState[]> => {
	const response = await readQuery(
		`SELECT platform.sensor.id AS "sensorId", platform.group.org_id AS "orgId",
		platform.group.id AS "groupId", platform.sensor.asset_id AS "assetId",
		NULL::text AS state
		FROM platform.sensor
		INNER JOIN platform.asset ON platform.sensor.asset_id = platform.asset.id
		INNER JOIN platform.group ON platform.asset.group_id = platform.group.id
		ORDER BY platform.group.org_id ASC,
				platform.asset.group_id ASC,
				platform.sensor.id ASC;`
	);
	return response.rows as ISensorState[];
};

export const getStateOfSensorsByGroupsIdArray = async (groupsIdArray: number[]): Promise<ISensorState[]> => {
	const response = await readQuery(
		`SELECT platform.sensor.id AS "sensorId", platform.group.org_id AS "orgId",
		platform.group.id AS "groupId", platform.sensor.asset_id AS "assetId",
		NULL::text AS state
		FROM platform.sensor
		INNER JOIN platform.asset ON platform.sensor.asset_id = platform.asset.id
		INNER JOIN platform.group ON platform.asset.group_id = platform.group.id
		WHERE platform.asset.group_id = ANY($1::bigint[])
		ORDER BY platform.group.org_id ASC,
		platform.asset.group_id ASC,
		platform.sensor.id ASC;`,
		[groupsIdArray]
	);
	return response.rows as ISensorState[];
};