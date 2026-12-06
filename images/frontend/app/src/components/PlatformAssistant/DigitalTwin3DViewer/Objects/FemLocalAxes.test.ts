import { describe, expect, it } from "vitest";
import { barAxesSegments, localAxesSegments } from "./FemLocalAxes";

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

describe("the local axes of the bars", () => {
    it("draw x, y and z = x × y at the centre of the section given, as long as barAxes says", () => {
        // two sections of a bar along x (four points each, a vertex each), its axes at the second
        const ring = (x: number) => [x, -1, -1, x, 1, -1, x, 1, 1, x, -1, 1];
        const positions = [...ring(0), ...ring(4)];
        const index = [1, 2, 3, 4, 5, 6, 7, 8];
        const rings = [0, 0, 0, 0, 1, 1, 1, 1];
        const { points } = barAxesSegments(positions, index, rings, [1, 0.5, 0, 0, 0, 0.5, 0]);
        expect(points.length).toBe(54);
        // from the centre of the second section, x along x and z = x × y along z, 0.5 long
        expect(Array.from(points.slice(0, 6))).toEqual([4, 0, 0, 4.5, 0, 0]);
        expect(Array.from(points.slice(36, 42))).toEqual([4, 0, 0, 4, 0, 0.5]);
        // a section that is not drawn has none
        expect(barAxesSegments(positions, index, rings, [7, 1, 0, 0, 0, 1, 0]).points.length).toBe(0);
    });
});
