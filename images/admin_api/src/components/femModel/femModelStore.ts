// The files of the FEM models in the bucket, in the folder of their digital twin (it is deleted with them):
//
//   fem/<modelId>/versions/<n>/source/<file>     what was uploaded
//   fem/<modelId>/versions/<n>/data.json.gz      the model without its mesh: materials, supports, loads…
//   fem/<modelId>/versions/<n>/view.json.gz      its drawing (fem.ModelView of fem_go_lib)
//   fem/<modelId>/draft/<revision>/…             data.json.gz and view.json.gz of the draft (version 0), and source/<file> when
//                                                it comes from another file
//   fem/<modelId>/mesh/<hash>/mesh.json.gz       its nodes, elements and groups
//
// pipelines writes them (flows_manager/fem_model.go) but for the first one and the data of a draft, which come from the
// browser. They are given with presigned URLs: they do not go
// through admin_api.
import { gunzipSync, gzipSync } from "zlib";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Id } from "../../types/id";
import process_env from "../../config/api_config";
import s3Client, { s3BrowserClient } from "../../config/s3Config";
import { signingWindow } from "../digitalTwin/femResultsAccess";
import { twinKeyBase } from "../digitalTwin/slideModels";

type Twin = { orgId: Id; groupId: Id; id?: Id };

export const femModelFolder = (twin: Twin, modelId: Id): string => `${twinKeyBase(twin)}/fem/${modelId}`;
export const sourceKey = (twin: Twin, modelId: Id, version: number, fileName: string): string =>
	`${femModelFolder(twin, modelId)}/versions/${version}/source/${fileName}`;

// the file of a version: that of a draft with another file is in its folder
export const sourceOfVersion = (twin: Twin, modelId: Id, v: { version: number; revision: string; sourceVersion: number; sourceName: string }): string =>
	v.sourceVersion === 0 ? `${versionFolder(twin, modelId, { ...v, version: 0 })}/source/${v.sourceName}` : sourceKey(twin, modelId, v.sourceVersion, v.sourceName);

export const meshKey = (twin: Twin, modelId: Id, meshHash: string): string => `${femModelFolder(twin, modelId)}/mesh/${meshHash}/mesh.json.gz`;
export const draftFolder = (twin: Twin, modelId: Id): string => `${femModelFolder(twin, modelId)}/draft`;
// where the data and the drawing of a version are (0: the draft)
export const versionFolder = (twin: Twin, modelId: Id, v: { version: number; revision: string }): string =>
	v.version === 0 ? `${draftFolder(twin, modelId)}/${v.revision}` : `${femModelFolder(twin, modelId)}/versions/${v.version}`;

export const putGzip = async (Key: string, text: string): Promise<void> => {
	await s3Client.send(new PutObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key, Body: gzipSync(text), ContentType: "application/gzip" }));
};

export const readGzipJson = async (Key: string): Promise<unknown> => {
	const object = await s3Client.send(new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key }));
	return JSON.parse(gunzipSync(await object.Body.transformToByteArray()).toString("utf8")) as unknown;
};

export interface ISignedFiles {
	urls: Record<string, string>;
	expiresAt: string;
}

// null: browsers do not reach the store
export const signFiles = async (keys: Record<string, string>): Promise<ISignedFiles | null> => {
	if (!s3BrowserClient) return null;
	const { signingDate, expiresIn, expiresAt } = signingWindow(Date.now());
	const urls: Record<string, string> = {};
	for (const [name, Key] of Object.entries(keys)) {
		urls[name] = await getSignedUrl(s3BrowserClient, new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key }), {
			signingDate,
			expiresIn,
		});
	}
	return { urls, expiresAt: expiresAt.toISOString() };
};
