import { FEM_MODEL_NAME, IFemModelProblem, IPrepared } from "./femModelDAL";

// the file of a model, as it is kept in the bucket
export const SOURCE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,150}\.(json|zip)$/i;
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
	const { state, origin = "", meshHash = "", summary = {}, problems = [], error = "" } = body;
	if (state !== "ready" && state !== "invalid" && state !== "failed") return "state must be ready, invalid or failed";
	if (typeof origin !== "string" || origin.length > 20) return "origin must be a text of at most 20 characters";
	if (typeof meshHash !== "string" || (state !== "failed" && !MESH_HASH.test(meshHash))) return "meshHash is not a hash";
	if (!isObject(summary) || !Array.isArray(problems) || typeof error !== "string") return "summary, problems or error are not valid";
	return {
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
	};
};
