import { describe, expect, it } from "vitest";
import { localAxesSegments } from "./FemLocalAxes";

describe("the local axes of the shells", () => {
    it("draw an arrow for x (red), y (green) and z (blue, the normal) at the centre of each element", () => {
        // a triangle in the plane xy, counterclockwise (its normal is +z), and its local x along x
        const { points, colors } = localAxesSegments([0, 0, 0, 1, 0, 0, 0, 1, 0], [1, 0, 0]);
        // three arrows of three segments (the shaft and the two strokes of the head), of two points
        expect(points.length).toBe(3 * 3 * 2 * 3);
        const shaft = (axis: number) => {
            const p = Array.from(points.slice(18 * axis, 18 * axis + 6));
            return [p[3] - p[0], p[4] - p[1], p[5] - p[2]];
        };
        const [x, y, z] = [shaft(0), shaft(1), shaft(2)];
        expect(x[0]).toBeGreaterThan(0);
        expect(Math.abs(x[1]) + Math.abs(x[2])).toBeLessThan(1e-9);
        expect(y[1]).toBeGreaterThan(0);
        expect(z[2]).toBeGreaterThan(0);
        // red, green, blue
        expect(colors[0]).toBeGreaterThan(colors[1]);
        expect(colors[18 + 1]).toBeGreaterThan(colors[18]);
        expect(colors[36 + 2]).toBeGreaterThan(colors[36]);
        // an x out of the plane is projected on it; a triangle without area has none
        expect(localAxesSegments([0, 0, 0, 1, 0, 0, 0, 1, 0], [1, 0, 5]).points.length).toBe(54);
        expect(localAxesSegments([0, 0, 0, 1, 0, 0, 2, 0, 0], [1, 0, 0]).points.length).toBe(0);
    });

    it("keeps at most the elements asked for, evenly", () => {
        const tri = [0, 0, 0, 1, 0, 0, 0, 1, 0];
        const positions = Array.from({ length: 10 }, () => tri).flat();
        const localX = Array.from({ length: 10 }, () => [1, 0, 0]).flat();
        expect(localAxesSegments(positions, localX, 5).points.length).toBe(5 * 54);
    });
});
