// What the Viewer takes for granted in a model of finite elements and its results (fem_go_lib fem/FORMAT.md, "Viewer
// export"): checked before they replace those of a slide (slideFemModel.ts), because the Viewer would fail with them.

// of the glb and the .zip of its results (the same in pipelines function_library/fem_slide.go)
export const SLIDE_FEM_MODEL_MAX_BYTES = 2 * 1024 * 1024 * 1024;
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
const meshesOfGlb = (glb: Buffer, total: number): Mesh[] | string => {
	if (glb.length < 20 || glb.readUInt32LE(0) !== GLB_MAGIC || glb.readUInt32LE(4) !== 2) return "the glb is not a binary glTF 2.0";
	if (glb.readUInt32LE(8) !== total) return "the glb is not complete";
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

// The JSON of a glb, from its beginning (at least GLB_HEADER bytes): where it ends
export const GLB_HEADER = 20;
export const glbJsonEnd = (head: Buffer): number => (head.length < GLB_HEADER ? 0 : GLB_HEADER + head.readUInt32LE(12));

// What is wrong in a model and its results (null: nothing). head: the beginning of the glb, up to the end of its JSON;
// size: that of the whole file; meshes: those of the manifest.json of its results, which are of the vertices of the glb, in
// order (the Parquet files are written by pipelines, which converts them again if something is missing)
export const slideFemModelProblem = (head: Buffer, size: number, meshes: unknown): string | null => {
	const given = meshesOfGlb(head, size);
	if (typeof given === "string") return given;
	if (!Array.isArray(meshes) || meshes.length !== given.length) return "the results must have the meshes of the glb, in the same order";
	for (const [i, mesh] of given.entries()) {
		const info: unknown = meshes[i];
		if (!isObj(info) || info.name !== mesh.name) return `the results must have the meshes of the glb, in the same order (${mesh.name})`;
		if (3 * Number(info.numElems) !== mesh.vertices) return `the mesh ${mesh.name}: its results are not of its ${mesh.vertices} vertices`;
	}
	return null;
};
