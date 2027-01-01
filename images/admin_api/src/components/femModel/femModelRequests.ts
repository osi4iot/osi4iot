import { FEM_MODEL_NAME as SLIDE_FEM_NAME, MODEL_SCOPE } from "../digitalTwin/slideModels";
import { FEM_JOB_MAX_SECONDS } from "../femJob/femJobService";
import { FEM_MODEL_NAME, IFemModelProblem, IPrepared, MAX_DRAFT_BYTES } from "./femModelDAL";

// the file of a model, as it is kept in the bucket
export const SOURCE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,150}\.(json|zip|glb|step|stp|brep|xao)$/i;
const MESH_HASH = /^[0-9a-f]{16,64}$/;
const MAX_PROBLEMS = 300;

// the name and the title of a model, or what is wrong with them
export const readNames = (body: unknown): { name: string; title: string } | string => {
	const { name, title = "" } = (body ?? {}) as { name?: unknown; title?: unknown };
	if (typeof name !== "string" || !FEM_MODEL_NAME.test(name)) return "name must have from 1 to 40 letters, digits, _ and -";
	if (typeof title !== "string" || title.length > 190) return "title must be a text of at most 190 characters";
	return { name, title: title.trim() };
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// what pipelines says of a version, or what is wrong with it
export const readPrepared = (body: unknown): IPrepared | string => {
	if (!isObject(body)) return "The body must be an object";
	const { revision = "", state, origin = "", meshHash = "", summary = {}, problems = [], error = "" } = body;
	if (state !== "ready" && state !== "invalid" && state !== "geometry" && state !== "failed") return "state must be ready, invalid, geometry or failed";
	if (typeof origin !== "string" || origin.length > 20) return "origin must be a text of at most 20 characters";
	if (typeof meshHash !== "string" || (state !== "failed" && !MESH_HASH.test(meshHash))) return "meshHash is not a hash";
	if (!isObject(summary) || !Array.isArray(problems) || typeof error !== "string") return "summary, problems or error are not valid";
	if (typeof revision !== "string") return "revision must be a text";
	if (body.meshing !== undefined && body.meshing !== null && !isObject(body.meshing)) return "meshing must be an object";
	return {
		revision,
		state,
		origin,
		meshHash,
		summary,
		problems: problems
			.filter(isObject)
			.slice(0, MAX_PROBLEMS)
			.map(
				(p): IFemModelProblem => ({
					level: p.level === "warning" ? "warning" : "error",
					...(p.path ? { path: String(p.path).slice(0, 500) } : {}),
					message: String(p.message ?? "").slice(0, 2000),
				})
			),
		error: error.slice(0, 4000),
		meshing: isObject(body.meshing) ? body.meshing : null,
		tooLarge: body.tooLarge === true,
	};
};

// the keys of a model that its mesh has (fem.IsMesh of fem_go_lib): they are not in its data
const MESH_KEYS = ["nodes", "elements", "elemType", "sets", "elementSets", "groups", "geometry", "mesh"];
export const REVISION = /^[0-9a-f]{16}$/;

export interface IDraftRequest {
	text: string;
	base: number; // 0: that of the draft there is, or the last version
	revision: string;
	check: boolean;
	meshing: unknown; // with the groups of a CAD file that were named since; undefined: as they are
}

// The body of a change of a draft: { data, meshing, revision, base, check }, revision that of the draft it was made on ("": none)
export const readDraft = (body: unknown): IDraftRequest | string => {
	const { data, meshing, revision = "", base = 0, check = true } = (isObject(body) ? body : {});
	if (!isObject(data)) return "data must be the data of the model, an object";
	const mesh = MESH_KEYS.filter((key) => key in data);
	if (mesh.length > 0) return `data has not the mesh of the model, which does not change here: ${mesh.join(", ")}`;
	if (revision !== "" && (typeof revision !== "string" || !REVISION.test(revision))) return "revision must be that of the draft";
	if (!Number.isSafeInteger(base) || (base as number) < 0) return "base must be a version of the model";
	if (typeof check !== "boolean") return "check must be true or false";
	const text = JSON.stringify(data);
	if (Buffer.byteLength(text) > MAX_DRAFT_BYTES) return `The data have more than ${MAX_DRAFT_BYTES / 1024 / 1024} MB: change them in the program of the model and import it`;
	return { text, revision, base: base as number, check, meshing };
};

// How a geometry is meshed (femmodel.Meshing of fem_go_lib, which checks what is in it): { scene } or { cad }
const MAX_MESHING_BYTES = 2 * 1024 * 1024;
export const readMeshing = (meshing: unknown, sourceName: string): Record<string, unknown> | string => {
	const kind = meshingKind(sourceName);
	if (!kind) return "The mesh of this model comes in its file: change it in its program and import it again";
	if (!isObject(meshing) || !isObject(meshing[kind]) || Object.keys(meshing).length !== 1) return `meshing must be { ${kind}: {…} }`;
	if (Buffer.byteLength(JSON.stringify(meshing)) > MAX_MESHING_BYTES) return "The groups of the geometry are too many";
	return meshing;
};
export const isCadFile = (name: string): boolean => /\.(step|stp|brep|xao)$/i.test(name);
export const meshingKind = (name: string): "scene" | "cad" | null => (isCadFile(name) ? "cad" : /\.glb$/i.test(name) ? "scene" : null);

export interface IRunTarget {
	slide: string; // "": the results are not shown yet
	fem: string;
}

// where the results of a run are shown: { slide, fem }
export const readTarget = (body: unknown, modelName: string): IRunTarget | string => {
	const { slide = "", fem = modelName } = (isObject(body) ? body : {});
	if (typeof slide !== "string" || (slide !== "" && !MODEL_SCOPE.test(slide))) return "slide must be the id of a slide, or <slide id>:<frame id>";
	if (typeof fem !== "string" || !SLIDE_FEM_NAME.test(fem)) return "fem is the name of the results in the slide: letters, digits, _ and -, at most 40";
	return { slide, fem };
};

export interface IRunRequest extends IRunTarget {
	version: number;
	maxSeconds: number;
	parameters: unknown; // checked with those of the version (femModelParameters.ts)
	repeat: string; // the run whose version and values are calculated again, in place of these
}

// { version, parameters, slide, fem, maxSeconds } or { repeat, slide, fem, maxSeconds }
export const readRun = (body: unknown, modelName: string): IRunRequest | string => {
	const target = readTarget(body, modelName);
	if (typeof target === "string") return target;
	const { version, maxSeconds = 0, parameters, repeat = "" } = body as Record<string, unknown>;
	if (typeof repeat !== "string" || (repeat !== "" && (version !== undefined || parameters !== undefined))) return "repeat is the id of a run, in place of version and parameters";
	if (repeat === "" && !Number.isSafeInteger(version) || (version as number) < 1) return "version must be a saved version of the model";
	if (!Number.isSafeInteger(maxSeconds) || (maxSeconds as number) < 0 || (maxSeconds as number) > FEM_JOB_MAX_SECONDS) {
		return `maxSeconds must be a whole number of seconds, at most ${FEM_JOB_MAX_SECONDS} (0: that of the server)`;
	}
	return { ...target, version: (version as number) ?? 0, maxSeconds: maxSeconds as number, parameters, repeat };
};
