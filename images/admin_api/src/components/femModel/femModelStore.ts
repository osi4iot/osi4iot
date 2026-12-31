// The files of the FEM models in the bucket, in the folder of their digital twin (it is deleted with them):
//
//   fem/<modelId>/versions/<n>/source/<file>     what was uploaded
//   fem/<modelId>/versions/<n>/data.json.gz      the model without its mesh: materials, supports, loads…
//   fem/<modelId>/versions/<n>/view.json.gz      its drawing (fem.ModelView of fem_go_lib)
//   fem/<modelId>/mesh/<hash>/mesh.json.gz       its nodes, elements and groups
//
// pipelines writes them but for the first one (flows_manager/fem_model.go). They are given with presigned URLs: they do not go
// through admin_api.
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Id } from "../../types/id";
import process_env from "../../config/api_config";
import { s3BrowserClient } from "../../config/s3Config";
import { signingWindow } from "../digitalTwin/femResultsAccess";
import { twinKeyBase } from "../digitalTwin/slideModels";

type Twin = { orgId: Id; groupId: Id; id?: Id };

export const femModelFolder = (twin: Twin, modelId: Id): string => `${twinKeyBase(twin)}/fem/${modelId}`;
export const sourceKey = (twin: Twin, modelId: Id, version: number, fileName: string): string =>
	`${femModelFolder(twin, modelId)}/versions/${version}/source/${fileName}`;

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
