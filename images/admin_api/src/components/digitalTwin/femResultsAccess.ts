// The FEM results of a model of a slide, for the Viewer to read them straight from the bucket: the metadata.json of their
// Parquet set (written by pipelines: utils/femResults.go) and a presigned URL for each of its files. The Viewer loads
// the steps of an animation as it goes on, without the files going through admin_api.
//
// Only the files that the metadata name are signed, and their names are checked: a URL gives nothing else of the bucket.
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import process_env from "../../config/api_config";
import s3Client, { s3BrowserClient } from "../../config/s3Config";
import IDigitalTwin from "./digitalTwin.interface";
import { getBucketFolderInfoFileList } from "./digitalTwinDAL";
import { slideFolderKey } from "./slideModels";

// the format of the sets that the Viewer reads (FemResultsFormat of pipelines)
export const FEM_RESULTS_FORMAT = 2;

// The URLs are signed at the beginning of a window of these minutes, and last two: those asked for within a window are
// the same, and so the browser finds in its cache what it already has (pipelines uploads the files with their Cache-Control); and one always has at least a window left.
const URL_WINDOW_MS = 15 * 60 * 1000;

const SET_FOLDER = /^set_[0-9a-f]{1,64}$/;
const SET_FILE = /^(?:mesh|(?:nodal|elem)_results_\d{1,9}-\d{1,9})\.parquet$/;

interface IFemResultsMetadata {
	format?: number;
	path?: string;
	fileName?: string;
	date?: string;
	ranges?: { nodal?: { name?: string }; elem?: { name?: string } }[];
	[key: string]: unknown;
}

export interface IFemResultsAccess {
	// null: there is no set to read directly (no results, not converted yet, of an older format, or a store that browsers
	// do not reach): the Viewer takes the JSON
	metadata: IFemResultsMetadata | null;
	// of each file of the set, by its name
	urls: Record<string, string>;
	// when the URLs stop working (ISO 8601; "": no URLs)
	expiresAt: string;
}

const noAccess = (): IFemResultsAccess => ({ metadata: null, urls: {}, expiresAt: "" });

// the files of a set; null when something in the metadata is not as pipelines writes it
export const filesOfSet = (metadata: IFemResultsMetadata): string[] | null => {
	if (metadata.format !== FEM_RESULTS_FORMAT || typeof metadata.path !== "string" || !SET_FOLDER.test(metadata.path)) return null;
	if (!Array.isArray(metadata.ranges)) return null;
	const files = ["mesh.parquet"];
	for (const range of metadata.ranges) {
		for (const file of [range?.nodal, range?.elem]) if (file) files.push(String(file.name));
	}
	return files.every((name) => SET_FILE.test(name)) ? files : null;
};

// Whether the set is of the newest JSON of results: after an upload, the set of the previous one is there until
// pipelines converts it, and its values are not those of the new mesh. (The date is the text that the file list gives:
// pipelines copies it.)
export const isSetOf = (metadata: IFemResultsMetadata, json: { fileName: string; lastModified: string } | undefined): boolean =>
	json !== undefined &&
	metadata.fileName === json.fileName.split("/").pop() &&
	new Date(metadata.date ?? "").getTime() === new Date(json.lastModified).getTime();

export const signingWindow = (now: number): { signingDate: Date; expiresIn: number; expiresAt: Date } => {
	const start = Math.floor(now / URL_WINDOW_MS) * URL_WINDOW_MS;
	return { signingDate: new Date(start), expiresIn: (2 * URL_WINDOW_MS) / 1000, expiresAt: new Date(start + 2 * URL_WINDOW_MS) };
};

const readMetadata = async (key: string): Promise<IFemResultsMetadata | null> => {
	try {
		const object = await s3Client.send(new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: key }));
		return JSON.parse(await object.Body.transformToString()) as IFemResultsMetadata;
	} catch (error) {
		if ((error as Error).name === "NoSuchKey") return null;
		throw error;
	}
};

export const getFemResultsAccess = async (digitalTwin: IDigitalTwin, scope: string, fem: string): Promise<IFemResultsAccess> => {
	if (!s3BrowserClient) return noAccess();
	const folder = slideFolderKey(digitalTwin, scope, "femResParquet", fem);
	const metadata = await readMetadata(`${folder}/metadata.json`);
	const files = metadata && filesOfSet(metadata);
	if (!files) return noAccess();
	const [json] = await getBucketFolderInfoFileList(slideFolderKey(digitalTwin, scope, "femResJson", fem));
	if (!isSetOf(metadata, json)) return noAccess();

	const { signingDate, expiresIn, expiresAt } = signingWindow(Date.now());
	const urls: Record<string, string> = {};
	for (const name of files) {
		const command = new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: `${folder}/${metadata.path}/${name}` });
		urls[name] = await getSignedUrl(s3BrowserClient, command, { signingDate, expiresIn });
	}
	return { metadata, urls, expiresAt: expiresAt.toISOString() };
};
