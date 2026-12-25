// Sites (buildings and land), floors and spaces, and who has them (docs/lugares_y_espacios.md): an organization has
// buildings (org_building); a group, all those of its organization or some buildings, floors or spaces (group_place);
// an asset is in a floor and, if there is one there, in a space of its group.
//
// The spaces are the features of the GeoJSON of their floor, after the first one (its outline): the floor keeps its file
// and each space its shape, its name and its place in the file (feature_index). The group's floor_number, feature_index
// and outer_bounds, which the pages and services of before read, follow its places.
import { nanoid } from "nanoid";
import { PoolClient } from "pg";
import pool, { readQuery } from "../../config/dbconfig";
import { logger } from "../../config/winston";
import {
	boundsOf,
	IFeature,
	IGeometry,
	IPlaceFloor,
	ISiteFile,
	ISiteFloor,
	locate,
	matchSpaces,
	Point,
	pointIn,
	SiteKind,
	siteFile,
	spaceNames,
	spaceShapes,
	SPACE_NAME_MAX,
} from "./placeGeometry";

const LOCK_KEY = 4_736_121; // pg_advisory_xact_lock of the tables and the migration

// refused: 400 what is asked is wrong, 404 it does not exist, 409 it is in use (it can be confirmed)
export class PlaceRefused extends Error {
	constructor(public status: number, message: string) {
		super(message);
	}
}

export interface ISpace {
	id: number;
	spaceUid: string;
	floorId: number;
	buildingId: number;
	floorNumber: number;
	name: string;
	featureIndex: number;
	geometry: IGeometry;
	outerBounds: number[][];
}

export interface IGroupPlace {
	buildingId?: number;
	floorId?: number;
	spaceId?: number;
}

export interface IGroupPlaces {
	mode: "all" | "restricted";
	places: IGroupPlace[];
}

export interface IFloorReport {
	floorNumber: number;
	isNew: boolean;
	kept: string[];
	added: string[];
	removed: { name: string; groups: string[]; assets: string[] }[];
}

const transaction = async <T>(work: (client: PoolClient) => Promise<T>, dryRun = false): Promise<T> => {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		const result = await work(client);
		await client.query(dryRun ? "ROLLBACK" : "COMMIT");
		return result;
	} catch (err) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw err;
	} finally {
		client.release();
	}
};

export const ensurePlaceTables = async (): Promise<void> =>
	transaction(async (client) => {
		await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
		await client.query(`ALTER TABLE grafanadb.building ADD COLUMN IF NOT EXISTS kind varchar(16) NOT NULL DEFAULT 'building'`);
		await client.query(`ALTER TABLE grafanadb.floor ADD COLUMN IF NOT EXISTS name varchar(${SPACE_NAME_MAX})`);
		await client.query(`CREATE TABLE IF NOT EXISTS grafanadb.space(
			id serial PRIMARY KEY,
			space_uid varchar(40) NOT NULL UNIQUE,
			floor_id integer NOT NULL REFERENCES grafanadb.floor(id) ON DELETE CASCADE,
			name varchar(${SPACE_NAME_MAX}) NOT NULL,
			feature_index integer NOT NULL,
			geometry jsonb NOT NULL,
			outer_bounds float8[2][2],
			created timestamptz NOT NULL DEFAULT NOW(),
			updated timestamptz NOT NULL DEFAULT NOW(),
			CONSTRAINT space_name_in_floor UNIQUE (floor_id, name) DEFERRABLE INITIALLY DEFERRED
		)`);
		await client.query(`CREATE TABLE IF NOT EXISTS grafanadb.org_building(
			org_id bigint NOT NULL REFERENCES grafanadb.org(id) ON DELETE CASCADE,
			building_id integer NOT NULL REFERENCES grafanadb.building(id) ON DELETE CASCADE,
			PRIMARY KEY (org_id, building_id)
		)`);
		// null: a group of an older version, or made by its form (floor and feature): derivePlaces gives it its places
		await client.query(`ALTER TABLE grafanadb.group ADD COLUMN IF NOT EXISTS places_mode varchar(16)`);
		await client.query(`CREATE TABLE IF NOT EXISTS grafanadb.group_place(
			id serial PRIMARY KEY,
			group_id bigint NOT NULL REFERENCES grafanadb.group(id) ON DELETE CASCADE,
			building_id integer REFERENCES grafanadb.building(id) ON DELETE CASCADE,
			floor_id integer REFERENCES grafanadb.floor(id) ON DELETE CASCADE,
			space_id integer REFERENCES grafanadb.space(id) ON DELETE CASCADE,
			CONSTRAINT group_place_is_one CHECK (num_nonnulls(building_id, floor_id, space_id) = 1),
			UNIQUE (group_id, building_id),
			UNIQUE (group_id, floor_id),
			UNIQUE (group_id, space_id)
		)`);
		await client.query(`ALTER TABLE grafanadb.asset
			ADD COLUMN IF NOT EXISTS floor_id integer REFERENCES grafanadb.floor(id) ON DELETE SET NULL,
			ADD COLUMN IF NOT EXISTS space_id integer REFERENCES grafanadb.space(id) ON DELETE SET NULL`);
	});

// The first start of a platform makes its organization and its group before these tables (initialization/migration.ts):
// migratePlaces completes them afterwards
let ready = false;
const tablesReady = async (): Promise<boolean> => {
	if (ready) return true;
	const result = await pool.query<{ ok: boolean }>(
		`SELECT EXISTS (SELECT 1 FROM information_schema.columns
			WHERE table_schema = 'grafanadb' AND table_name = 'asset' AND column_name = 'space_id') AS ok`
	);
	ready = result.rows[0].ok;
	return ready;
};

// ── the floors and spaces of a site ──────────────────────────

const SPACE_COLUMNS = `s.id, s.space_uid AS "spaceUid", s.floor_id AS "floorId", f.building_id AS "buildingId",
	f.floor_number AS "floorNumber", s.name, s.feature_index AS "featureIndex", s.geometry, s.outer_bounds AS "outerBounds"`;

// the spaces of some organizations; null: all
export const getSpaces = async (orgIds: number[] | null): Promise<ISpace[]> => {
	const result = await readQuery(
		`SELECT ${SPACE_COLUMNS} FROM grafanadb.space s JOIN grafanadb.floor f ON f.id = s.floor_id
		WHERE $1::bigint[] IS NULL OR f.building_id IN (SELECT building_id FROM grafanadb.org_building WHERE org_id = ANY($1::bigint[]))
		ORDER BY f.building_id, f.floor_number, s.feature_index`,
		[orgIds]
	);
	return result.rows as ISpace[];
};

// the groups that have a space by itself and the assets that are in it, by space
const usesOfSpaces = async (client: PoolClient, spaceIds: number[]) => {
	const groups = await client.query<{ id: number; name: string }>(
		`SELECT p.space_id AS id, g.name FROM grafanadb.group_place p JOIN grafanadb.group g ON g.id = p.group_id
		WHERE p.space_id = ANY($1::int[]) ORDER BY g.name`,
		[spaceIds]
	);
	const assets = await client.query<{ id: number; name: string }>(
		`SELECT space_id AS id, description AS name FROM grafanadb.asset WHERE space_id = ANY($1::int[]) ORDER BY description`,
		[spaceIds]
	);
	return (id: number) => ({
		groups: groups.rows.filter((r) => Number(r.id) === id).map((r) => r.name),
		assets: assets.rows.filter((r) => Number(r.id) === id).map((r) => r.name),
	});
};

// "A, B, C and 4 more"
const listText = (names: string[], max = 5): string =>
	names.length <= max ? names.join(", ") : `${names.slice(0, max).join(", ")} and ${names.length - max} more`;

const usedText = (what: string, groups: string[], assets: string[]): string =>
	[
		what,
		[...(groups.length ? [`groups: ${listText(groups)}`] : []), ...(assets.length ? [`assets: ${listText(assets)}`] : [])].join("; "),
	].join(" — ");

// The spaces of a floor as its features say: those that are the same keep their id, name (the file may give another),
// groups and assets. One that goes away with groups or assets in it is refused unless confirmed.
const syncSpaces = async (
	client: PoolClient,
	floorId: number,
	features: IFeature[],
	confirm: boolean
): Promise<Pick<IFloorReport, "kept" | "added" | "removed">> => {
	const existing = (
		await client.query<{ id: number; uid: string; name: string; geometry: IGeometry }>(
			`SELECT id, space_uid AS uid, name, geometry FROM grafanadb.space WHERE floor_id = $1 ORDER BY feature_index`,
			[floorId]
		)
	).rows;
	const found = spaceShapes(features);
	const match = matchSpaces(existing, found);
	const names = spaceNames(found.map((f, i) => f.name ?? (match[i] === null ? null : existing[match[i]].name)));
	const gone = existing.filter((_, k) => !match.includes(k));
	const uses = await usesOfSpaces(client, gone.map((s) => s.id));
	const removed = gone.map((s) => ({ name: s.name, ...uses(s.id) }));
	const used = removed.filter((s) => s.groups.length || s.assets.length);
	if (used.length && !confirm) {
		throw new PlaceRefused(
			409,
			`These spaces are not in the new file and are in use: ${used.map((s) => usedText(s.name, s.groups, s.assets)).join(". ")}`
		);
	}
	await client.query(`DELETE FROM grafanadb.space WHERE id = ANY($1::int[])`, [gone.map((s) => s.id)]);
	for (const [i, f] of found.entries()) {
		const values = [names[i], i + 1, JSON.stringify(f.geometry), boundsOf(f.geometry)];
		if (match[i] === null) {
			// (a uid of a file downloaded from another platform, or of a space deleted before, is not taken)
			await client.query(
				`INSERT INTO grafanadb.space (name, feature_index, geometry, outer_bounds, floor_id, space_uid) VALUES ($1, $2, $3, $4, $5, $6)`,
				[...values, floorId, nanoid(20).replace(/-/g, "x").replace(/_/g, "X")]
			);
		} else {
			await client.query(
				`UPDATE grafanadb.space SET name = $1, feature_index = $2, geometry = $3, outer_bounds = $4, updated = NOW() WHERE id = $5`,
				[...values, existing[match[i]].id]
			);
		}
	}
	return { kept: names.filter((_, i) => match[i] !== null), added: names.filter((_, i) => match[i] === null), removed };
};

const collection = (features: IFeature[]): string => JSON.stringify({ type: "FeatureCollection", features });

// A floor of a building, made or changed, with its spaces
const saveFloor = async (
	client: PoolClient,
	buildingId: number,
	floor: ISiteFloor,
	file: { name: string; date: string },
	confirm: boolean
): Promise<IFloorReport> => {
	const outerBounds = boundsOf(floor.features[0].geometry);
	const found = await client.query<{ id: number }>(
		`SELECT id FROM grafanadb.floor WHERE building_id = $1 AND floor_number = $2 ORDER BY id LIMIT 1`,
		[buildingId, floor.floorNumber]
	);
	let floorId = found.rows[0]?.id;
	const isNew = floorId === undefined;
	if (isNew) {
		const made = await client.query<{ id: number }>(
			`INSERT INTO grafanadb.floor (building_id, floor_number, name, geodata, outer_bounds, floor_file_name, floor_file_last_modif_date, created, updated)
			VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW()) RETURNING id`,
			[buildingId, floor.floorNumber, floor.name, collection(floor.features), outerBounds, file.name, file.date]
		);
		floorId = made.rows[0].id;
	} else {
		await client.query(
			`UPDATE grafanadb.floor SET name = COALESCE($1, name), geodata = $2, outer_bounds = $3, floor_file_name = $4,
				floor_file_last_modif_date = $5, updated = NOW() WHERE id = $6`,
			[floor.name, collection(floor.features), outerBounds, file.name, file.date, floorId]
		);
	}
	return { floorNumber: floor.floorNumber, isNew, ...(await syncSpaces(client, floorId, floor.features, confirm)) };
};

// The groups of a site after its floors change: the assets of a space that is gone (confirmed) have no place, unless
// their group has the whole floor
const afterFloors = async (client: PoolClient, buildingId: number): Promise<void> => {
	const groups = await groupsOfBuilding(client, buildingId);
	await assetsOut(client, groups, true);
	await followPlaces(client, groups);
};

// The floors a file of a site gives to it (those it does not have are left as they are). dryRun: only says what would
// change.
export const saveSiteFloors = async (
	buildingId: number,
	site: ISiteFile,
	file: { name: string; date: string },
	options: { confirm?: boolean; dryRun?: boolean } = {}
): Promise<IFloorReport[]> => {
	const reports: IFloorReport[] = [];
	if (!site.floors) return reports;
	await transaction(async (client) => {
		for (const floor of site.floors) reports.push(await saveFloor(client, buildingId, floor, file, options.confirm === true || options.dryRun === true));
		await afterFloors(client, buildingId);
	}, options.dryRun);
	return reports;
};

// The spaces of a floor after its file has been written (createFloor, updateFloorById)
export const saveSpacesOfFloor = async (floorId: number, features: IFeature[], confirm: boolean): Promise<void> =>
	transaction(async (client) => {
		await syncSpaces(client, floorId, features, confirm);
		const building = await client.query<{ id: number }>(`SELECT building_id AS id FROM grafanadb.floor WHERE id = $1`, [floorId]);
		await afterFloors(client, Number(building.rows[0].id));
	});

// What a floor would lose with a new file, refused before anything is written unless confirmed
export const checkSpacesOfFloor = async (floorId: number, features: IFeature[], confirm: boolean): Promise<void> =>
	transaction(async (client) => {
		await syncSpaces(client, floorId, features, confirm);
	}, true);

export const renameSpace = async (spaceId: number, name: string): Promise<void> => {
	const clean = name.trim();
	if (!clean || clean.length > SPACE_NAME_MAX) throw new PlaceRefused(400, `The name of a space has from 1 to ${SPACE_NAME_MAX} characters`);
	const taken = await pool.query(
		`SELECT 1 FROM grafanadb.space o JOIN grafanadb.space s ON s.floor_id = o.floor_id AND s.id = $1
		WHERE o.id <> $1 AND lower(o.name) = lower($2)`,
		[spaceId, clean]
	);
	if (taken.rowCount) throw new PlaceRefused(409, `The floor already has a space "${clean}"`);
	const result = await pool.query(`UPDATE grafanadb.space SET name = $2, updated = NOW() WHERE id = $1`, [spaceId, clean]);
	if (!result.rowCount) throw new PlaceRefused(404, "The space does not exist");
};

// A site in one file, with the names and uids of its spaces
export const getSiteFile = async (buildingId: number) => {
	const building = (
		await pool.query<{ name: string; kind: SiteKind; geo: { features?: IFeature[] } }>(
			`SELECT name, kind, geodata AS geo FROM grafanadb.building WHERE id = $1`,
			[buildingId]
		)
	).rows[0];
	if (!building) throw new PlaceRefused(404, "The site does not exist");
	const outline = building.geo?.features?.[0]?.geometry;
	if (!outline) throw new PlaceRefused(400, "The site has no GeoJSON");
	const floors = await pool.query<{ id: number; floorNumber: number; name: string | null; geo: { features?: IFeature[] } }>(
		`SELECT id, floor_number AS "floorNumber", name, geodata AS geo FROM grafanadb.floor WHERE building_id = $1 ORDER BY floor_number, id`,
		[buildingId]
	);
	const spaces = await pool.query<{ floorId: number; uid: string; name: string; geometry: IGeometry }>(
		`SELECT s.floor_id AS "floorId", s.space_uid AS uid, s.name, s.geometry
		FROM grafanadb.space s JOIN grafanadb.floor f ON f.id = s.floor_id WHERE f.building_id = $1 ORDER BY s.feature_index`,
		[buildingId]
	);
	return siteFile(
		building.kind,
		building.name,
		outline,
		floors.rows
			.filter((f) => f.geo?.features?.[0]?.geometry)
			.map((f) => ({
				floorNumber: f.floorNumber,
				name: f.name,
				outline: f.geo.features[0].geometry,
				spaces: spaces.rows.filter((s) => s.floorId === f.id).map(({ uid, name, geometry }) => ({ uid, name, geometry })),
			}))
	);
};

// Why a site or a floor cannot be deleted without confirming it (""  it can): the groups that have it, or something of
// it, by itself and the assets that are in it
export const usesOfSite = async (what: { buildingId?: number; floorId?: number }): Promise<string> => {
	const params = [what.buildingId ?? null, what.floorId ?? null];
	const floors = `SELECT id FROM grafanadb.floor WHERE building_id = $1::int OR id = $2::int`;
	const groups = await pool.query<{ name: string }>(
		`SELECT DISTINCT g.name FROM grafanadb.group_place p JOIN grafanadb.group g ON g.id = p.group_id
		WHERE p.building_id = $1::int OR p.floor_id IN (${floors}) OR p.space_id IN (SELECT id FROM grafanadb.space WHERE floor_id IN (${floors}))
		ORDER BY g.name`,
		params
	);
	const assets = await pool.query<{ name: string }>(
		`SELECT description AS name FROM grafanadb.asset WHERE floor_id IN (${floors}) ORDER BY description`,
		params
	);
	if (!groups.rows.length && !assets.rows.length) return "";
	return usedText("It is in use", groups.rows.map((g) => g.name), assets.rows.map((a) => a.name));
};

// the organizations whose main building it is: it cannot be deleted
export const orgsWithMainBuilding = async (buildingId: number): Promise<string[]> => {
	const result = await pool.query<{ name: string }>(`SELECT name FROM grafanadb.org WHERE building_id = $1 ORDER BY name`, [buildingId]);
	return result.rows.map((r) => r.name);
};

// ── the places of a group ────────────────────────────────────

const groupsOfBuilding = async (client: PoolClient, buildingId: number): Promise<number[]> => {
	const result = await client.query<{ id: number }>(
		`SELECT g.id FROM grafanadb.group g JOIN grafanadb.org_building b ON b.org_id = g.org_id WHERE b.building_id = $1`,
		[buildingId]
	);
	return result.rows.map((r) => Number(r.id));
};

const placesOf = async (client: PoolClient, groupId: number): Promise<IGroupPlaces> => {
	const mode = await client.query<{ mode: string | null }>(`SELECT places_mode AS mode FROM grafanadb.group WHERE id = $1`, [groupId]);
	if (mode.rows[0]?.mode !== "restricted") return { mode: "all", places: [] };
	const places = await client.query<{ buildingId: number | null; floorId: number | null; spaceId: number | null }>(
		`SELECT building_id AS "buildingId", floor_id AS "floorId", space_id AS "spaceId" FROM grafanadb.group_place WHERE group_id = $1 ORDER BY id`,
		[groupId]
	);
	return {
		mode: "restricted",
		places: places.rows.map((p) =>
			p.buildingId !== null ? { buildingId: p.buildingId } : p.floorId !== null ? { floorId: p.floorId } : { spaceId: p.spaceId }
		),
	};
};

export const getGroupPlaces = async (groupId: number): Promise<IGroupPlaces> => {
	const client = await pool.connect();
	try {
		return await placesOf(client, groupId);
	} finally {
		client.release();
	}
};

// The floors a group has, each one whole or some of its spaces
const floorsOfGroup = async (client: PoolClient, groupId: number): Promise<IPlaceFloor[]> => {
	const { mode, places } = await placesOf(client, groupId);
	const has = (key: keyof IGroupPlace) => new Set(places.map((p) => p[key]).filter((id) => id !== undefined));
	const [buildings, floors, spaces] = [has("buildingId"), has("floorId"), has("spaceId")];
	const rows = await client.query<{ id: number; buildingId: number; outline: IGeometry | null }>(
		`SELECT f.id, f.building_id::int AS "buildingId", f.geodata #> '{features,0,geometry}' AS outline
		FROM grafanadb.floor f JOIN grafanadb.org_building b ON b.building_id = f.building_id
		JOIN grafanadb.group g ON g.org_id = b.org_id WHERE g.id = $1 ORDER BY f.id`,
		[groupId]
	);
	const shapes = await client.query<{ id: number; floorId: number; geometry: IGeometry }>(
		`SELECT id, floor_id AS "floorId", geometry FROM grafanadb.space WHERE floor_id = ANY($1::int[])`,
		[rows.rows.map((f) => f.id)]
	);
	return rows.rows
		.map((f) => {
			const whole = mode === "all" || buildings.has(f.buildingId) || floors.has(f.id);
			const own = shapes.rows.filter((s) => s.floorId === f.id && (whole || spaces.has(s.id)));
			return { floorId: f.id, whole, outline: f.outline, spaces: own.map(({ id, geometry }) => ({ id, geometry })) };
		})
		.filter((f) => f.whole || f.spaces.length > 0);
};

// The floor and the feature of a group as the pages and services of before read them (its floor_number and
// feature_index, of the main building of its organization, and its outer_bounds): its first place there, or the whole
// lowest floor from the ground up
const followPlaces = async (client: PoolClient, groupIds: number[]): Promise<void> => {
	for (const groupId of groupIds) {
		const group = await client.query<{ mode: string | null; buildingId: number | null }>(
			`SELECT g.places_mode AS mode, o.building_id::int AS "buildingId" FROM grafanadb.group g JOIN grafanadb.org o ON o.id = g.org_id WHERE g.id = $1`,
			[groupId]
		);
		// (null: its floor and feature are what it has)
		if (!group.rows[0]?.mode) continue;
		const { places } = await placesOf(client, groupId);
		const spaceIds = places.map((p) => p.spaceId ?? 0);
		const floorIds = places.map((p) => p.floorId ?? 0);
		const found = await client.query<{ floorNumber: number; featureIndex: number; outerBounds: number[][] }>(
			`SELECT f.floor_number AS "floorNumber", COALESCE(s.feature_index, 0) AS "featureIndex",
				COALESCE(s.outer_bounds, f.outer_bounds) AS "outerBounds"
			FROM grafanadb.floor f LEFT JOIN grafanadb.space s ON s.floor_id = f.id AND s.id = ANY($2::int[])
			WHERE f.building_id = $1
			ORDER BY (s.id IS NOT NULL) DESC, (f.id = ANY($3::int[])) DESC, (f.floor_number >= 0) DESC, abs(f.floor_number), array_position($2::int[], s.id)
			LIMIT 1`,
			[group.rows[0].buildingId, spaceIds, floorIds]
		);
		if (!found.rows[0]) continue;
		const { floorNumber, featureIndex, outerBounds } = found.rows[0];
		await client.query(
			`UPDATE grafanadb.group SET floor_number = $2, feature_index = $3, outer_bounds = COALESCE($4, outer_bounds) WHERE id = $1`,
			[groupId, floorNumber, featureIndex, outerBounds]
		);
	}
};

// The places of a group from its floor and feature: the space it had, or its whole floor (feature 0, the outline). What
// is not found leaves it with all those of its organization.
const derive = async (client: PoolClient, groupId: number): Promise<void> => {
	const found = await client.query<{ name: string; featureIndex: number; floorId: number | null; spaceId: number | null }>(
		`SELECT g.name, g.feature_index AS "featureIndex", f.id AS "floorId", s.id AS "spaceId"
		FROM grafanadb.group g JOIN grafanadb.org o ON o.id = g.org_id
		LEFT JOIN grafanadb.floor f ON f.building_id = o.building_id AND f.floor_number = g.floor_number
		LEFT JOIN grafanadb.space s ON s.floor_id = f.id AND s.feature_index = g.feature_index
		WHERE g.id = $1 ORDER BY f.id LIMIT 1`,
		[groupId]
	);
	const g = found.rows[0];
	if (!g) return;
	await client.query(`DELETE FROM grafanadb.group_place WHERE group_id = $1`, [groupId]);
	const place = g.floorId !== null && g.featureIndex === 0 ? "floor_id" : g.spaceId !== null ? "space_id" : null;
	if (place) {
		await client.query(`INSERT INTO grafanadb.group_place (group_id, ${place}) VALUES ($1, $2)`, [
			groupId,
			place === "floor_id" ? g.floorId : g.spaceId,
		]);
	} else {
		logger.log("warn", `The group ${g.name} has no floor or space of its own: it has all those of its organization`);
	}
	await client.query(`UPDATE grafanadb.group SET places_mode = $2 WHERE id = $1`, [groupId, place ? "restricted" : "all"]);
	await locateAssets(client, groupId);
};

// After the form of a group has written its floor and feature
export const derivePlaces = async (groupId: number): Promise<void> => {
	if (!(await tablesReady())) return;
	await transaction((client) => derive(client, groupId));
};

const setPlaces = async (client: PoolClient, groupId: number, { mode, places }: IGroupPlaces): Promise<void> => {
	await client.query(`DELETE FROM grafanadb.group_place WHERE group_id = $1`, [groupId]);
	for (const p of mode === "restricted" ? places : []) {
		await client.query(
			`INSERT INTO grafanadb.group_place (group_id, building_id, floor_id, space_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
			[groupId, p.buildingId ?? null, p.floorId ?? null, p.spaceId ?? null]
		);
	}
	await client.query(`UPDATE grafanadb.group SET places_mode = $2, updated = NOW() WHERE id = $1`, [groupId, mode]);
};

// The assets of some groups that are where their group is not: refused, or left without a place if confirmed (they keep
// their position)
const assetsOut = async (client: PoolClient, groupIds: number[], confirm: boolean): Promise<void> => {
	const out: { id: number; name: string }[] = [];
	for (const groupId of groupIds) {
		const floors = await floorsOfGroup(client, groupId);
		const assets = await client.query<{ id: number; name: string; floorId: number; spaceId: number | null }>(
			`SELECT id, description AS name, floor_id AS "floorId", space_id AS "spaceId" FROM grafanadb.asset
			WHERE group_id = $1 AND floor_id IS NOT NULL ORDER BY description`,
			[groupId]
		);
		out.push(...assets.rows.filter((a) => !isIn(floors, a.floorId, a.spaceId)));
	}
	if (!out.length) return;
	if (!confirm) {
		throw new PlaceRefused(409, `These assets would be left without a place: ${listText(out.map((a) => a.name), 10)}`);
	}
	await client.query(`UPDATE grafanadb.asset SET floor_id = NULL, space_id = NULL WHERE id = ANY($1::bigint[])`, [out.map((a) => a.id)]);
};

const isIn = (floors: IPlaceFloor[], floorId: number, spaceId: number | null): boolean => {
	const floor = floors.find((f) => f.floorId === floorId);
	if (!floor) return false;
	return spaceId === null ? floor.whole : floor.spaces.some((s) => s.id === spaceId);
};

// the places of a request, or refused
export const placesOfBody = (body: unknown): IGroupPlaces => {
	const { mode, places } = (body ?? {}) as { mode?: unknown; places?: unknown };
	if (mode !== "all" && mode !== "restricted") throw new PlaceRefused(400, "mode is all or restricted");
	if (mode === "all") return { mode, places: [] };
	if (!Array.isArray(places) || places.length > 5000) throw new PlaceRefused(400, "places is a list");
	if (places.length === 0) throw new PlaceRefused(400, "Choose at least one building, floor or space");
	return {
		mode,
		places: (places as Record<string, unknown>[]).map((p): IGroupPlace => {
			const keys = (["buildingId", "floorId", "spaceId"] as const).filter((k) => p?.[k] !== undefined && p[k] !== null);
			const id = keys.length === 1 ? Number(p[keys[0]]) : 0;
			if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
				throw new PlaceRefused(400, "Each place is one of { buildingId }, { floorId } or { spaceId }");
			}
			return { [keys[0]]: id };
		}),
	};
};

// The places are of an organization, or refused
export const checkPlacesOfOrg = async (orgId: number, wanted: IGroupPlaces, client: PoolClient | typeof pool = pool): Promise<void> => {
	if (wanted.mode === "all") return;
	const ids = (key: keyof IGroupPlace) => [...new Set(wanted.places.map((p) => p[key]).filter((id) => id !== undefined))];
	const [buildings, floors, spaces] = [ids("buildingId"), ids("floorId"), ids("spaceId")];
	const known = await client.query<{ n: number }>(
		`WITH own AS (SELECT building_id FROM grafanadb.org_building WHERE org_id = $1),
			own_floor AS (SELECT id FROM grafanadb.floor WHERE building_id IN (SELECT building_id FROM own))
		SELECT ((SELECT count(*) FROM own WHERE building_id = ANY($2::int[]))
			+ (SELECT count(*) FROM own_floor WHERE id = ANY($3::int[]))
			+ (SELECT count(*) FROM grafanadb.space WHERE id = ANY($4::int[]) AND floor_id IN (SELECT id FROM own_floor)))::int AS n`,
		[orgId, buildings, floors, spaces]
	);
	if (Number(known.rows[0].n) !== buildings.length + floors.length + spaces.length) {
		throw new PlaceRefused(400, "Some of the places are not of the organization of the group");
	}
};

// the places of several groups, and the sites of their organizations
export const getPlacesOfGroups = async (groupIds: number[]): Promise<({ groupId: number; siteIds: number[] } & IGroupPlaces)[]> => {
	const groups = await pool.query<{ groupId: number; siteIds: number[]; mode: "all" | "restricted"; places: IGroupPlace[] }>(
		`SELECT g.id::int AS "groupId",
			ARRAY(SELECT b.building_id FROM grafanadb.org_building b WHERE b.org_id = g.org_id ORDER BY b.building_id) AS "siteIds",
			CASE WHEN g.places_mode = 'restricted' THEN 'restricted' ELSE 'all' END AS mode,
			COALESCE(json_agg(json_strip_nulls(json_build_object('buildingId', p.building_id, 'floorId', p.floor_id, 'spaceId', p.space_id))
				ORDER BY p.id) FILTER (WHERE p.id IS NOT NULL AND g.places_mode = 'restricted'), '[]') AS places
		FROM grafanadb.group g LEFT JOIN grafanadb.group_place p ON p.group_id = g.id
		WHERE g.id = ANY($1::bigint[]) GROUP BY g.id, g.org_id, g.places_mode ORDER BY g.id`,
		[groupIds]
	);
	return groups.rows;
};

// the floor, feature and bounds of a group that follow its places
export const locationOfGroup = async (groupId: number) => {
	const result = await pool.query<{ floorNumber: number; featureIndex: number; outerBounds: number[][] }>(
		`SELECT floor_number AS "floorNumber", feature_index AS "featureIndex", outer_bounds AS "outerBounds" FROM grafanadb.group WHERE id = $1`,
		[groupId]
	);
	return result.rows[0];
};

export const setGroupPlaces = async (groupId: number, wanted: IGroupPlaces, confirm: boolean): Promise<void> => {
	if (wanted.mode === "restricted" && wanted.places.length === 0) {
		throw new PlaceRefused(400, "Choose at least one building, floor or space");
	}
	await transaction(async (client) => {
		const group = await client.query<{ orgId: number }>(`SELECT org_id AS "orgId" FROM grafanadb.group WHERE id = $1`, [groupId]);
		await checkPlacesOfOrg(Number(group.rows[0].orgId), wanted, client);
		await setPlaces(client, groupId, wanted);
		await assetsOut(client, [groupId], confirm);
		await followPlaces(client, [groupId]);
	});
};

// ── the buildings of an organization ─────────────────────────

export const getOrgBuildings = async (orgId: number): Promise<{ buildingIds: number[]; mainBuildingId: number }> => {
	const rows = await pool.query<{ id: number }>(`SELECT building_id AS id FROM grafanadb.org_building WHERE org_id = $1 ORDER BY building_id`, [orgId]);
	const main = await pool.query<{ id: number }>(`SELECT building_id::int AS id FROM grafanadb.org WHERE id = $1`, [orgId]);
	return { buildingIds: rows.rows.map((r) => r.id), mainBuildingId: main.rows[0]?.id };
};

// those of every organization: which ones have a site
export const getAllOrgBuildings = async () => {
	const result = await pool.query<{ orgId: number; orgName: string; buildingIds: number[]; mainBuildingId: number }>(
		`SELECT o.id::int AS "orgId", o.name AS "orgName", o.building_id::int AS "mainBuildingId",
			COALESCE(array_agg(b.building_id ORDER BY b.building_id) FILTER (WHERE b.building_id IS NOT NULL), '{}') AS "buildingIds"
		FROM grafanadb.org o LEFT JOIN grafanadb.org_building b ON b.org_id = o.id GROUP BY o.id, o.name, o.building_id ORDER BY o.name`
	);
	return result.rows;
};

export const setOrgBuildings = async (orgId: number, buildingIds: number[], mainBuildingId: number, confirm: boolean): Promise<void> => {
	const wanted = [...new Set(buildingIds)];
	if (!wanted.includes(mainBuildingId)) throw new PlaceRefused(400, "The main site of the organization is one of its sites");
	await transaction(async (client) => {
		const known = await client.query(`SELECT id FROM grafanadb.building WHERE id = ANY($1::int[])`, [wanted]);
		if (known.rowCount !== wanted.length) throw new PlaceRefused(400, "Some of the sites do not exist");
		const groups = (await client.query<{ id: number; name: string }>(`SELECT id, name FROM grafanadb.group WHERE org_id = $1`, [orgId])).rows;
		const groupIds = groups.map((g) => Number(g.id));
		// what the groups had by itself in the sites that are taken away
		const lost = await client.query<{ id: number; groupId: number }>(
			`SELECT p.id, p.group_id AS "groupId" FROM grafanadb.group_place p
			LEFT JOIN grafanadb.space s ON s.id = p.space_id LEFT JOIN grafanadb.floor f ON f.id = COALESCE(p.floor_id, s.floor_id)
			WHERE p.group_id = ANY($1::bigint[]) AND NOT (COALESCE(p.building_id, f.building_id) = ANY($2::int[]))`,
			[groupIds, wanted]
		);
		if (lost.rows.length && !confirm) {
			const names = groups.filter((g) => lost.rows.some((l) => Number(l.groupId) === Number(g.id))).map((g) => g.name);
			throw new PlaceRefused(409, `These groups have places in the sites taken away: ${listText(names, 10)}`);
		}
		await client.query(`DELETE FROM grafanadb.group_place WHERE id = ANY($1::int[])`, [lost.rows.map((l) => l.id)]);
		await client.query(`DELETE FROM grafanadb.org_building WHERE org_id = $1 AND NOT (building_id = ANY($2::int[]))`, [orgId, wanted]);
		await client.query(
			`INSERT INTO grafanadb.org_building (org_id, building_id) SELECT $1, unnest($2::int[]) ON CONFLICT DO NOTHING`,
			[orgId, wanted]
		);
		await client.query(`UPDATE grafanadb.org SET building_id = $2 WHERE id = $1`, [orgId, mainBuildingId]);
		await assetsOut(client, groupIds, confirm);
		await followPlaces(client, groupIds);
	});
};

// After the form of an organization has written its building (org.building_id). With one site, the new one replaces it,
// as before, and its groups are in the same floor and feature of the new one; with several, it is one more.
export const followMainBuilding = async (orgId: number): Promise<void> => {
	if (!(await tablesReady())) return;
	await transaction(async (client) => {
		const main = (await client.query<{ id: number | null }>(`SELECT building_id::int AS id FROM grafanadb.org WHERE id = $1`, [orgId])).rows[0]?.id;
		if (!main) return;
		const has = (await client.query<{ id: number }>(`SELECT building_id AS id FROM grafanadb.org_building WHERE org_id = $1`, [orgId])).rows;
		if (has.some((b) => b.id === main)) return;
		if (has.length === 1) await client.query(`DELETE FROM grafanadb.org_building WHERE org_id = $1`, [orgId]);
		await client.query(`INSERT INTO grafanadb.org_building (org_id, building_id) VALUES ($1, $2)`, [orgId, main]);
		if (has.length !== 1) return;
		const groups = await client.query<{ id: number; mode: string | null }>(
			`SELECT id, places_mode AS mode FROM grafanadb.group WHERE org_id = $1`,
			[orgId]
		);
		for (const g of groups.rows) {
			if (g.mode === "restricted") await derive(client, Number(g.id));
			else await locateAssets(client, Number(g.id));
		}
	});
};

// ── the place of an asset ────────────────────────────────────

const mainFloorOf = async (client: PoolClient, groupId: number): Promise<number | null> => {
	const result = await client.query<{ id: number }>(
		`SELECT f.id FROM grafanadb.group g JOIN grafanadb.org o ON o.id = g.org_id
		JOIN grafanadb.floor f ON f.building_id = o.building_id AND f.floor_number = g.floor_number WHERE g.id = $1 ORDER BY f.id LIMIT 1`,
		[groupId]
	);
	return result.rows[0]?.id ?? null;
};

// The physical assets of a group (or one of them), each one in the floor and space its position is in. In the floor it
// was in, if it is still there; otherwise, in the group's first one.
const locateAssets = async (client: PoolClient, groupId: number, assetId: number | null = null): Promise<void> => {
	const assets = await client.query<{ id: number; nature: string; longitude: number; latitude: number; floorId: number | null }>(
		`SELECT id, nature, COALESCE(geolocation[0], 0) AS longitude, COALESCE(geolocation[1], 0) AS latitude, floor_id AS "floorId"
		FROM grafanadb.asset WHERE group_id = $1 AND ($2::bigint IS NULL OR id = $2::bigint)`,
		[groupId, assetId]
	);
	if (!assets.rows.length) return;
	const floors = await floorsOfGroup(client, groupId);
	const main = await mainFloorOf(client, groupId);
	for (const a of assets.rows) {
		const p: Point = [Number(a.longitude), Number(a.latitude)];
		const placed = a.nature !== "conceptual" && (p[0] !== 0 || p[1] !== 0);
		const own = a.floorId !== null && floors.some((f) => f.floorId === a.floorId) ? a.floorId : main;
		const at = placed ? locate(floors, p, own) : null;
		await client.query(`UPDATE grafanadb.asset SET floor_id = $2, space_id = $3 WHERE id = $1`, [a.id, at?.floorId ?? null, at?.spaceId ?? null]);
	}
};

// Where an asset asks to be (its floor and, if it is in one, its space), checked: its group has it. null: nowhere.
// point: where to put it when it has no position.
export const checkedAssetPlace = async (
	groupId: number,
	wanted: { floorId?: number | null; spaceId?: number | null }
): Promise<{ floorId: number; spaceId: number | null; point: Point | null; spaceOfPoint?: number | null } | null> => {
	if (!wanted.spaceId && !wanted.floorId) return null;
	const client = await pool.connect();
	try {
		const floors = await floorsOfGroup(client, groupId);
		if (wanted.spaceId) {
			const holder = floors.find((f) => f.spaces.some((s) => s.id === wanted.spaceId));
			if (!holder || (wanted.floorId && wanted.floorId !== holder.floorId)) throw new PlaceRefused(400, "The space is not one of its group");
			return { floorId: holder.floorId, spaceId: wanted.spaceId, point: pointIn(holder.spaces.find((s) => s.id === wanted.spaceId).geometry) };
		}
		const floor = floors.find((f) => f.floorId === wanted.floorId);
		if (!floor) throw new PlaceRefused(400, "The floor is not one of its group");
		if (!floor.whole) throw new PlaceRefused(400, "Its group has only some spaces of the floor: choose one of them");
		const point = floor.outline ? pointIn(floor.outline) : null;
		// (the middle of the floor may be in one of its spaces)
		return { floorId: floor.floorId, spaceId: null, point, spaceOfPoint: point ? locate([floor], point, null)?.spaceId ?? null : null };
	} finally {
		client.release();
	}
};

// place: the one asked (null: nowhere); undefined: the one its position is in
export const setAssetPlace = async (
	groupId: number,
	assetId: number,
	place?: { floorId: number; spaceId: number | null } | null
): Promise<void> => {
	if (!(await tablesReady())) return;
	if (place !== undefined) {
		await pool.query(`UPDATE grafanadb.asset SET floor_id = $2, space_id = $3 WHERE id = $1`, [assetId, place?.floorId ?? null, place?.spaceId ?? null]);
		return;
	}
	await transaction((client) => locateAssets(client, groupId, assetId));
};

// A subasset without a place of its own is where its root asset is
export const copyAssetPlace = async (fromId: number, toId: number): Promise<void> => {
	if (!(await tablesReady())) return;
	await pool.query(
		`UPDATE grafanadb.asset a SET floor_id = r.floor_id, space_id = r.space_id FROM grafanadb.asset r WHERE r.id = $1 AND a.id = $2`,
		[fromId, toId]
	);
};

export interface IGraphPlaces {
	floors: {
		floorId: number;
		siteId: number;
		site: string;
		siteKind: string;
		floorNumber: number;
		name: string;
		// the whole floor, or only these spaces of it
		whole: boolean;
		spaces: { id: number; name: string }[];
	}[];
	assets: { assetId: number; floorId: number; spaceId: number | null }[];
}

// The places of a group with their names and where its assets are: what the AI agents know of them (stage L6)
export const placesOfGraph = async (groupId: number): Promise<IGraphPlaces | null> => {
	if (!(await tablesReady())) return null;
	const client = await pool.connect();
	try {
		const own = new Map((await floorsOfGroup(client, groupId)).map((f) => [f.floorId, f]));
		const floors = await client.query<Omit<IGraphPlaces["floors"][number], "whole">>(
			`SELECT f.id AS "floorId", b.id AS "siteId", b.name AS site, b.kind AS "siteKind", f.floor_number AS "floorNumber",
				COALESCE(f.name, '') AS name,
				COALESCE((SELECT json_agg(json_build_object('id', s.id, 'name', s.name) ORDER BY s.feature_index)
					FROM grafanadb.space s WHERE s.floor_id = f.id), '[]') AS spaces
			FROM grafanadb.floor f JOIN grafanadb.building b ON b.id = f.building_id
			WHERE f.id = ANY($1::int[]) ORDER BY b.name, f.floor_number`,
			[[...own.keys()]]
		);
		const assets = await client.query<IGraphPlaces["assets"][number]>(
			`SELECT id::int AS "assetId", floor_id AS "floorId", space_id AS "spaceId" FROM grafanadb.asset
			WHERE group_id = $1 AND floor_id IS NOT NULL ORDER BY id`,
			[groupId]
		);
		return {
			floors: floors.rows.map((f) => {
				const { whole, spaces } = own.get(f.floorId);
				const ids = new Set(spaces.map((s) => s.id));
				return { ...f, whole, spaces: f.spaces.filter((s) => ids.has(s.id)) };
			}),
			assets: assets.rows,
		};
	} finally {
		client.release();
	}
};

// ── the platforms of before ──────────────────────────────────

// Completes what an older version left, and what the first start of a platform makes: the spaces of the floors, the
// building of each organization and the places of the groups and of their assets. Only what is missing: at each start.
export const migratePlaces = async (): Promise<{ floors: number; groups: number }> => {
	const floors = await pool.query<{ id: number; geo: { features?: IFeature[] } }>(
		`SELECT f.id, f.geodata AS geo FROM grafanadb.floor f
		WHERE jsonb_typeof(f.geodata -> 'features') = 'array' AND jsonb_array_length(f.geodata -> 'features') > 1
			AND NOT EXISTS (SELECT 1 FROM grafanadb.space s WHERE s.floor_id = f.id)`
	);
	for (const floor of floors.rows) {
		try {
			await transaction((client) => syncSpaces(client, floor.id, floor.geo.features, false));
		} catch (err) {
			logger.log("error", `The spaces of the floor ${floor.id} could not be made: %s`, err instanceof Error ? err.message : String(err));
		}
	}
	await pool.query(
		`INSERT INTO grafanadb.org_building (org_id, building_id)
		SELECT o.id, o.building_id FROM grafanadb.org o JOIN grafanadb.building b ON b.id = o.building_id
		WHERE NOT EXISTS (SELECT 1 FROM grafanadb.org_building x WHERE x.org_id = o.id) ON CONFLICT DO NOTHING`
	);
	const groups = await pool.query<{ id: number }>(`SELECT id FROM grafanadb.group WHERE places_mode IS NULL ORDER BY id`);
	for (const g of groups.rows) {
		try {
			await derivePlaces(Number(g.id));
		} catch (err) {
			logger.log("error", `The places of the group ${g.id} could not be made: %s`, err instanceof Error ? err.message : String(err));
		}
	}
	return { floors: floors.rows.length, groups: groups.rows.length };
};
