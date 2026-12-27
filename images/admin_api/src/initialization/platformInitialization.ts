// The first start of a platform: its main account, with its site, its organization, its administrator, and the default
// group with its assets. Replica 1 does it, once: what a start that was interrupted left is completed by the next one.
import fs from "fs";
import needle from "needle";
import { CreateBucketCommand, ListBucketsCommand } from "@aws-sdk/client-s3";
import { nanoid } from "nanoid";
import process_env from "../config/api_config";
import pool from "../config/dbconfig";
import s3Client from "../config/s3Config";
import timescaledb_pool from "../config/timescaledb_config";
import { logger } from "../config/winston";
import { createBuilding, createFloor, getFloorByBuildingIdAndFloorNumber } from "../components/building/buildingDAL";
import { createGroup, createView, defaultOrgGroupName, getAllGroups, getDefaultOrgGroup } from "../components/group/groupDAL";
import { insertOrganization } from "../components/organization/organizationDAL";
import { followMainBuilding, saveSpacesOfFloor } from "../components/place/placeDAL";
import { createUser } from "../components/user/userDAL";
import { findBuildingBounds, findFloorBounds, findGeographicCoordinates } from "../utils/geolocation.ts/geolocation";
import { createDefaultTemplates, createMobileAssetOfGroup, createSystemMonitoring } from "./defaultContents";

const newUid = (): string => nanoid(20).replace(/-/g, "x").replace(/_/g, "X");

const mainAcronym = (): string => process_env.MAIN_ORGANIZATION_ACRONYM.replace(/ /g, "_").toUpperCase();

const readGeoJson = (file: string): string | null =>
	fs.existsSync(file) ? fs.readFileSync(file, { encoding: "utf8", flag: "r" }) : null;

// The databases answer and the storage is healthy: without them admin_api does not start
const checkServices = async (): Promise<void> => {
	await timescaledb_pool.query("SELECT 'iot_data.thingData'::regclass");
	if (process_env.S3_BUCKET_TYPE !== "Cloud AWS S3") {
		// (the administration port of Garage answers 200 only when the cluster can serve requests)
		const answer = await needle("get", "garage:3903/health");
		if (answer.statusCode !== 200) throw new Error(`The Garage service is not healthy: HTTP ${answer.statusCode}`);
	}
};

// With Garage its own provisioning creates the bucket, and this key may only list it. One that exists is never emptied: it
// has the backups and the files of the platform
const ensureBucket = async (): Promise<void> => {
	const name = process_env.S3_BUCKET_NAME;
	const buckets = await s3Client.send(new ListBucketsCommand({}));
	if ((buckets.Buckets ?? []).some((bucket) => bucket.Name === name)) return;
	await s3Client.send(new CreateBucketCommand({ Bucket: name }));
	logger.log("info", `The S3 bucket ${name} was created`);
};

const idOf = async (sql: string, values: unknown[] = []): Promise<number | undefined> =>
	(await pool.query<{ id: number }>(sql, values)).rows[0]?.id;

const ensureMainAccount = async (): Promise<number> => {
	const acronym = mainAcronym();
	const found = await idOf("SELECT id FROM platform.account ORDER BY id LIMIT 1");
	return (
		found ??
		(await idOf("INSERT INTO platform.account (account_uid, name, acronym) VALUES ($1, $2, $3) RETURNING id", [
			newUid(),
			process_env.MAIN_ORGANIZATION_NAME,
			acronym,
		]))
	);
};

const ensureMainSite = async (accountId: number): Promise<number> => {
	const now = new Date().toISOString();
	let buildingId = await idOf("SELECT id FROM platform.building WHERE account_id = $1 ORDER BY id LIMIT 1", [accountId]);
	if (buildingId === undefined) {
		const geoJsonData = readGeoJson("/run/configs/main_org_building.geojson") ?? "{}";
		const [longitude, latitude] = findGeographicCoordinates(geoJsonData);
		const building = await createBuilding({
			accountId,
			name: process_env.MAIN_ORGANIZATION_NAME,
			address: process_env.MAIN_ORGANIZATION_ADDRESS1,
			city: process_env.MAIN_ORGANIZATION_CITY,
			state: process_env.MAIN_ORGANIZATION_STATE,
			zipCode: process_env.MAIN_ORGANIZATION_ZIP_CODE,
			country: process_env.MAIN_ORGANIZATION_COUNTRY,
			geoJsonData,
			outerBounds: findBuildingBounds(geoJsonData),
			longitude,
			latitude,
			buildingFileName: "main_building.geojson",
			buildingFileLastModifDate: now,
		});
		buildingId = building.id;
	}
	const floorGeoJson = readGeoJson("/run/configs/main_org_floor.geojson");
	if (floorGeoJson && !(await getFloorByBuildingIdAndFloorNumber(buildingId, 0))) {
		const floor = await createFloor({
			buildingId,
			floorNumber: 0,
			geoJsonData: floorGeoJson,
			outerBounds: findFloorBounds(floorGeoJson),
			floorFileName: "main_building_floor_0.geojson",
			floorFileLastModifDate: now,
		});
		await saveSpacesOfFloor(floor.id, JSON.parse(floorGeoJson).features ?? [], false);
	}
	return buildingId;
};

const ensureMainOrganization = async (buildingId: number): Promise<number> => {
	const found = await idOf("SELECT id FROM platform.org WHERE role = 'Main'");
	const orgId =
		found ??
		(await insertOrganization({
			name: process_env.MAIN_ORGANIZATION_NAME,
			acronym: mainAcronym(),
			role: "Main",
			orgHash: newUid(),
			buildingId,
		}));
	await followMainBuilding(orgId);
	return orgId;
};

const ensurePlatformAdmin = async (orgId: number): Promise<number> => {
	const found = await idOf("SELECT id FROM platform.user WHERE is_platform_admin ORDER BY id LIMIT 1");
	if (found !== undefined) return found;
	const user = await createUser(
		{
			firstName: process_env.PLATFORM_ADMIN_FIRST_NAME,
			surname: process_env.PLATFORM_ADMIN_SURNAME,
			email: process_env.PLATFORM_ADMIN_EMAIL,
			login: process_env.PLATFORM_ADMIN_USER_NAME,
			password: process_env.PLATFORM_ADMIN_PASSWORD,
			natsNkey: process_env.PLATFORM_ADMIN_NATS_PUBLIC,
			roleInOrg: "Admin",
		},
		{ orgId, isPlatformAdmin: true }
	);
	if (user.id === undefined) throw new Error(`The administrator of the platform: ${user.message}`);
	return user.id;
};

const ensureContents = async (accountId: number, orgId: number, adminId: number): Promise<void> => {
	await pool.query(
		`INSERT INTO platform.account_member (account_id, user_id, role) VALUES ($1, $2, 'Admin')
		ON CONFLICT (account_id, user_id) DO UPDATE SET role = 'Admin'`,
		[accountId, adminId]
	);
	if (!(await idOf("SELECT id FROM platform.asset_type WHERE org_id = $1 LIMIT 1", [orgId]))) {
		await pool.query("DELETE FROM platform.sensor_type WHERE org_id = $1", [orgId]);
		await createDefaultTemplates(orgId, true);
	}
	let group = await getDefaultOrgGroup(orgId);
	if (!group) {
		const name = process_env.MAIN_ORGANIZATION_NAME;
		const admin = {
			userId: adminId,
			firstName: process_env.PLATFORM_ADMIN_FIRST_NAME,
			surname: process_env.PLATFORM_ADMIN_SURNAME,
			email: process_env.PLATFORM_ADMIN_EMAIL,
		};
		const acronym = mainAcronym().replace(/"/g, "");
		await createGroup(
			orgId,
			{
				name: defaultOrgGroupName(name, process_env.MAIN_ORGANIZATION_ACRONYM),
				acronym: `${acronym}_GRAL`,
				email: `${acronym.toLowerCase()}_general@test.com`,
				telegramChatId: process_env.MAIN_ORGANIZATION_TELEGRAM_CHAT_ID,
				telegramInvitationLink: process_env.MAIN_ORGANIZATION_TELEGRAM_INVITATION_LINK,
				groupAdminDataArray: [admin],
				floorNumber: 0,
				featureIndex: 1,
				natsAccessControl: "Pub & Sub",
				llmEnabled: false,
				gpuUsageEnabled: false,
			},
			name,
			true,
			true
		);
		group = await getDefaultOrgGroup(orgId);
	}
	// (an asset is whole with its digital twin: one that was left without it is made again)
	await pool.query(
		`DELETE FROM platform.asset a WHERE a.group_id = $1 AND NOT EXISTS (SELECT 1 FROM platform.digital_twin d WHERE d.asset_id = a.id)`,
		[group.id]
	);
	const assetOf = (type: string) => idOf("SELECT id FROM platform.asset WHERE group_id = $1 AND type_name = $2 LIMIT 1", [group.id, type]);
	if (!(await assetOf("System monitoring"))) await createSystemMonitoring(group);
	if (!(await assetOf("Mobile"))) await createMobileAssetOfGroup(group, true);
};

// The views of the measurements of the groups, which a new or restored database of measurements does not have
const ensureViews = async (): Promise<void> => {
	const views = await timescaledb_pool.query<{ name: string }>(
		"SELECT table_name AS name FROM information_schema.views WHERE table_schema = 'iot_datasource'"
	);
	const names = new Set(views.rows.map((row) => row.name.toLowerCase()));
	for (const group of await getAllGroups()) {
		if (!names.has(`table_${group.groupUid}`.toLowerCase())) await createView(group.groupUid);
	}
};

export const initializePlatform = async (): Promise<void> => {
	await checkServices();
	if (process_env.REPLICA !== "1") return;
	await ensureBucket();
	const done = await pool.query("SELECT 1 FROM platform.platform_state WHERE key = 'initialized'");
	if (done.rows.length === 0) {
		const accountId = await ensureMainAccount();
		const buildingId = await ensureMainSite(accountId);
		const orgId = await ensureMainOrganization(buildingId);
		const adminId = await ensurePlatformAdmin(orgId);
		await ensureContents(accountId, orgId, adminId);
		await pool.query("INSERT INTO platform.platform_state (key, value) VALUES ('initialized', to_jsonb(now()))");
		logger.log("info", "The platform is ready: its main account, organization and administrator were created");
	}
	await ensureViews();
};
