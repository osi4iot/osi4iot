// The FEM results of a model of a slide, for the Viewer to read them straight from the bucket: the manifest.json of their
// Parquet set (written by pipelines: results/processor.go of fem_go_lib) and a presigned URL for each of its files. The Viewer loads
// the steps of an animation as it goes on, without the files going through admin_api.
//
// Only the files that the manifest names are signed, and their names are checked: a URL gives nothing else of the bucket.
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import process_env from "../../config/api_config";
import s3Client, { s3BrowserClient } from "../../config/s3Config";
import IDigitalTwin from "./digitalTwin.interface";
import { getBucketFolderInfoFileList } from "./digitalTwinDAL";
import { slideFolderKey } from "./slideModels";

// the format of the sets that the Viewer reads (FemResultsFormat of pipelines)
export const FEM_RESULTS_FORMAT = 3;

// The URLs are signed at the beginning of a window of these minutes, and last two: those asked for within a window are
// the same, and so the browser finds in its cache what it already has (pipelines uploads the files with their
// Cache-Control); and one always has at least a window left.
const URL_WINDOW_MS = 15 * 60 * 1000;

const SET_FOLDER = /^set_[0-9a-f]{1,64}$/;
const SET_FILE = /^(?:mesh|points|steps|(?:nodal|elem)_(?:states|results)_\d{1,9}-\d{1,9}|histories_\d{1,9}-\d{1,9})\.parquet$/;

interface ISetFile {
	name?: string;
}

interface ISetFiles {
	nodal?: ISetFile;
	elem?: ISetFile;
}

export interface IFemResultsManifest {
	format?: number;
	path?: string;
	fileName?: string;
	date?: string;
	files?: {
		mesh?: ISetFile;
		points?: ISetFile;
		stepIndex?: ISetFile;
		states?: ISetFiles[];
		steps?: ISetFiles[];
		histories?: ISetFile[];
	};
	[key: string]: unknown;
}

export interface IFemResultsAccess {
	// null: there is no set to read directly (no results, not converted yet, of an older format, or a store that browsers
	// do not reach): the Viewer takes the JSON
	manifest: IFemResultsManifest | null;
	// of each file of the set, by its name
	urls: Record<string, string>;
	// when the URLs stop working (ISO 8601; "": no URLs)
	expiresAt: string;
	// without a set: "none", there are no results; "converting", pipelines has not finished with the newest file; "failed",
	// it could not (problem says why); "unreachable", it did, and browsers do not reach the store
	status: "ready" | "none" | "converting" | "failed" | "unreachable";
	problem?: string;
}

const noAccess = (status: IFemResultsAccess["status"], problem?: string): IFemResultsAccess => ({
	manifest: null,
	urls: {},
	expiresAt: "",
	status,
	...(problem ? { problem } : {}),
});

// the files of a set; null when something in the manifest is not as pipelines writes it
export const filesOfSet = (manifest: IFemResultsManifest): string[] | null => {
	if (manifest.format !== FEM_RESULTS_FORMAT || typeof manifest.path !== "string" || !SET_FOLDER.test(manifest.path)) return null;
	const { mesh, points, stepIndex, states, steps, histories } = manifest.files ?? {};
	if (!mesh || !Array.isArray(states) || !Array.isArray(steps) || !Array.isArray(histories)) return null;
	const given = [mesh, points, stepIndex, ...[...states, ...steps].flatMap((range) => [range?.nodal, range?.elem]), ...histories];
	const files = given.filter((file) => file).map((file) => String(file.name));
	return files.every((name) => SET_FILE.test(name)) ? files : null;
};

// Whether the set is of the newest JSON of results: after an upload, the set of the previous one is there until
// pipelines converts it, and its values are not those of the new mesh. (The date is the text that the file list gives:
// pipelines copies it.)
export const isSetOf = (manifest: { fileName?: string; date?: string }, json: { fileName: string; lastModified: string } | undefined): boolean =>
	json !== undefined &&
	manifest.fileName === json.fileName.split("/").pop() &&
	new Date(manifest.date ?? "").getTime() === new Date(json.lastModified).getTime();

export const signingWindow = (now: number): { signingDate: Date; expiresIn: number; expiresAt: Date } => {
	const start = Math.floor(now / URL_WINDOW_MS) * URL_WINDOW_MS;
	return { signingDate: new Date(start), expiresIn: (2 * URL_WINDOW_MS) / 1000, expiresAt: new Date(start + 2 * URL_WINDOW_MS) };
};

export const readJson = async <T>(key: string): Promise<T | null> => {
	try {
		const object = await s3Client.send(new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: key }));
		return JSON.parse(await object.Body.transformToString()) as T;
	} catch (error) {
		if ((error as Error).name === "NoSuchKey") return null;
		throw error;
	}
};

export const readManifest = (key: string): Promise<IFemResultsManifest | null> => readJson<IFemResultsManifest>(key);

export const getFemResultsAccess = async (digitalTwin: IDigitalTwin, scope: string, fem: string): Promise<IFemResultsAccess> => {
	const folder = slideFolderKey(digitalTwin, scope, "femResParquet", fem);
	const [json] = await getBucketFolderInfoFileList(slideFolderKey(digitalTwin, scope, "femResJson", fem));
	if (!json) return noAccess("none");
	const manifest = await readJson<IFemResultsManifest>(`${folder}/manifest.json`);
	const files = manifest && isSetOf(manifest, json) ? filesOfSet(manifest) : null;
	if (!files) {
		// why pipelines could not convert it (flows_manager/fem_results.go)
		const failed = await readJson<{ fileName?: string; date?: string; error?: string }>(`${folder}/error.json`);
		return failed && isSetOf(failed, json) ? noAccess("failed", String(failed.error ?? "")) : noAccess("converting");
	}
	if (!s3BrowserClient) return noAccess("unreachable");

	const { signingDate, expiresIn, expiresAt } = signingWindow(Date.now());
	const urls: Record<string, string> = {};
	for (const name of files) {
		const command = new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: `${folder}/${manifest.path}/${name}` });
		urls[name] = await getSignedUrl(s3BrowserClient, command, { signingDate, expiresIn });
	}
	return { manifest, urls, expiresAt: expiresAt.toISOString(), status: "ready" };
};
