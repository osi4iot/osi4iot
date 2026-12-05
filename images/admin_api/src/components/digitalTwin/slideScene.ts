// The scene that a pipeline saves in a slide: the model an AI agent built in Blender (pipelines
// nodes/aiAgentBlenderScene.go), when an Editor or Admin of the group asks for it in the chat:
//
//   PUT /digital_twin_slide_scene/:groupId/:digitalTwinId?slide=<scope>   body { version, glb (base64) }
//
// The agent also opens the scene of a slide in Blender to change it (GET: { fileName, data (base64) }, or no fileName
// when the slide has none), and when the scene of the conversation linked to a slide is left empty the slide is left
// without it (DELETE: { removed }).
//
// Only the pipelines' service account calls it, after checking the role of the user who asked. It replaces the
// slide's scene (gltfFile, slideModels.ts) as an upload from the Viewer does, and removes the FEM results of the FEM
// objects of the old scene (they are of its meshes); the FEM models over the scene stay. The objects of the scene may
// point at the asset's sensors (extras.sensorRef, as the uploaded models): the twin is linked to them.
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import process_env from "../../config/api_config";
import natsClient from "../../config/natsConfig";
import s3Client from "../../config/s3Config";
import IGroup from "../group/interfaces/Group.interface";
import { IViewerLayout } from "../viewerLayout/viewerLayoutValidation";
import IDigitalTwin from "./digitalTwin.interface";
import { deleteBucketFile, removeFilesFromBucketFolder, verifyAndCorrectDigitalTwinReferences } from "./digitalTwinDAL";
import { missingSensorsRef, modelTypeOf, removeModel } from "./digitalTwinParts";
import UpdateDigitalTwinDto from "./digitalTwinUpdate.dto";
import { listObjects, modelKeyBase, refreshTwinFromModels, removePrefix, setSlideModelRow } from "./slideModels";

export const SLIDE_SCENE_MAX_BYTES = 50 * 1024 * 1024;
// the name of a scene saved so (not fem_<version>.glb: that name is of the FEM models that pipelines saved as the
// scene before FEM models went over it, and saveSlideFemModel removes them)
export const sceneFileName = (version: string): string => `blender_${version}.glb`;

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

export interface ISlideScene {
	version: string;
	glb: Buffer;
	sensorsRef: string[];
}

// the sensors that a glTF document points at, as the Viewer reads them (frontend tools/modelSensorsRef.ts)
const sensorsRefOf = (doc: Obj): string[] => {
	const refs: string[] = [];
	const add = (ref: unknown) => {
		if (typeof ref === "string" && ref && !refs.includes(ref)) refs.push(ref);
	};
	for (const node of Array.isArray(doc.nodes) ? doc.nodes : []) {
		const extras = isObj(node) && isObj(node.extras) ? node.extras : null;
		if (!extras) continue;
		if (extras.type === "sensor") add(extras.sensorRef);
		if (extras.clipSensorRef !== undefined) add(extras.clipSensorRef);
	}
	return refs;
};

// the body of the request, or what is wrong in it
export const readSlideScene = (body: unknown): ISlideScene | string => {
	const b = (body ?? {}) as { version?: unknown; glb?: unknown };
	if (typeof b.version !== "string" || !/^[0-9a-f]{16}$/.test(b.version)) return "version must have 16 hexadecimal digits";
	if (typeof b.glb !== "string") return "glb must be a binary glTF in base64";
	const glb = Buffer.from(b.glb, "base64");
	if (glb.length > SLIDE_SCENE_MAX_BYTES) return `the scene has ${(glb.length / 1048576).toFixed(1)} MB: a slide admits ${SLIDE_SCENE_MAX_BYTES / 1048576} MB`;
	if (glb.length < 20 || glb.readUInt32LE(0) !== GLB_MAGIC || glb.readUInt32LE(4) !== 2) return "the glb is not a binary glTF 2.0";
	if (glb.readUInt32LE(8) !== glb.length) return "the glb is not complete";
	const size = glb.readUInt32LE(12);
	if (glb.readUInt32LE(16) !== JSON_CHUNK || 20 + size > glb.length) return "the glb is not complete";
	let doc: unknown;
	try {
		doc = JSON.parse(glb.toString("utf8", 20, 20 + size));
	} catch {
		return "the glb has no valid JSON";
	}
	if (!isObj(doc) || !Array.isArray(doc.nodes) || doc.nodes.length === 0) return "the glb has no objects";
	// nothing is read from elsewhere
	for (const list of [doc.buffers, doc.images]) {
		if (Array.isArray(list) && list.some((x) => isObj(x) && x.uri !== undefined)) return "the glb refers to other files";
	}
	return { version: b.version, glb, sensorsRef: sensorsRefOf(doc) };
};

// why a pipeline cannot save a scene in this scope of the saved layout (null: it can): the slide, or its frame, must
// have a 3D Model panel
export const sceneScopeProblem = (layout: IViewerLayout | null, scope: string): string | null => {
	const [slideId, frame] = scope.split(":");
	const slide = layout?.slides.find((s) => s.id === slideId);
	if (!slide) return `The Viewer has no slide ${slideId} in the layout saved for the group`;
	if (!slide.panels.some((p) => p.type === "model" && (p.frame ?? undefined) === frame)) return `The slide ${scope} has no 3D Model panel`;
	return null;
};

// Saves it as the scene of the slide. false: the slide already has it. An Error: the scene points at sensors that the
// asset does not have.
export const saveSlideScene = async (group: IGroup, digitalTwin: IDigitalTwin, scope: string, scene: ISlideScene): Promise<boolean> => {
	const missing = await missingSensorsRef(digitalTwin.assetId, scene.sensorsRef);
	if (missing.length) throw new Error(`The asset has no sensor with the reference: ${missing.join(", ")}`);
	const base = modelKeyBase(digitalTwin, scope);
	const fileName = sceneFileName(scene.version);
	const key = `${base}/gltfFile/${fileName}`;
	const stored = (await listObjects(`${base}/gltfFile`)).map((o) => o.key);
	if (stored.length === 1 && stored[0] === key) return false;

	await s3Client.send(
		new PutObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: key, Body: scene.glb, ContentType: "model/gltf-binary" })
	);
	for (const old of stored) {
		if (old !== key) await deleteBucketFile(old);
	}
	// the FEM results of the old scene's FEM objects: of its meshes
	await removeFilesFromBucketFolder(`${base}/femResJson`);
	await removePrefix(`${base}/femResParquet`);
	await setSlideModelRow(digitalTwin.id, scope, fileName, scene.sensorsRef);
	await refreshTwinFromModels(digitalTwin);
	await verifyAndCorrectDigitalTwinReferences(group, { ...digitalTwin, type: modelTypeOf(fileName) } as IDigitalTwin & UpdateDigitalTwinDto);
	await natsClient.jsPublish("femResults", "delete", digitalTwin.id, {
		groupId: digitalTwin.groupId,
		digitalTwinId: digitalTwin.id,
		slideId: scope,
	});
	return true;
};

// The scene of a slide, to open it in Blender: its file (a .glb, or a .gltf with its data inside). null: it has none.
export const readSlideSceneFile = async (digitalTwin: IDigitalTwin, scope: string): Promise<{ fileName: string; data: Buffer } | null> => {
	const stored = await listObjects(`${modelKeyBase(digitalTwin, scope)}/gltfFile`);
	const file = stored.find((o) => /\.(glb|gltf)$/i.test(o.key));
	if (!file) return null;
	if (file.size > SLIDE_SCENE_MAX_BYTES) throw new Error(`the scene of the slide has ${(file.size / 1048576).toFixed(1)} MB: Blender opens up to ${SLIDE_SCENE_MAX_BYTES / 1048576} MB`);
	const object = await s3Client.send(new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: file.key }));
	const bytes = await object.Body?.transformToByteArray();
	if (!bytes) throw new Error("the scene of the slide could not be read");
	return { fileName: file.key.slice(file.key.lastIndexOf("/") + 1), data: Buffer.from(bytes) };
};

// Leaves the slide without its scene, as the Viewer's "remove the 3D model" (its FEM models stay). false: it had none.
export const removeSlideScene = async (digitalTwin: IDigitalTwin, scope: string): Promise<boolean> => {
	const stored = await listObjects(`${modelKeyBase(digitalTwin, scope)}/gltfFile`);
	if (stored.length === 0) return false;
	await removeModel(digitalTwin, scope);
	return true;
};
