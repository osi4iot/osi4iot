// The 3D model and FEM results that a pipeline saves in a slide (fem.SaveToSlide of the Function nodes):
//
//   PUT /digital_twin_slide_fem_model/:groupId/:digitalTwinId?slide=<scope>   body { version, glb (base64), results }
//
// Both arrive together, because the results are of the vertices of that model. Only the pipelines' service account
// calls it, and only for the slides whose 3D Model panel an Editor marked (modelFromPipeline): the model of the slide
// is replaced. The files carry the version in their names, so that the new ones are written before the old ones go.
import { PutObjectCommand } from "@aws-sdk/client-s3";
import process_env from "../../config/api_config";
import natsClient from "../../config/natsConfig";
import s3Client from "../../config/s3Config";
import IGroup from "../group/interfaces/Group.interface";
import { IViewerLayout } from "../viewerLayout/viewerLayoutValidation";
import IDigitalTwin from "./digitalTwin.interface";
import { deleteBucketFile, verifyAndCorrectDigitalTwinReferences } from "./digitalTwinDAL";
import UpdateDigitalTwinDto from "./digitalTwinUpdate.dto";
import { getSlideModelRows, listObjects, modelKeyBase, refreshTwinFromModels, setSlideModelRow } from "./slideModels";
import { slideFemModelProblem } from "./slideFemModelValidation";

export interface ISlideFemModel {
	version: string;
	glb: Buffer;
	results: Record<string, unknown>;
}

// the body of the request, or what is wrong in it
export const readSlideFemModel = (body: unknown): ISlideFemModel | string => {
	const b = (body ?? {}) as { version?: unknown; glb?: unknown; results?: unknown };
	if (typeof b.version !== "string" || !/^[0-9a-f]{16}$/.test(b.version)) return "version must have 16 hexadecimal digits";
	if (typeof b.glb !== "string") return "glb must be a binary glTF in base64";
	const glb = Buffer.from(b.glb, "base64");
	const problem = slideFemModelProblem(glb, b.results);
	if (problem) return problem;
	return { version: b.version, glb, results: b.results as Record<string, unknown> };
};

// why a pipeline cannot save in this scope of the saved layout (null: it can)
export const pipelineModelProblem = (layout: IViewerLayout | null, scope: string): string | null => {
	const [slideId, frame] = scope.split(":");
	const slide = layout?.slides.find((s) => s.id === slideId);
	if (!slide) return `The Viewer has no slide ${slideId} in the layout saved for the group`;
	const panel = slide.panels.find((p) => p.type === "model" && (p.frame ?? undefined) === frame);
	if (!panel) return `The slide ${scope} has no 3D Model panel`;
	if (!panel.modelFromPipeline) {
		return `The 3D Model panel of the slide ${scope} does not accept models from the pipeline: an Editor allows it in the panel`;
	}
	return null;
};

const put = (Key: string, Body: Buffer | string, ContentType: string) =>
	s3Client.send(new PutObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key, Body, ContentType }));

// Saves them. false: the slide already has this version, and nothing else.
export const saveSlideFemModel = async (
	group: IGroup,
	digitalTwin: IDigitalTwin,
	scope: string,
	model: ISlideFemModel
): Promise<boolean> => {
	const base = modelKeyBase(digitalTwin, scope);
	const fileName = `fem_${model.version}.glb`;
	const modelKey = `${base}/gltfFile/${fileName}`;
	const resultsKey = `${base}/femResJson/fem_${model.version}.json`;
	const row = (await getSlideModelRows(digitalTwin.id)).find((r) => r.slideId === scope);
	const stored = [...(await listObjects(`${base}/gltfFile`)), ...(await listObjects(`${base}/femResJson`))].map((o) => o.key);
	const current = [modelKey, resultsKey].every((key) => stored.includes(key));
	if (current && stored.length === 2 && row?.fileName === fileName) return false;

	// both or none: the results of one model are not those of the other's mesh
	try {
		await put(resultsKey, JSON.stringify(model.results), "application/json");
		await put(modelKey, model.glb, "model/gltf-binary");
	} catch (error) {
		for (const key of [resultsKey, modelKey]) {
			if (!stored.includes(key)) await deleteBucketFile(key);
		}
		throw error;
	}
	// the twin's sensors and type only change with the first one (a model of fem has no sensors)
	const changesTwin = !row || row.sensorsRef.length > 0 || !row.fileName.toLowerCase().endsWith(".glb");
	await setSlideModelRow(digitalTwin.id, scope, fileName, []);
	if (changesTwin) {
		await refreshTwinFromModels(digitalTwin);
		await verifyAndCorrectDigitalTwinReferences(group, { ...digitalTwin, type: "Glb 3D model" } as IDigitalTwin &
			UpdateDigitalTwinDto);
	}
	for (const key of stored) {
		if (key !== modelKey && key !== resultsKey) await deleteBucketFile(key);
	}
	await natsClient.jsPublish("femResults", "create", digitalTwin.id, {
		groupId: digitalTwin.groupId,
		digitalTwinId: digitalTwin.id,
		slideId: scope,
	});
	return true;
};
