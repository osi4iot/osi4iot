import type { Id } from "../../types/id";
import pool, { readQuery } from "../../config/dbconfig";
import CreateBuildingDto from "./building.dto";
import IBuiliding from "./building.interface";
import CreateFloorDto from "./floor.dto";
import IFloor from "./floor.interface";

export const createBuilding = async (buildingInput: CreateBuildingDto): Promise<IBuiliding> => {
	const result = await pool.query(`INSERT INTO platform.building (name, kind, geodata,
		outer_bounds, address, city, zip_code, state, country,
		geolocation, building_file_name, building_file_last_modif_date, account_id)
        VALUES ($1, $12, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
		COALESCE($13, (SELECT id FROM platform.account ORDER BY id LIMIT 1)))
        RETURNING  id, account_id AS "accountId", name, kind, geodata AS "geoJsonData", outer_bounds AS "outerBounds",
        geolocation[0] AS longitude, geolocation[1] AS latitude,
        building_file_name AS "buildingFileName",
		building_file_last_modif_date AS "buildingFileLastModifDate",
        created, updated`,
	[
		buildingInput.name,
		buildingInput.geoJsonData,
		buildingInput.outerBounds,
		buildingInput.address,
		buildingInput.city,
		buildingInput.zipCode,
		buildingInput.state,
		buildingInput.country,
		`(${buildingInput.longitude},${buildingInput.latitude})`,
		buildingInput.buildingFileName,
		buildingInput.buildingFileLastModifDate,
		buildingInput.kind ?? "building",
		buildingInput.accountId ?? null
	]);
	return result.rows[0] as IBuiliding;
};

export const getBuildingByProp = async (propName: string, propValue: (string | number)): Promise<IBuiliding> => {
	const response = await readQuery(`
		SELECT id, account_id AS "accountId", name, kind, geodata AS "geoJsonData",
		outer_bounds[1:2][1:2] AS "outerBounds",
		geolocation[0] AS longitude, geolocation[1] AS latitude,
		address, city, zip_code AS "zipCode", state, country,
		building_file_name AS "buildingFileName",
		building_file_last_modif_date AS "buildingFileLastModifDate",
		AGE(NOW(), created) AS "createdAtAge",
		AGE(NOW(), updated) AS "updatedAtAge"
		FROM platform.building
		WHERE platform.building.${propName} = $1`, [propValue]);
	return response.rows[0] as IBuiliding;
};

export const getBuildingByOrgId = async (orgId: Id): Promise<IBuiliding> => {
	const response = await readQuery(`
		SELECT platform.building.id, platform.building.name, platform.building.kind,
		platform.building.geodata AS "geoJsonData",
		platform.building.outer_bounds[1:2][1:2] AS "outerBounds",
		platform.building.geolocation[0] AS longitude,
		platform.building.geolocation[1] AS latitude,
		address, city, zip_code AS "zipCode", state, country,
		platform.building.building_file_name AS "buildingFileName",
		platform.building.building_file_last_modif_date AS "buildingFileLastModifDate",
		AGE(NOW(), platform.building.created) AS "createdAtAge",
		AGE(NOW(), platform.building.updated) AS "updatedAtAge"
		FROM platform.building
		INNER JOIN platform.org ON platform.building.id = platform.org.building_id
		WHERE platform.org.id = $1`, [orgId]);
	return response.rows[0] as IBuiliding;
};

// (the names of the sites are of their account)
export const existsBuildingWithName = async (name: string, accountId: Id, exceptId: Id | null = null): Promise<boolean> => {
	const result = await pool.query(`SELECT 1 FROM platform.building WHERE name = $1 AND account_id = $2 AND ($3::uuid IS NULL OR id <> $3)`, [name, accountId, exceptId]);
	return result.rows.length !== 0;
};

export const getFloorByBuildingIdAndFloorNumber = async (buildingId: Id, floorNumber: number): Promise<IFloor> => {
	const response = await readQuery(`
		SELECT platform.floor.id, platform.floor.building_id AS "buildingId",
		platform.building.name AS "buildingName",
		platform.floor.floor_number AS "floorNumber",
		platform.floor.name,
		platform.floor.geodata AS "geoJsonData",
		platform.floor.outer_bounds AS "outerBounds",
		platform.floor.floor_file_name AS "floorFileName",
		platform.floor.floor_file_last_modif_date AS "floorFileLastModifDate",
		AGE(NOW(), platform.floor.created) AS "createdAtAge",
		AGE(NOW(), platform.floor.updated) AS "updatedAtAge"
		FROM platform.floor
		INNER JOIN platform.building ON platform.building.id = platform.floor.building_id
		WHERE building_id = $1 AND floor_number = $2`, [buildingId, floorNumber]);
	return response.rows[0] as IFloor;
};

export const getFloorById = async (floorId: Id): Promise<IFloor> => {
	const response = await readQuery(`
		SELECT id, building_id AS "buildingId", floor_number AS "floorNumber", name,
		geodata AS "geoJsonData",
		outer_bounds AS "outerBounds",
		platform.floor.floor_file_name AS "floorFileName",
		platform.floor.floor_file_last_modif_date AS "floorFileLastModifDate",
		AGE(NOW(), created) AS "createdAtAge",
		AGE(NOW(), updated) AS "updatedAtAge"
		FROM platform.floor
		WHERE id = $1`, [floorId]);
	return response.rows[0] as IFloor;
};

export const getFloorByOrgIdAndFloorNumber = async (orgId: Id, floorNumber: number): Promise<IFloor> => {
	const response = await readQuery(`
		SELECT platform.floor.id,
		platform.floor.building_id AS "buildingId",
		platform.floor.floor_number AS "floorNumber",
		platform.floor.name,
		platform.floor.geodata AS "geoJsonData",
		platform.floor.outer_bounds AS "outerBounds",
		platform.floor.floor_file_name AS "floorFileName",
		platform.floor.floor_file_last_modif_date AS "floorFileLastModifDate",
		AGE(NOW(), platform.floor.created) AS "createdAtAge",
		AGE(NOW(), platform.floor.updated) AS "updatedAtAge"
		FROM platform.floor
		INNER JOIN platform.building ON platform.building.id = platform.floor.building_id
		INNER JOIN platform.org ON platform.floor.building_id = platform.org.building_id
		WHERE platform.org.id = $1
		AND platform.floor.floor_number = $2`, [orgId, floorNumber]);
	return response.rows[0] as IFloor;
};


export const createFloor = async (floorInput: CreateFloorDto): Promise<IFloor> => {
	const result = await pool.query(`INSERT INTO platform.floor (building_id, floor_number, name,
		geodata, outer_bounds, floor_file_name, floor_file_last_modif_date, 
		created, updated)
        VALUES ($1, $2, $7, $3, $4, $5, $6, NOW(), NOW())
        RETURNING  id, building_id AS "buildingId", floor_number AS "floorNumber", name, geodata AS "geoJsonData",
        outer_bounds[1:2][1:2] AS "outerBounds",
		floor_file_name AS "floorFileName",
		floor_file_last_modif_date AS "floorFileLastModifDate",
		created, updated`,
	[
		floorInput.buildingId,
		floorInput.floorNumber,
		floorInput.geoJsonData,
		floorInput.outerBounds,
		floorInput.floorFileName,
		floorInput.floorFileLastModifDate,
		floorInput.name?.trim() || null
	]);
	return result.rows[0] as IFloor;
};

export const deleteBuildingById = async (buildingId: Id): Promise<IBuiliding> => {
	const response = await pool.query(`DELETE FROM platform.building WHERE id = $1 RETURNING *`, [buildingId]);
	return response.rows[0] as IBuiliding;
};

export const deleteFloorById = async (floorId: Id): Promise<IFloor> => {
	const response = await pool.query(`DELETE FROM platform.floor WHERE id = $1 RETURNING *`, [floorId]);
	return response.rows[0] as IFloor;
};

export const updateBuildingById = async (buildingId: Id, building: IBuiliding): Promise<IBuiliding> => {
	const query = `UPDATE platform.building SET name = $1, geodata= $2,
				outer_bounds = $3, geolocation = $4,
				address = $5, city = $6, zip_code = $7,
				state= $8, country = $9,
				building_file_name = $10,
				building_file_last_modif_date = $11,
				updated = NOW()
				WHERE id = $12
				RETURNING *;`;
	const response = await pool.query(query, [
		building.name,
		building.geoJsonData,
		building.outerBounds,
		`(${building.longitude},${building.latitude})`,
		building.address,
		building.city,
		building.zipCode,
		building.state,
		building.country,
		building.buildingFileName,
		building.buildingFileLastModifDate,
		buildingId
	]);
	return response.rows[0] as IBuiliding;
};

export const updateFloorById = async (floorId: Id, floor: IFloor): Promise<IFloor> => {
	const query = `UPDATE platform.floor SET building_id = $1,
				floor_number = $2, geodata= $3, outer_bounds = $4,
				floor_file_name = $5, floor_file_last_modif_date = $6, name = $8,
				updated = NOW()
				WHERE id = $7
				RETURNING *;`;
	const response = await pool.query(query, [
		floor.buildingId,
		floor.floorNumber,
		floor.geoJsonData,
		floor.outerBounds,
		floor.floorFileName,
		floor.floorFileLastModifDate,
		floorId,
		floor.name?.trim() || null
	]);
	return response.rows[0] as IFloor;
};

// (those of some accounts, or all with null)
export const getAllBuildings = async (accountIds: Id[] | null = null): Promise<IBuiliding[]> => {
	const response = await readQuery(`
		SELECT id, account_id AS "accountId", name, kind,
		geolocation[0] AS longitude, geolocation[1] AS latitude,
		geodata AS "geoJsonData",
		outer_bounds[1:2][1:2] AS "outerBounds",
		address, city, zip_code AS "zipCode", state, country,
		building_file_name AS "buildingFileName",
		building_file_last_modif_date AS "buildingFileLastModifDate",
		AGE(NOW(), created) AS "createdAtAge",
		AGE(NOW(), updated) AS "updatedAtAge"
		FROM platform.building
		WHERE $1::uuid[] IS NULL OR account_id = ANY($1)
		ORDER BY id ASC;`, [accountIds]);
	return response.rows as IBuiliding[];
};

export const getBuildingsFromOrgIdArray = async (orgIdArray: Id[]): Promise<IBuiliding[]> => {
	const response = await readQuery(`
		SELECT DISTINCT platform.building.id, platform.building.account_id AS "accountId", platform.building.name, platform.building.kind,
		platform.building.geodata AS "geoJsonData",
		platform.building.outer_bounds AS "outerBounds",
		platform.building.geolocation[0] AS longitude, platform.building.geolocation[1] AS latitude,
		platform.building.address AS "address", 
		platform.building.city AS "city", 
		platform.building.zip_code AS "zipCode", 
		platform.building.state AS "state",  
		platform.building.country AS "country", 
		platform.building.building_file_name AS "buildingFileName",
		platform.building.building_file_last_modif_date AS "buildingFileLastModifDate",
		platform.building.created, platform.building.updated,
		AGE(NOW(), platform.building.created) AS "createdAtAge",
		AGE(NOW(), platform.building.updated) AS "updatedAtAge"
		FROM platform.building
		INNER JOIN platform.org_building ON platform.org_building.building_id = platform.building.id
		WHERE platform.org_building.org_id = ANY($1::uuid[])
		ORDER BY id ASC;`, [orgIdArray]);
	return response.rows as IBuiliding[];
};

export const getAllFloors = async (accountIds: Id[] | null = null): Promise<IFloor[]> => {
	const response = await readQuery(`
		SELECT platform.floor.id, platform.floor.building_id AS "buildingId",
		platform.building.name AS "buildingName",
		platform.floor.floor_number AS "floorNumber",
		platform.floor.name,
		platform.floor.geodata AS "geoJsonData",
		platform.floor.outer_bounds AS "outerBounds",
		platform.floor.floor_file_name AS "floorFileName",
		platform.floor.floor_file_last_modif_date AS "floorFileLastModifDate",
		AGE(NOW(), platform.floor.created) AS "createdAtAge",
		AGE(NOW(), platform.floor.updated) AS "updatedAtAge"
		FROM platform.floor
		INNER JOIN platform.building ON platform.building.id = platform.floor.building_id
		WHERE $1::uuid[] IS NULL OR platform.floor.account_id = ANY($1)
		ORDER BY platform.floor.id ASC,
				platform.floor.building_id ASC,
				platform.floor.floor_number ASC;`, [accountIds]);
	return response.rows as IFloor[];
};

export const getAllFloorsFromOrgIdArray = async (orgIdArray: Id[]): Promise<IFloor[]> => {
	const response = await readQuery(`
		SELECT DISTINCT platform.floor.id,
		platform.floor.building_id AS "buildingId",
		platform.building.name AS "buildingName",
		platform.floor.floor_number AS "floorNumber",
		platform.floor.name,
		platform.floor.geodata AS "geoJsonData",
		platform.floor.outer_bounds AS "outerBounds",
		platform.floor.floor_file_name AS "floorFileName",
		platform.floor.floor_file_last_modif_date AS "floorFileLastModifDate",
		AGE(NOW(), platform.floor.created) AS "createdAtAge",
		AGE(NOW(), platform.floor.updated) AS "updatedAtAge"
		FROM platform.floor
		INNER JOIN platform.building ON platform.building.id = platform.floor.building_id
		INNER JOIN platform.org_building ON platform.org_building.building_id = platform.building.id
		WHERE platform.org_building.org_id = ANY($1::uuid[])
		ORDER BY platform.floor.id ASC,
				platform.floor.building_id ASC,
				platform.floor.floor_number ASC;`, [orgIdArray]);
	return response.rows as IFloor[];
};