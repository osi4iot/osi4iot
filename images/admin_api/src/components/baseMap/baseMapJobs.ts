// The base maps of an account as its administrator sees them: those made, and those asked for (docs/mapas.md, §4).
//
// admin_api only asks for a map: it leaves <name>.job in the folder of the account, and pipelines (basemaps/service.go)
// cuts it out of the newest build of Protomaps (OpenStreetMap), says in the job how it goes and, once the map is stored,
// removes the job. A job that failed stays, with its error, until the map is asked for again or deleted.
import type { Id } from "../../types/id";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { nanoid } from "nanoid";
import process_env from "../../config/api_config";
import natsClient from "../../config/natsConfig";
import s3Client from "../../config/s3Config";
import { baseMapsFolder, BaseMapDescription, forgetBaseMaps, keysOfFolder, readBaseMaps } from "./baseMapAccess";

export const BASE_MAP_JOB_SUBJECT = "base_map_job"; // pipelines flows_manager/base_maps.go
export const MAX_BASE_MAPS = 20;
export const MAX_BASE_MAP_ZOOM = 15; // that of the builds of Protomaps
export const MAX_BASE_MAP_TILES = 5_000_000; // basemaps/extract.go MaxExtractTiles

export type Box = [west: number, south: number, east: number, north: number];

export interface IBaseMapJob {
	id: string;
	name: string;
	bounds: Box;
	maxZoom: number;
	status: "queued" | "running" | "failed";
	requested: string;
	stage?: string;
	done?: number;
	total?: number;
	error?: string;
}

export interface IAccountBaseMap {
	name: string;
	bounds: Box;
	maxZoom: number;
	// null: it is not made yet
	map: BaseMapDescription | null;
	// null: nothing is being done with it
	job: Pick<IBaseMapJob, "status" | "requested" | "stage" | "done" | "total" | "error"> | null;
}

// a box that a map can be cut to; what is wrong with it otherwise
export const problemOfBox = ([west, south, east, north]: Box): string | null => {
	if (!(west >= -180 && east <= 180 && west < east)) return "The longitudes of the box go from west to east, between -180 and 180";
	if (!(south >= -85.05 && north <= 85.05 && south < north)) return "The latitudes of the box go from south to north, between -85.05 and 85.05";
	return null;
};

// the tiles of a box up to a zoom (Web Mercator)
export const tilesOfBox = ([west, south, east, north]: Box, maxZoom: number): number => {
	let count = 0;
	for (let z = 0; z <= maxZoom; z++) {
		const n = 2 ** z;
		const cell = (v: number) => Math.min(n - 1, Math.max(0, Math.floor(v * n)));
		const row = (lat: number) => {
			const r = (lat * Math.PI) / 180;
			return cell((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2);
		};
		count += (cell((east + 180) / 360) - cell((west + 180) / 360) + 1) * (row(south) - row(north) + 1);
	}
	return count;
};

const readJob = async (key: string): Promise<IBaseMapJob | null> => {
	try {
		const object = await s3Client.send(new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: key }));
		return JSON.parse(await object.Body.transformToString()) as IBaseMapJob;
	} catch (error) {
		// (it may have ended since it was listed)
		const { name } = error as Error;
		if (name === "NoSuchKey" || name === "NotFound" || error instanceof SyntaxError) return null;
		throw error;
	}
};

export const getAccountBaseMaps = async (accountId: Id): Promise<IAccountBaseMap[]> => {
	const folder = baseMapsFolder(accountId);
	// (the jobs first: one that ends meanwhile is already a map)
	const jobs = await Promise.all((await keysOfFolder(folder, ".job")).map(readJob));
	const found = new Map<string, IAccountBaseMap>();
	for (const map of await readBaseMaps(accountId)) {
		found.set(map.name, { name: map.name, bounds: map.bounds, maxZoom: map.maxZoom, map, job: null });
	}
	for (const job of jobs) {
		if (!job) continue;
		const { name, bounds, maxZoom, status, requested, stage, done, total, error } = job;
		found.set(name, { name, bounds, maxZoom, map: found.get(name)?.map ?? null, job: { status, requested, stage, done, total, error } });
	}
	return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
};

export const askForBaseMap = async (accountId: Id, name: string, bounds: Box, maxZoom: number): Promise<void> => {
	const job: IBaseMapJob = { id: nanoid(), name, bounds, maxZoom, status: "queued", requested: new Date().toISOString() };
	await s3Client.send(
		new PutObjectCommand({
			Bucket: process_env.S3_BUCKET_NAME,
			Key: `${baseMapsFolder(accountId)}${name}.job`,
			Body: JSON.stringify(job),
			ContentType: "application/json",
		})
	);
	// (it only saves the wait: pipelines looks for the jobs every few minutes)
	try {
		natsClient.publish(BASE_MAP_JOB_SUBJECT, "");
	} catch {
		// logged by publish
	}
};

export const deleteBaseMap = async (accountId: Id, name: string): Promise<void> => {
	// the job first, so that it is not made while it is deleted; then the description: it is no longer listed
	for (const suffix of [".job", ".json", ".pmtiles"]) {
		await s3Client.send(
			new DeleteObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: `${baseMapsFolder(accountId)}${name}${suffix}` })
		);
	}
	forgetBaseMaps(accountId);
};
