// The base maps of the Map panel (docs/mapas.md, §4): PMTiles archives of vector tiles, each one with a <name>.json that
// describes it. They are of the accounts, each one with its own (two of them may have the same map):
//
//   org_data/maps/account_<id>/<name>.pmtiles   the tiles, read by the browser by ranges (MapLibre, protocol pmtiles://)
//   org_data/maps/account_<id>/<name>.json      { name, bounds: [W, S, E, N], center: [lon, lat, zoom], minZoom, maxZoom,
//                                                 tiles, tileType, attribution, bytes, source, created }
//   org_data/maps/account_<id>/<name>.job       one asked for and not made yet (baseMapJobs.ts)
//
// Pipelines makes them. The Viewer gets those of the account of its group, each one with a presigned URL of its archive,
// signed by windows (femResultsAccess.ts) so that the browser keeps what it already read.
import type { Id } from "../../types/id";
import { GetObjectCommand, ListObjectsV2Command, ListObjectsV2CommandOutput } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import process_env from "../../config/api_config";
import s3Client, { s3BrowserClient } from "../../config/s3Config";
import { signingWindow } from "../digitalTwin/femResultsAccess";

// (with its last "/": account_1 is not account_12)
export const baseMapsFolder = (accountId: Id): string => `org_data/maps/account_${accountId}/`;
export const BASE_MAP_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export interface IBaseMap {
	name: string;
	bounds: [number, number, number, number];
	center: [number, number, number];
	minZoom: number;
	maxZoom: number;
	attribution: string;
	bytes: number;
	created: string;
	// the presigned URL of the archive ("" when browsers do not reach the bucket)
	url: string;
}

export interface IBaseMaps {
	maps: IBaseMap[];
	// when the URLs stop working (ISO 8601; "": no URLs)
	expiresAt: string;
	// "unreachable": the bucket is not reached by browsers (the maps are listed, without URLs)
	status: "ready" | "unreachable";
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export type BaseMapDescription = Omit<IBaseMap, "url">;

// a description as pipelines writes it; null otherwise
export const baseMapOf = (raw: unknown): BaseMapDescription | null => {
	const r = raw as Record<string, unknown> | null;
	if (!r || typeof r !== "object" || typeof r.name !== "string" || !BASE_MAP_NAME.test(r.name)) return null;
	const { bounds, center } = r as { bounds?: unknown; center?: unknown };
	if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(finite)) return null;
	if (!Array.isArray(center) || center.length !== 3 || !center.every(finite)) return null;
	if (!finite(r.minZoom) || !finite(r.maxZoom) || r.tileType !== "mvt") return null;
	return {
		name: r.name,
		bounds: bounds as IBaseMap["bounds"],
		center: center as IBaseMap["center"],
		minZoom: r.minZoom,
		maxZoom: r.maxZoom,
		attribution: typeof r.attribution === "string" ? r.attribution.slice(0, 500) : "",
		bytes: finite(r.bytes) ? r.bytes : 0,
		created: typeof r.created === "string" ? r.created.slice(0, 40) : "",
	};
};

// the keys of a folder with an ending, those of names of maps
export const keysOfFolder = async (folder: string, ending: string): Promise<string[]> => {
	const keys: string[] = [];
	let token: string | undefined;
	do {
		const page: ListObjectsV2CommandOutput = await s3Client.send(
			new ListObjectsV2Command({ Bucket: process_env.S3_BUCKET_NAME, Prefix: folder, ContinuationToken: token })
		);
		for (const { Key: key = "" } of page.Contents ?? []) {
			if (key.endsWith(ending) && BASE_MAP_NAME.test(key.slice(folder.length, -ending.length))) keys.push(key);
		}
		token = page.IsTruncated ? page.NextContinuationToken : undefined;
	} while (token);
	return keys;
};

export const readBaseMaps = async (accountId: Id): Promise<BaseMapDescription[]> => {
	const folder = baseMapsFolder(accountId);
	const maps: BaseMapDescription[] = [];
	for (const key of await keysOfFolder(folder, ".json")) {
		try {
			const object = await s3Client.send(new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: key }));
			const map = baseMapOf(JSON.parse(await object.Body.transformToString()));
			// the description of each map is beside its archive, with the same name
			if (map && key === `${folder}${map.name}.json`) maps.push(map);
		} catch {
			// a description that cannot be read: the map is not listed
		}
	}
	return maps.sort((a, b) => a.name.localeCompare(b.name));
};

// the viewers read them again after a minute at most
const LIST_TTL_MS = 60 * 1000;
const cached = new Map<Id, { at: number; maps: BaseMapDescription[] }>();
export const forgetBaseMaps = (accountId: Id): void => void cached.delete(accountId);

export const getBaseMaps = async (accountId: Id): Promise<IBaseMaps> => {
	let entry = cached.get(accountId);
	if (!entry || Date.now() - entry.at >= LIST_TTL_MS) {
		entry = { at: Date.now(), maps: await readBaseMaps(accountId) };
		cached.set(accountId, entry);
	}
	const { maps } = entry;
	if (!s3BrowserClient) return { maps: maps.map((m) => ({ ...m, url: "" })), expiresAt: "", status: "unreachable" };
	const { signingDate, expiresIn, expiresAt } = signingWindow(Date.now());
	const signed: IBaseMap[] = [];
	for (const m of maps) {
		const command = new GetObjectCommand({
			Bucket: process_env.S3_BUCKET_NAME,
			Key: `${baseMapsFolder(accountId)}${m.name}.pmtiles`,
		});
		signed.push({ ...m, url: await getSignedUrl(s3BrowserClient, command, { signingDate, expiresIn }) });
	}
	return { maps: signed, expiresAt: expiresAt.toISOString(), status: "ready" };
};
