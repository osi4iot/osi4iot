import { describe, expect, it } from "vitest";
import { Document, WebIO } from "@gltf-transform/core";
import { splitSceneFem } from "./femSplit";

// a scene with a building, a sensor (an empty node) and a slab inside a group moved 10 in x (a FEM object)
const sceneGlb = async (): Promise<Uint8Array> => {
    const doc = new Document();
    const buffer = doc.createBuffer();
    const triangle = (name: string) => {
        const position = doc
            .createAccessor(`${name}_pos`)
            .setType("VEC3")
            .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]))
            .setBuffer(buffer);
        const prim = doc.createPrimitive().setAttribute("POSITION", position).setMaterial(doc.createMaterial(`${name}_mat`));
        return doc.createMesh(name).addPrimitive(prim);
    };
    const building = doc.createNode("building").setMesh(triangle("building")).setExtras({ type: "generic" });
    const sensor = doc.createNode("sensor").setExtras({ type: "sensor", sensorRef: "t1" });
    const slab = doc.createNode("slab").setMesh(triangle("slab")).setExtras({ type: "femObject" }).setTranslation([0, 2, 0]);
    const group = doc.createNode("floor").setTranslation([10, 0, 0]).addChild(slab);
    doc.createScene("scene").addChild(building).addChild(sensor).addChild(group);
    return new WebIO().writeBinary(doc);
};

describe("separating the FEM from the scene", () => {
    it("the scene keeps everything but its FEM objects; the FEM model has them alone, at the top level where they were", async () => {
        const split = await splitSceneFem(await sceneGlb());
        expect(split?.count).toBe(1);
        const io = new WebIO();
        const scene = await io.readBinary(split!.scene);
        const names = scene.getRoot().listNodes().map((n) => n.getName());
        expect(names.sort()).toEqual(["building", "floor", "sensor"]);
        expect(scene.getRoot().listMeshes().map((m) => m.getName())).toEqual(["building"]);
        // the empty node of the sensor and its extras stay
        expect(scene.getRoot().listNodes().find((n) => n.getName() === "sensor")?.getExtras()).toEqual({ type: "sensor", sensorRef: "t1" });

        const fem = await io.readBinary(split!.fem);
        const top = fem.getRoot().listScenes()[0].listChildren();
        expect(top.map((n) => n.getName())).toEqual(["slab"]);
        expect(top[0].getExtras()).toEqual({ type: "femObject" });
        expect(top[0].getTranslation()).toEqual([10, 2, 0]);
        expect(fem.getRoot().listMeshes().map((m) => m.getName())).toEqual(["slab"]);
        // its vertices, in their order
        expect(Array.from(top[0].getMesh()!.listPrimitives()[0].getAttribute("POSITION")!.getArray()!)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    });

    it("a scene without FEM objects has nothing to separate", async () => {
        const doc = new Document();
        doc.createScene("s").addChild(doc.createNode("empty"));
        expect(await splitSceneFem(await new WebIO().writeBinary(doc))).toBeNull();
    });
});
