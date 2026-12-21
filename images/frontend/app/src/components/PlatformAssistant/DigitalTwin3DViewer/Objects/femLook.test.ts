import { describe, expect, it } from "vitest";
import { FEM_MATERIALS, femLookOf, sameFemLook, sanitizeFemLook, withFemLooks } from "./femLook";
import { barCoords, grainCoords } from "./femTextureCoords";
import { femMaterialColor, femMaterialGrain, femMaterialOpacity, FemMaterial } from "./femMaterials";

describe("the look of the FEM meshes", () => {
    it("takes what is chosen in the session over what is saved, and an empty value as the default", () => {
        const saved = { material: "concrete" as const, color: "#aabbcc", showBarSections: true };
        expect(femLookOf(undefined, saved)).toEqual(saved);
        expect(femLookOf({ material: "steel", textureScale: 1 }, saved)).toEqual({ ...saved, material: "steel", textureScale: 1 });
        expect(femLookOf({ material: "", color: "", showBarSections: false }, saved)).toEqual({});
        expect(sanitizeFemLook({ material: "gold", color: "#12345", textureScale: 0 })).toBeUndefined();
        const options = { a: { hide: false, color: "" }, b: { hide: true } };
        expect(withFemLooks(options, { a: { color: "#000000" }, b: { material: "glass" } })).toEqual({ a: { hide: false }, b: { hide: true, material: "glass" } });
        expect(withFemLooks(options, undefined)).toBe(options);
        expect(sameFemLook({ textureScale: 0 }, {})).toBe(true);
        expect(sameFemLook({ material: "steel" }, {})).toBe(false);
    });

    it("has a material of three.js for each one", () => {
        for (const name of FEM_MATERIALS) {
            const m = new FemMaterial(name);
            expect(m.customProgramCacheKey()).toBe(`fem-${name}`);
            const shader: any = { uniforms: {}, vertexShader: "#include <common>\n#include <begin_vertex>", fragmentShader: "#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>" };
            m.onBeforeCompile(shader);
            expect(shader.fragmentShader).toContain("femSurface");
            expect(shader.vertexShader).toContain("vFemTexture = femTexture");
            expect(shader.uniforms.femTextureScale.value).toBe(1);
        }
        expect(femMaterialGrain("timber") && !femMaterialGrain("concrete")).toBe(true);
        expect([femMaterialOpacity("glass"), femMaterialOpacity("steel"), femMaterialOpacity(undefined)]).toEqual([0.3, 1, 1]);
        expect(femMaterialColor(undefined)).toBe("#cccccc");
    });

    it("lays the grain along each bar, with y along the larger side of its section", () => {
        // a bar along z of the scene, 0.2 wide in x and 0.4 deep in y: two sections of four points, two of its faces
        const square = (z: number) => [[-0.1, -0.2, z], [0.1, -0.2, z], [0.1, 0.2, z], [-0.1, 0.2, z]];
        const points = [...square(0), ...square(3)];
        const triangles = [0, 1, 2, 3].flatMap((k) => [[k, (k + 1) % 4, 4 + ((k + 1) % 4)], [k, 4 + ((k + 1) % 4), 4 + k]]);
        const index = triangles.flat().map((p) => p + 1);
        const positions = index.flatMap((p) => points[p - 1]);
        const coords = barCoords(positions, { elemConnectivities: { array: index }, rings: [0, 0, 0, 0, 1, 1, 1, 1] });
        const at = (i: number) => Array.from(coords.slice(3 * i, 3 * i + 3)).map((v) => Math.round(v * 1000) / 1000 + 0);
        // the second vertex is point 1 (0.1, -0.2, 0) and the third point 5 (0.1, -0.2, 3)
        expect([at(1)[0], at(2)[0]].map(Math.abs)).toEqual([0, 3]);
        expect(Math.abs(at(1)[1])).toBeCloseTo(0.2);
        expect(Math.abs(at(1)[2])).toBeCloseTo(0.1);
        // a mesh that is not of bars: along its longest side
        expect(Array.from(grainCoords([0, 0, 0, 0, 0, 5, 1, 2, 0]))).toEqual([0, 0, 0, 5, 0, 0, 0, 2, 1]);
    });
});
