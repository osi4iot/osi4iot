import type { Id } from "../../types/id";
import pool, { readQuery } from "../../config/dbconfig";
import natsClient from "../../config/natsConfig";
import { IBucketFileInfoList } from "../digitalTwin/digitalTwinDAL";
import IGroup from "../group/interfaces/Group.interface";
import CreateMLModelDto from "./ml_model.dto";
import IMLModel from "./ml_model.interface";

export const insertMLModel = async (mlModelData: IMLModel): Promise<IMLModel> => {
	const result = await pool.query(
		`INSERT INTO platform.ml_model(group_id, ml_model_uid,
		description, created, updated)
		VALUES ($1, $2, $3, NOW(), NOW())
		RETURNING  id, group_id AS "groupId", ml_model_uid AS "mlModelUid",
		description, created, updated`,
		[mlModelData.groupId, mlModelData.mlModelUid, mlModelData.description]
	);
	const context = {
		groupId: mlModelData.groupId,
	};
	await natsClient.jsPublish("ml_model", "create", result.rows[0].id, context);
	return result.rows[0] as IMLModel;
};

export const updateMLModelByProp = async (
	propName: string,
	propValue: string | number,
	mlModel: IMLModel
): Promise<void> => {
	const query = `UPDATE platform.ml_model SET description = $1, updated = NOW()
				WHERE platform.ml_model.${propName} = $2;`;
	await pool.query(query, [mlModel.description, propValue]);
	const context = {
		groupId: mlModel.groupId,
	};
	await natsClient.jsPublish("ml_model", "update", mlModel.id, context);
};

export const deleteMLModelByProp = async (propName: string, propValue: string | number): Promise<void> => {
	const result = await pool.query(`DELETE FROM platform.ml_model WHERE ${propName} = $1 RETURNING *`, [propValue]);
	await natsClient.jsPublish("ml_model", "delete", result.rows[0].id);
};

export const createMLModel = async (group: IGroup, mlModelInput: CreateMLModelDto): Promise<IMLModel> => {
	const groupId = group.id;
	const mlModelUpdated: IMLModel = { ...mlModelInput, groupId };
	const newMlModel = await insertMLModel(mlModelUpdated);
	return newMlModel;
};

export const getMLModelByProp = async (propName: string, propValue: string | number): Promise<IMLModel> => {
	const response = await readQuery(
		`SELECT platform.ml_model.id, platform.group.org_id AS "orgId",
		platform.ml_model.group_id AS "groupId", platform.ml_model.description,
		platform.ml_model.ml_model_uid AS "mlModelUid",
		platform.ml_model.created, platform.ml_model.updated
		FROM platform.ml_model
		INNER JOIN platform.group ON platform.ml_model.group_id = platform.group.id
		WHERE platform.ml_model.${propName} = $1`,
		[propValue]
	);
	return response.rows[0] as IMLModel;
};

export const getAllMLModels = async (): Promise<IMLModel[]> => {
	const response = await readQuery(
		`SELECT platform.ml_model.id, platform.group.org_id AS "orgId",
		platform.ml_model.group_id AS "groupId", platform.ml_model.description,
		platform.ml_model.ml_model_uid AS "mlModelUid",
		platform.ml_model.created, platform.ml_model.updated
		FROM platform.ml_model
		INNER JOIN platform.group ON platform.ml_model.group_id = platform.group.id
		WHERE platform.ml_model.id IS NOT NULL
		ORDER BY platform.ml_model.id  ASC;`);
	return response.rows as IMLModel[];
};

export const getNumMLModels = async (): Promise<number> => {
	const result = await readQuery(`SELECT COUNT(*) FROM platform.ml_model;`);
	return parseInt(result.rows[0].count, 10);
};

export const getMLModelsByGroupId = async (groupId: Id): Promise<IMLModel[]> => {
	const response = await readQuery(
		`SELECT platform.ml_model.id, platform.group.org_id AS "orgId",
		platform.ml_model.group_id AS "groupId", platform.ml_model.description,
		platform.ml_model.ml_model_uid AS "mlModelUid",
		platform.ml_model.created, platform.ml_model.updated
		FROM platform.ml_model
		INNER JOIN platform.group ON platform.ml_model.group_id = platform.group.id
		WHERE platform.ml_model.group_id = $1
		ORDER BY platform.ml_model.id  ASC`,
		[groupId]
	);
	return response.rows as IMLModel[];
};

export const getMLModelsByGroupsIdArray = async (groupsIdArray: Id[]): Promise<IMLModel[]> => {
	const response = await readQuery(
		`SELECT platform.ml_model.id, platform.group.org_id AS "orgId",
		platform.ml_model.group_id AS "groupId", platform.ml_model.description,
		platform.ml_model.ml_model_uid AS "mlModelUid",
		platform.ml_model.created, platform.ml_model.updated
		FROM platform.ml_model
		INNER JOIN platform.group ON platform.ml_model.group_id = platform.group.id
		WHERE platform.ml_model.group_id = ANY($1::uuid[])
		ORDER BY platform.ml_model.id  ASC`,
		[groupsIdArray]
	);
	return response.rows as IMLModel[];
};

export const getNumMLModelsByGroupsIdArray = async (groupsIdArray: Id[]): Promise<number> => {
	const result = await readQuery(
		`SELECT COUNT(*) FROM platform.ml_model
		INNER JOIN platform.group ON platform.ml_model.group_id = platform.group.id
		WHERE platform.ml_model.group_id = ANY($1::uuid[])`,
		[groupsIdArray]
	);
	return parseInt(result.rows[0].count, 10);
};

export const getMLModelsByOrgId = async (orgId: Id): Promise<IMLModel[]> => {
	const response = await readQuery(
		`SELECT platform.ml_model.id, platform.group.org_id AS "orgId",
		platform.ml_model.group_id AS "groupId", platform.ml_model.description,
		platform.ml_model.ml_model_uid AS "mlModelUid",
		platform.ml_model.created, platform.ml_model.updated
		FROM platform.ml_model
		INNER JOIN platform.group ON platform.ml_model.group_id = platform.group.id
		WHERE platform.group.org_id = $1
		ORDER BY platform.ml_model.id  ASC`,
		[orgId]
	);
	return response.rows as IMLModel[];
};

export interface IBucketMlModelFileInfoList {
	mlModelId: Id;
	fileInfoList: IBucketFileInfoList[];
}
