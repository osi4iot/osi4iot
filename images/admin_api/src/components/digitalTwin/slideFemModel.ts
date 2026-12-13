// The FEM model and results that a pipeline saves in a slide (fem.SaveToSlide of the Function nodes), over its scene:
//
//   PUT /digital_twin_slide_fem_model/:groupId/:digitalTwinId?slide=<scope>&fem=<name>   body { version, glb (base64), results }
//
// or, when the results take more than SLIDE_FEM_MODEL_MAX_BYTES, resultsZip (base64) in their place: the .zip of their
// Parquet files (pipelines utils/femResultsSet.go), which pipelines checks when it takes them.
// Both arrive together, because the results are of the vertices of that model. Only the pipelines' service account
// calls it, and only for the slides whose 3D Model panel an Editor marked (modelFromPipeline), or with &byEditor=1 when
// an Editor of the group asked for it in the chat (the AI agent's FEM models): that FEM model of the
// slide (slideModels.ts femModels/<name>; without a name DEFAULT_FEM_MODEL) is replaced, or created, and the scene and
// the other FEM models stay. The files carry the version in their names, so that the new ones are written before the
// old ones go.
import { PutObjectCommand } from "@aws-sdk/client-s3";
import process_env from "../../config/api_config";
import natsClient from "../../config/natsConfig";
import s3Client from "../../config/s3Config";
import IGroup from "../group/interfaces/Group.interface";
import { IViewerLayout } from "../viewerLayout/viewerLayoutValidation";
import IDigitalTwin from "./digitalTwin.interface";
import { deleteBucketFile, verifyAndCorrectDigitalTwinReferences } from "./digitalTwinDAL";
import UpdateDigitalTwinDto from "./digitalTwinUpdate.dto";
import {
	MAX_FEM_MODELS,
	femModelKeyBase,
	getSlideModelRows,
	getSlideModels,
	listObjects,
	modelKeyBase,
	refreshTwinFromModels,
	setSlideModelRow,
} from "./slideModels";
import { slideFemModelProblem, slideFemZipProblem } from "./slideFemModelValidation";

export interface ISlideFemModel {
	version: string;
	glb: Buffer;
	// the file of its results: the JSON, or the .zip
	results: string | Buffer;
	extension: "json" | "zip";
}

// the body of the request, or what is wrong in it
export const readSlideFemModel = (body: unknown): ISlideFemModel | string => {
	const b = (body ?? {}) as { version?: unknown; glb?: unknown; results?: unknown; resultsZip?: unknown };
	if (typeof b.version !== "string" || !/^[0-9a-f]{16}$/.test(b.version)) return "version must have 16 hexadecimal digits";
	if (typeof b.glb !== "string") return "glb must be a binary glTF in base64";
	const glb = Buffer.from(b.glb, "base64");
	if (b.resultsZip !== undefined) {
		if (typeof b.resultsZip !== "string" || b.results !== undefined) return "resultsZip must be a .zip in base64, without results";
		const zip = Buffer.from(b.resultsZip, "base64");
		return slideFemZipProblem(glb, zip) ?? { version: b.version, glb, results: zip, extension: "zip" };
	}
	const problem = slideFemModelProblem(glb, b.results);
	return problem ?? { version: b.version, glb, results: JSON.stringify(b.results), extension: "json" };
};

// why a pipeline cannot save in this scope of the saved layout (null: it can). byEditor: an Editor or an administrator
// of the group asked for it in the chat (the AI agent's FEM models, which pipelines checks), so the panel need not
// take the models of the pipeline.
export const pipelineModelProblem = (layout: IViewerLayout | null, scope: string, byEditor = false): string | null => {
	const [slideId, frame] = scope.split(":");
	const slide = layout?.slides.find((s) => s.id === slideId);
	if (!slide) return `The Viewer has no slide ${slideId} in the layout saved for the group`;
	const panel = slide.panels.find((p) => p.type === "model" && (p.frame ?? undefined) === frame);
	if (!panel) return `The slide ${scope} has no 3D Model panel`;
	if (!panel.modelFromPipeline && !byEditor) {
		return `The 3D Model panel of the slide ${scope} does not accept models from the pipeline: an Editor allows it in the panel`;
	}
	return null;
};

const put = (Key: string, Body: Buffer | string, ContentType: string) =>
	s3Client.send(new PutObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key, Body, ContentType }));

// a model saved by the pipeline as the slide's scene, before FEM models went over the scene
export const PIPELINE_SCENE_FILE = /^fem_[0-9a-f]{16}\.glb$/;

// Saves them, as the FEM model fem over the slide's scene and its results: the scene is not touched. A model that an
// earlier version saved as the scene itself (fem_<version>.glb in gltfFile) is removed from it: the slide then has the
// FEM model alone. false: the FEM model already has this version, and nothing else. A slide has at most
// MAX_FEM_MODELS FEM models.
export const saveSlideFemModel = async (
	group: IGroup,
	digitalTwin: IDigitalTwin,
	scope: string,
	fem: string,
	model: ISlideFemModel
): Promise<boolean> => {
	const base = femModelKeyBase(digitalTwin, scope, fem);
	const fileName = `fem_${model.version}.glb`;
	const modelKey = `${base}/gltfFile/${fileName}`;
	const resultsKey = `${base}/femResJson/fem_${model.version}.${model.extension}`;
	const row = (await getSlideModelRows(digitalTwin.id)).find((r) => r.slideId === scope);
	const stored = [...(await listObjects(`${base}/gltfFile`)), ...(await listObjects(`${base}/femResJson`))].map((o) => o.key);
	if (stored.length === 0) {
		const others = (await getSlideModels(digitalTwin))[scope]?.femModels ?? [];
		if (others.length >= MAX_FEM_MODELS) throw new Error(`The slide ${scope} already has ${MAX_FEM_MODELS} FEM models`);
	}
	const scene = (await listObjects(`${modelKeyBase(digitalTwin, scope)}/gltfFile`)).map((o) => o.key);
	const oldScene = scene.filter((key) => PIPELINE_SCENE_FILE.test(key.split("/").pop() ?? ""));
	const current = [modelKey, resultsKey].every((key) => stored.includes(key));
	if (current && stored.length === 2 && oldScene.length === 0) return false;

	// both or none: the results of one model are not those of the other's mesh
	try {
		await put(resultsKey, model.results, model.extension === "zip" ? "application/zip" : "application/json");
		await put(modelKey, model.glb, "model/gltf-binary");
	} catch (error) {
		for (const key of [resultsKey, modelKey]) {
			if (!stored.includes(key)) await deleteBucketFile(key);
		}
		throw error;
	}
	for (const key of [...stored, ...oldScene]) {
		if (key !== modelKey && key !== resultsKey) await deleteBucketFile(key);
	}
	// The row of the slide is that of its scene (its sensors). Without a scene the slide's model is the FEM model: a
	// twin whose model was a scene with sensors, or that had none, changes its type and sensors (a FEM model has none)
	const sceneLeft = scene.length > oldScene.length;
	if (!sceneLeft) {
		const changesTwin = !row || row.sensorsRef.length > 0 || !row.fileName.toLowerCase().endsWith(".glb");
		await setSlideModelRow(digitalTwin.id, scope, fileName, []);
		if (changesTwin) {
			await refreshTwinFromModels(digitalTwin);
			await verifyAndCorrectDigitalTwinReferences(group, { ...digitalTwin, type: "Glb 3D model" } as IDigitalTwin &
				UpdateDigitalTwinDto);
		}
	}
	await natsClient.jsPublish("femResults", "create", digitalTwin.id, {
		groupId: digitalTwin.groupId,
		digitalTwinId: digitalTwin.id,
		slideId: scope,
		femModel: fem,
	});
	return true;
};
