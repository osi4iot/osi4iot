// "Separate the FEM from the scene" (Files tab): a scene with FEM objects of its own (those of before the FEM models,
// femModels.ts) becomes two .glb files, without losing anything else of it (glTF-Transform reads and writes every
// extension the platform's models use): the scene without its FEM objects, and a FEM model with them alone, at the top
// level and where they were in the world. Their results stay valid: the vertices of their meshes keep their order.
import { Document, Node, WebIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { prune } from "@gltf-transform/functions";

const isFemObject = (node: Node) => (node.getExtras() as { type?: unknown } | undefined)?.type === "femObject";

// the FEM objects of a document, the outermost ones (one inside another goes with it)
const femObjectsOf = (doc: Document): Node[] => {
    const out: Node[] = [];
    const visit = (node: Node) => {
        if (isFemObject(node)) out.push(node);
        else node.listChildren().forEach(visit);
    };
    for (const scene of doc.getRoot().listScenes()) scene.listChildren().forEach(visit);
    return out;
};

const io = () => new WebIO().registerExtensions(ALL_EXTENSIONS);

// a node and everything under it
const disposeTree = (node: Node) => {
    node.listChildren().forEach(disposeTree);
    node.dispose();
};

// only what nothing uses any more goes: every vertex attribute, index, empty node and texture of what stays is kept
const pruneUnused = () => prune({ keepLeaves: true, keepAttributes: true, keepIndices: true, keepSolidTextures: true });

export interface FemSplit {
    scene: Uint8Array;
    fem: Uint8Array;
    // the FEM objects taken out
    count: number;
}

// The scene (a .glb) without its FEM objects, and the FEM model with them; null when it has none
export const splitSceneFem = async (glb: Uint8Array): Promise<FemSplit | null> => {
    const sceneDoc = await io().readBinary(glb);
    const femInScene = femObjectsOf(sceneDoc);
    if (femInScene.length === 0) return null;
    for (const node of femInScene) disposeTree(node);
    await sceneDoc.transform(pruneUnused());

    const femDoc = await io().readBinary(glb);
    const femObjects = new Set(femObjectsOf(femDoc));
    for (const scene of femDoc.getRoot().listScenes()) {
        // each FEM object at the top level, where it was in the world
        for (const node of femObjects) {
            const world = node.getWorldMatrix();
            for (const parent of node.listParents()) {
                if (parent instanceof Node) parent.removeChild(node);
            }
            node.setMatrix(world);
            if (!scene.listChildren().includes(node)) scene.addChild(node);
        }
        // the rest goes
        for (const child of scene.listChildren()) {
            if (!femObjects.has(child)) disposeTree(child);
        }
    }
    // the animations of the scene go with it
    for (const animation of femDoc.getRoot().listAnimations()) {
        if (animation.listChannels().every((ch) => !ch.getTargetNode() || !femObjects.has(ch.getTargetNode() as Node))) animation.dispose();
    }
    await femDoc.transform(pruneUnused());
    return { scene: await io().writeBinary(sceneDoc), fem: await io().writeBinary(femDoc), count: femInScene.length };
};
