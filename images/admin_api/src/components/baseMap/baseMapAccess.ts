// The base maps of the Map panel (docs/mapas.md, §4): PMTiles archives of vector tiles that the CLI stores in the bucket
// (osi4iot maps add), each one with a <name>.json that describes it:
//
//   org_data/maps/<name>.pmtiles   the tiles, read by the browser by ranges (MapLibre with the protocol pmtiles://)
//   org_data/maps/<name>.json      { name, bounds: [W, S, E, N], center: [lon, lat, zoom], minZoom, maxZoom, tiles,
//                                    tileType, attribution, bytes, source, created }
//
// They are of the whole platform: every group sees them all. The Viewer gets each one with a presigned URL of its
// archive, signed by windows (femResultsAccess.ts) so that the browser keeps what it already read.
import { GetObjectCommand, ListObjectsV2Command, ListObjectsV2CommandOutput } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import process_env from "../../config/api_config";
import s3Client, { s3BrowserClient } from "../../config/s3Config";
import { signingWindow } from "../digitalTwin/femResultsAccess";

export const BASE_MAPS_PREFIX = "org_data/maps/";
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

// a description as the CLI writes it; null otherwise
export const baseMapOf = (raw: unknown): Omit<IBaseMap, "url"> | null => {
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

// the descriptions change only with the CLI: read again after a minute at most
const LIST_TTL_MS = 60 * 1000;
let cached: { at: number; maps: Omit<IBaseMap, "url">[] } | null = null;

const listBaseMaps = async (): Promise<Omit<IBaseMap, "url">[]> => {
	if (cached && Date.now() - cached.at < LIST_TTL_MS) return cached.maps;
	const keys: string[] = [];
	let token: string | undefined;
	do {
		const page: ListObjectsV2CommandOutput = await s3Client.send(
			new ListObjectsV2Command({
				Bucket: process_env.S3_BUCKET_NAME,
				Prefix: BASE_MAPS_PREFIX,
				ContinuationToken: token,
			})
		);
		for (const o of page.Contents ?? []) {
			const name = (o.Key ?? "").slice(BASE_MAPS_PREFIX.length);
			if (o.Key && name.endsWith(".json") && BASE_MAP_NAME.test(name.slice(0, -5))) keys.push(o.Key);
		}
		token = page.IsTruncated ? page.NextContinuationToken : undefined;
	} while (token);
	const maps: Omit<IBaseMap, "url">[] = [];
	for (const key of keys) {
		try {
			const object = await s3Client.send(new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: key }));
			const map = baseMapOf(JSON.parse(await object.Body.transformToString()));
			// the description of each map is beside its archive, with the same name
			if (map && key === `${BASE_MAPS_PREFIX}${map.name}.json`) maps.push(map);
		} catch {
			// a description that cannot be read: the map is not listed
		}
	}
	maps.sort((a, b) => a.name.localeCompare(b.name));
	cached = { at: Date.now(), maps };
	return maps;
};

export const getBaseMaps = async (): Promise<IBaseMaps> => {
	const maps = await listBaseMaps();
	if (!s3BrowserClient) return { maps: maps.map((m) => ({ ...m, url: "" })), expiresAt: "", status: "unreachable" };
	const { signingDate, expiresIn, expiresAt } = signingWindow(Date.now());
	const signed: IBaseMap[] = [];
	for (const m of maps) {
		const command = new GetObjectCommand({
			Bucket: process_env.S3_BUCKET_NAME,
			Key: `${BASE_MAPS_PREFIX}${m.name}.pmtiles`,
		});
		signed.push({ ...m, url: await getSignedUrl(s3BrowserClient, command, { signingDate, expiresIn }) });
	}
	return { maps: signed, expiresAt: expiresAt.toISOString(), status: "ready" };
};
