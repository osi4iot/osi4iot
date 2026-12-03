import { describe, expect, it } from "vitest";
import * as THREE from "three";
import Lut from "../Utils/Lut";
import { FEM_SHADE_MIN, FemResultMaterial, femLutBytes, femNormalized } from "./femResultMaterial";

describe("the material of the FEM results", () => {
    it("normalises the values to the colour scale, clamped", () => {
        expect(femNormalized(5, 0, 10)).toBe(0.5);
        expect(femNormalized(-3, -4, 0)).toBe(0.25);
        expect(femNormalized(-1, 0, 10)).toBe(0);
        expect(femNormalized(11, 0, 10)).toBe(1);
        expect(femNormalized(NaN, 0, 10)).toBe(0);
        // a scale without width
        expect(femNormalized(3, 2, 2)).toBe(0);
    });

    it("has the table of the legend, in sRGB: blue at the minimum and red at the maximum", () => {
        const lut = new Lut("rainbow", 256);
        const bytes = femLutBytes(lut.lut);
        expect(bytes.length).toBe(4 * lut.lut.length);
        expect(Array.from(bytes.slice(0, 4))).toEqual([0, 0, 255, 255]);
        const last = bytes.length - 4;
        expect(bytes[last]).toBe(255);
        expect(bytes[last + 2]).toBeLessThan(5);
        // the middle is green
        const mid = 4 * Math.floor(lut.lut.length / 2);
        expect(bytes[mid + 1]).toBeGreaterThan(240);
        expect(bytes[mid] + bytes[mid + 2]).toBeLessThan(20);
    });

    it("takes the opacity and the highlight as the other materials, and is compiled again only for the transparency", () => {
        const m = new FemResultMaterial(new Lut("rainbow", 256).lut);
        expect(m.toneMapped).toBe(false);
        expect(m.side).toBe(THREE.DoubleSide);
        expect(m.uniforms.shadeMin.value).toBe(FEM_SHADE_MIN);
        m.opacity = 0.4;
        m.emissive = new THREE.Color(0x333333);
        m.onBeforeRender();
        expect(m.uniforms.opacity.value).toBe(0.4);
        expect((m.uniforms.emissive.value as THREE.Color).getHex()).toBe(0x333333);

        m.transparent = true;
        m.needsUpdate = true;
        const version = m.version;
        m.needsUpdate = true;
        expect(m.version).toBe(version);
        m.transparent = false;
        m.needsUpdate = true;
        expect(m.version).toBe(version + 1);
        m.dispose();
    });
});
