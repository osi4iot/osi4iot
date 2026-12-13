// What the Viewer takes for granted in a model of finite elements and its results (pipelines fem/FORMAT.md, "Viewer
// export"): checked before they replace those of a slide (slideFemModel.ts), because the Viewer would fail with them.

export const SLIDE_FEM_MODEL_MAX_BYTES = 50 * 1024 * 1024;
const MIN_VERTICES = 256;
const MAX_MESHES = 100;

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

interface Mesh {
	name: string;
	vertices: number;
}

// the femObjects of a binary glTF, in order; or what is wrong in it
const meshesOfGlb = (glb: Buffer): Mesh[] | string => {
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
	if (!isObj(doc) || !Array.isArray(doc.nodes) || !Array.isArray(doc.meshes) || !Array.isArray(doc.accessors)) return "the glb has no meshes";
	// nothing is read from elsewhere
	for (const list of [doc.buffers, doc.images]) {
		if (Array.isArray(list) && list.some((b) => isObj(b) && b.uri !== undefined)) return "the glb refers to other files";
	}
	const meshes: Mesh[] = [];
	for (const node of doc.nodes) {
		// its nodes are the meshes: no sensors, assets or animations, which the twin would have to know
		const extras = isObj(node) && isObj(node.extras) ? node.extras : {};
		if (!isObj(node) || extras.type !== "femObject" || Object.keys(extras).length !== 1) return "every object of the glb must be a femObject";
		const primitives: unknown = doc.meshes[node.mesh]?.primitives;
		if (!Array.isArray(primitives) || primitives.length !== 1) return "every object of the glb must be one mesh";
		if (primitives[0]?.indices !== undefined) return "the meshes must not share vertices (no indices)";
		const vertices: unknown = doc.accessors[primitives[0]?.attributes?.POSITION]?.count;
		if (!Number.isInteger(vertices)) return "a mesh of the glb has no vertices";
		meshes.push({ name: String(node.name ?? ""), vertices: vertices as number });
	}
	if (meshes.length === 0 || meshes.length > MAX_MESHES) return `the glb must have between 1 and ${MAX_MESHES} meshes`;
	return meshes;
};

const numbers = (v: unknown): v is number[] => Array.isArray(v) && v.every((x) => typeof x === "number" && Number.isFinite(x));

// what is wrong in the results of one mesh
const meshProblem = (raw: unknown, mesh: Mesh, fields: string[], modes: { n: number }): string | null => {
	const where = `the mesh ${mesh.name}`;
	if (!isObj(raw) || raw.name !== mesh.name) return `the results must have the meshes of the glb, in the same order (${mesh.name})`;
	const points: unknown = raw.elemConnectivities?.array;
	if (!Array.isArray(points) || points.length !== mesh.vertices) return `${where}: its results are not of its ${mesh.vertices} vertices`;
	let last = 0;
	for (const p of points) {
		if (!Number.isInteger(p) || p < 1) return `${where}: the points of its vertices are whole numbers from 1`;
		last = Math.max(last, p);
	}
	for (const field of fields) {
		const values: unknown = raw.resultFields?.[field];
		if (!isObj(values)) return `${where}: it has no values of ${field}`;
		if (values.resultLocation !== "OnNodes" && values.resultLocation !== "OnGaussPoints") return `${where}: ${field} has no location`;
		if (modes.n === 0) modes.n = Number(values.numberOfModes);
		if (!Number.isInteger(modes.n) || modes.n < 1 || values.numberOfModes !== modes.n) return `${where}: ${field} does not have the same modes as the others`;
		if (!numbers(values.defaultModalValues) || values.defaultModalValues.length !== modes.n) return `${where}: ${field} needs a default value per mode`;
		const size = values.resultLocation === "OnNodes" ? last : mesh.vertices;
		const arrays = isObj(values.modalValues) ? values.modalValues : {};
		for (let k = 1; k <= modes.n; k++) {
			const list: unknown = arrays[`${field}__${k}`]?.array;
			if (!numbers(list) || list.length < size) return `${where}: the values of ${field}, mode ${k}, are missing or not numbers`;
		}
	}
	return null;
};

const sizeProblem = (size: number): string | null =>
	size > SLIDE_FEM_MODEL_MAX_BYTES
		? `the model and its results have ${(size / 1024 / 1024).toFixed(1)} MB: the most is ${SLIDE_FEM_MODEL_MAX_BYTES / 1024 / 1024} MB`
		: null;

// the same, with the results in a .zip: what is inside is for pipelines
export const slideFemZipProblem = (glb: Buffer, zip: Buffer): string | null => {
	const large = sizeProblem(glb.length + zip.length);
	if (large) return large;
	const meshes = meshesOfGlb(glb);
	if (typeof meshes === "string") return meshes;
	// "PK\x03\x04"
	return zip.length > 22 && zip.readUInt32LE(0) === 0x04034b50 ? null : "resultsZip is not a .zip";
};

// what is wrong in a model and its results (null: nothing)
export const slideFemModelProblem = (glb: Buffer, results: unknown): string | null => {
	const large = sizeProblem(glb.length + Buffer.byteLength(JSON.stringify(results ?? null)));
	if (large) return large;
	const meshes = meshesOfGlb(glb);
	if (typeof meshes === "string") return meshes;
	if (!isObj(results) || !isObj(results.metadata) || !Array.isArray(results.metadata.resultFields)) return "the results have no metadata";
	const { resultFields, deformationFields, deformationSigns } = results.metadata;
	const fields: string[] = [];
	for (const f of resultFields as unknown[]) {
		if (!isObj(f) || typeof f.resultName !== "string") return "a field of the results has no name";
		if (!numbers([f.minValue, f.maxValue]) || !(Math.fround(f.maxValue) > Math.fround(f.minValue))) return `the range of ${f.resultName} is empty`;
		// calculated from others once the states are added up: it has no values of its own
		if (!isObj(f.derived)) fields.push(f.resultName);
	}
	if (fields.length === 0) return "the results have no fields";
	// none: a model that does not move (the stresses in cross sections)
	if (
		!Array.isArray(deformationFields) ||
		(deformationFields.length !== 3 && deformationFields.length !== 0) ||
		!deformationFields.every((f) => fields.includes(f))
	) {
		return "deformationFields must have three fields of the results, or none";
	}
	// optional: the sign of each deformation field (go.fem: [1, -1, 1])
	if (
		deformationSigns !== undefined &&
		(!Array.isArray(deformationSigns) ||
			deformationSigns.length !== deformationFields.length ||
			!deformationSigns.every((s) => s === 1 || s === -1))
	) {
		return "deformationSigns must be 1 or -1 for each deformation field";
	}
	if (!Array.isArray(results.meshResults) || results.meshResults.length !== meshes.length) return "the results do not have the meshes of the glb";
	const modes = { n: 0 };
	for (const [i, mesh] of meshes.entries()) {
		if (mesh.vertices < MIN_VERTICES || mesh.vertices % 3 !== 0) return `the mesh ${mesh.name} must have triangles, and at least ${MIN_VERTICES} vertices`;
		const problem = meshProblem(results.meshResults[i], mesh, fields, modes);
		if (problem) return problem;
	}
	return null;
};
