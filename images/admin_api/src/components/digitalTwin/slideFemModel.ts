// The FEM model and results that a pipeline saves in a slide (fem.SaveToSlide of the Function nodes), over its scene:
//
//   PUT /digital_twin_slide_fem_model/:groupId/:digitalTwinId?slide=<scope>&fem=<name>   body { version, incoming }
//
// The files do not come in the request, which would limit their size: pipelines leaves them in the bucket, in
// <twin>/femIncoming/<incoming>/ (model.glb; its results as results.zip, as manifest.json and as the Parquet files of the
// manifest), and deletes them after the answer. Here they are copied to their place.
// Both arrive together, because the results are of the vertices of that model. Only the pipelines' service account
// calls it, and only for the slides whose 3D Model panel an Editor marked (modelFromPipeline), or with &byEditor=1 when
// an Editor of the group asked for it in the chat (the AI agent's FEM models): that FEM model of the
// slide (slideModels.ts femModels/<name>; without a name DEFAULT_FEM_MODEL) is replaced, or created, and the scene and
// the other FEM models stay. The files carry the version in their names, so that the new ones are written before the
// old ones go.
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import process_env from "../../config/api_config";
import { logger } from "../../config/winston";
import natsClient from "../../config/natsConfig";
import s3Client from "../../config/s3Config";
import type { Id } from "../../types/id";
import IGroup from "../group/interfaces/Group.interface";
import { IViewerLayout } from "../viewerLayout/viewerLayoutValidation";
import IDigitalTwin from "./digitalTwin.interface";
import { deleteBucketFile, getBucketFolderInfoFileList, verifyAndCorrectDigitalTwinReferences } from "./digitalTwinDAL";
import UpdateDigitalTwinDto from "./digitalTwinUpdate.dto";
import { filesOfSet, IFemResultsManifest, readManifest } from "./femResultsAccess";
import {
	MAX_FEM_MODELS,
	copyObject,
	femModelKeyBase,
	getSlideModelRows,
	getSlideModels,
	listObjects,
	modelKeyBase,
	refreshTwinFromModels,
	setSlideModelRow,
	twinKeyBase,
} from "./slideModels";
import { GLB_HEADER, SLIDE_FEM_MODEL_MAX_BYTES, glbJsonEnd, slideFemModelProblem } from "./slideFemModelValidation";

// the files that pipelines leaves
const MODEL_FILE = "model.glb";
const ZIP_FILE = "results.zip";
const MANIFEST_FILE = "manifest.json";

// where pipelines leaves the files of a model before it asks to save it (flows_manager/slide_fem_model.go)
const INCOMING_FOLDER = "femIncoming";

export interface ISlideFemModel {
	version: string;
	// the folder of its files in INCOMING_FOLDER
	incoming?: string;
	// or the whole key of the folder of its files: the results of a job of fem_runner (femJob/femJobEvents.ts), which
	// stay there
	folder?: string;
	// the results of a study still being calculated: the viewer tells how far it has gone
	status?: IFemModelStatus;
	// the run of a FEM model of the digital twin that gave the results
	run?: IFemModelRunOfSlide;
}

// run in the manifest.json of a slide's FEM model: which version of which model of the tab FEM Models it shows
export interface IFemModelRunOfSlide {
	modelId: Id;
	model: string;
	version: number;
	jobId: string;
	parameters?: Record<string, unknown>; // the values of its parameters
}

// status in the manifest.json of a slide's FEM model: the job that is calculating it ("running": these are the points
// done so far), or how it ended without finishing them all (failed, cancelled, timeout). None: complete.
export interface IFemModelStatus {
	state: string;
	done: number;
	total: number;
}

// the body of the request, or what is wrong in it
export const readSlideFemModel = (body: unknown): ISlideFemModel | string => {
	const b = (body ?? {}) as { version?: unknown; incoming?: unknown };
	if (typeof b.version !== "string" || !/^[0-9a-f]{16}$/.test(b.version)) return "version must have 16 hexadecimal digits";
	if (typeof b.incoming !== "string" || !/^\d{1,12}_[0-9a-f]{16}$/.test(b.incoming)) return "incoming must be the folder of its files";
	return { version: b.version, incoming: b.incoming };
};

// a model that is not valid: the answer says why
export class SlideFemModelError extends Error {}

const readBytes = async (Key: string, Range?: string): Promise<Buffer> => {
	const object = await s3Client.send(new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key, Range }));
	return Buffer.from(await object.Body.transformToByteArray());
};

interface IIncoming {
	folder: string;
	// as pipelines writes it: its path is the folder of the Parquet files
	manifest: IFemResultsManifest;
	files: string[];
}

// The files that pipelines (or a job of fem_runner) left, checked: the model and its results are of each other
const readIncoming = async (digitalTwin: IDigitalTwin, model: ISlideFemModel): Promise<IIncoming> => {
	const folder = model.folder ?? `${twinKeyBase(digitalTwin)}/${INCOMING_FOLDER}/${model.incoming}`;
	const sizes = new Map((await listObjects(folder)).map((o) => [o.key.slice(folder.length + 1), o.size]));
	const missing = [MODEL_FILE, ZIP_FILE, MANIFEST_FILE].filter((name) => !sizes.get(name));
	if (missing.length > 0) throw new SlideFemModelError(`its files are not in the bucket (${missing.join(", ")})`);
	const size = sizes.get(MODEL_FILE) + sizes.get(ZIP_FILE);
	if (size > SLIDE_FEM_MODEL_MAX_BYTES) {
		throw new SlideFemModelError(`the model and its results have ${(size / 1048576).toFixed(1)} MB: the most is ${SLIDE_FEM_MODEL_MAX_BYTES / 1048576} MB`);
	}
	const manifest = JSON.parse((await readBytes(`${folder}/${MANIFEST_FILE}`)).toString("utf8")) as IFemResultsManifest;
	const files = filesOfSet(manifest);
	if (!files) throw new SlideFemModelError("the manifest of its results is not that of this version of the platform");
	const left = files.filter((name) => !sizes.has(`${manifest.path}/${name}`));
	if (left.length > 0) throw new SlideFemModelError(`its files are not in the bucket (${left.join(", ")})`);
	// (only the beginning of the glb: its meshes)
	const total = sizes.get(MODEL_FILE);
	let head = await readBytes(`${folder}/${MODEL_FILE}`, `bytes=0-${GLB_HEADER - 1}`);
	const end = Math.min(glbJsonEnd(head), total);
	if (end > head.length) head = await readBytes(`${folder}/${MODEL_FILE}`, `bytes=0-${end - 1}`);
	const problem = slideFemModelProblem(head, total, manifest.meshes);
	if (problem) throw new SlideFemModelError(problem);
	return { folder, manifest, files };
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
	const resultsName = `fem_${model.version}.zip`;
	const resultsKey = `${base}/femResJson/${resultsName}`;
	const parquet = `${base}/femResParquet`;
	const row = (await getSlideModelRows(digitalTwin.id)).find((r) => r.slideId === scope);
	const stored = [...(await listObjects(`${base}/gltfFile`)), ...(await listObjects(`${base}/femResJson`))].map((o) => o.key);
	if (stored.length === 0) {
		const others = (await getSlideModels(digitalTwin))[scope]?.femModels ?? [];
		if (others.length >= MAX_FEM_MODELS) throw new SlideFemModelError(`The slide ${scope} already has ${MAX_FEM_MODELS} FEM models`);
	}
	const scene = (await listObjects(`${modelKeyBase(digitalTwin, scope)}/gltfFile`)).map((o) => o.key);
	const oldScene = scene.filter((key) => PIPELINE_SCENE_FILE.test(key.split("/").pop() ?? ""));
	const current = [modelKey, resultsKey].every((key) => stored.includes(key));
	if (current && stored.length === 2 && oldScene.length === 0) return false;

	const { folder, manifest, files } = await readIncoming(digitalTwin, model);
	const oldSet = (await readManifest(`${parquet}/${MANIFEST_FILE}`))?.path;
	// Both or none: the results of one model are not those of the other's mesh. The Parquet files first (nobody reads them
	// until the manifest names them)
	try {
		for (const name of files) await copyObject(`${folder}/${manifest.path}/${name}`, `${parquet}/${manifest.path}/${name}`);
		await copyObject(`${folder}/${ZIP_FILE}`, resultsKey);
		await copyObject(`${folder}/${MODEL_FILE}`, modelKey);
	} catch (error) {
		for (const key of [resultsKey, modelKey]) {
			if (!stored.includes(key)) await deleteBucketFile(key);
		}
		throw error;
	}
	for (const key of [...stored, ...oldScene]) {
		if (key !== modelKey && key !== resultsKey) await deleteBucketFile(key);
	}
	// The manifest, of the file as the bucket has it now: the viewers read the results from here on. The set that this one
	// replaces stays until the next, for who was reading it. If this fails, pipelines converts the .zip when it is told
	try {
		const [file] = await getBucketFolderInfoFileList(`${base}/femResJson`);
		const Body = JSON.stringify({ ...manifest, fileName: resultsName, date: file.lastModified, status: model.status, run: model.run });
		await s3Client.send(
			new PutObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: `${parquet}/${MANIFEST_FILE}`, Body, ContentType: "application/json" })
		);
		for (const { key } of await listObjects(parquet)) {
			const [first, inside] = key.slice(parquet.length + 1).split("/");
			const stays = inside === undefined ? first === MANIFEST_FILE : first === manifest.path || first === oldSet;
			if (!stays) await deleteBucketFile(key);
		}
	} catch (error) {
		logger.log("error", `The Parquet FEM results of the slide ${scope} of the digital twin ${digitalTwin.id} are left to pipelines: ${(error as Error).message}`);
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
