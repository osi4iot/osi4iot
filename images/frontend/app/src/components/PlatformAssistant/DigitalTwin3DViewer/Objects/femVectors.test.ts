import { describe, expect, it } from "vitest";
import type { FemResultData } from "./femDisplay";
import { nodalArrows, principalSegments } from "./femVectors";

const field = (name: string, array: number[], location: string) => ({ numberOfModes: 1, defaultModalValues: [1], resultLocation: location, modalValues: { [`${name}__1`]: { array } } });
// a triangle in the horizontal plane of the scene (its normal is +y), the model with z up
const positions = [0, 0, 0, 0, 0, 1, 1, 0, 0];
const data = (n: number[], q: number[]): FemResultData => ({
    metadata: {
        resultFields: [
            { resultName: "R", units: "N", minValue: 0, maxValue: 1, vector: { kind: "force", of: { x: "Rx", z: "Rz" } } },
            { resultName: "N1", units: "N/m", minValue: 0, maxValue: 1, vector: { kind: "principalMax", of: { xx: "Nx", yy: "Ny", xy: "Nxy" } } },
            { resultName: "N2", units: "N/m", minValue: 0, maxValue: 1, vector: { kind: "principalMin", of: { xx: "Nx", yy: "Ny", xy: "Nxy" } } },
        ],
        axes: [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
    },
    meshResults: [
        {
            name: "m",
            elemConnectivities: { array: [1, 2, 3] },
            localX: [1, 0, 0],
            resultFields: {
                Rx: field("Rx", [0, 0, 0], "OnNodes"),
                Rz: field("Rz", q, "OnNodes"),
                ...Object.fromEntries(["Nx", "Ny", "Nxy"].map((name, i) => [name, field(name, Array(3).fill(n[i]), "OnGaussPoints")])),
            },
        },
    ],
});

describe("the results drawn with arrows", () => {
    it("puts an arrow at each node with a reaction, in the axes of the model", () => {
        const arrows = nodalArrows(data([0, 0, 0], [-5, 0, 10]), 0, "R", undefined, positions);
        expect(arrows).toEqual([
            { at: [0, 0, 0], direction: [0, -1, 0], size: 5 },
            { at: [1, 0, 0], direction: [0, 1, 0], size: 10 },
        ]);
    });

    it("puts one arrow in the middle of each section of a bar", () => {
        const d = data([0, 0, 0], [6, 6, 8]);
        d.meshResults[0].rings = [0, 0, 1];
        expect(nodalArrows(d, 0, "R", undefined, positions)).toEqual([
            { at: [0, 0, 0.5], direction: [0, 1, 0], size: 6 },
            { at: [1, 0, 0], direction: [0, 1, 0], size: 8 },
        ]);
    });

    it("draws a principal value along its direction, outwards if it pulls and inwards if it pushes", () => {
        // pure shear: 45° from x, whose y is normal × x = −z of the scene
        const d = data([0, 0, 2], [0, 0, 0]);
        const along = (result: string) => {
            const s = principalSegments(d, 0, result, undefined, positions);
            // on both faces, a line and two heads of two strokes
            expect(s.length).toBe(2 * 5 * 6);
            const u = [s[3] - s[0], s[4] - s[1], s[5] - s[2]];
            const centre = [(s[0] + s[3]) / 2, (s[1] + s[4]) / 2, (s[2] + s[5]) / 2];
            const far = (i: number) => Math.hypot(s[i] - centre[0], s[i + 1] - centre[1], s[i + 2] - centre[2]);
            // the point of the first head, and its back
            return { slope: u[2] / u[0], outwards: far(6) > far(9) };
        };
        const [a, b] = [along("N1"), along("N2")];
        expect(a.slope).toBeCloseTo(-1, 5);
        expect(a.outwards).toBe(true);
        expect(b.slope).toBeCloseTo(1, 5);
        expect(b.outwards).toBe(false);
        expect(principalSegments(data([0, 0, 0], [0, 0, 0]), 0, "N1", undefined, positions).length).toBe(0);
    });
});
