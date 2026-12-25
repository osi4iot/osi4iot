// The shapes of the floors and spaces of a site on a map (docs/lugares_y_espacios.md). admin_api has its own
// (components/place/placeGeometry.ts).
import { MultiPolygon, Polygon, Position } from "geojson";

export type PlaceShape = Polygon | MultiPolygon;

const parts = (g: PlaceShape): Position[][][] => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);

const inRing = ([x, y]: Position, ring: Position[]): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
};

// a point (longitude, latitude) in a shape, out of its holes
export const contains = (g: PlaceShape, p: Position): boolean =>
    parts(g).some((rings) => inRing(p, rings[0]) && !rings.slice(1).some((hole) => inRing(p, hole)));

// in square degrees: only to compare shapes of the same place
export const areaOf = (g: PlaceShape): number =>
    parts(g).reduce((sum, rings) => {
        const [x0, y0] = rings[0][0];
        const twice = rings[0].reduce((s, [x, y], i, ring) => {
            const [x2, y2] = ring[(i + 1) % ring.length];
            return s + (x - x0) * (y2 - y0) - (x2 - x0) * (y - y0);
        }, 0);
        return sum + Math.abs(twice) / 2;
    }, 0);

// A point well inside a shape, far from its walls: the best of the middles of what some horizontal lines cut of it. (The
// point of turf is a corner of the shape when its centre is out of it, as in an L.)
export const pointIn = (g: PlaceShape): Position => {
    const rings = parts(g).flat();
    const ys = rings.flat().map((p) => p[1]);
    const [south, north] = [ys.reduce((a, b) => Math.min(a, b)), ys.reduce((a, b) => Math.max(a, b))];
    const shrink = Math.cos((south * Math.PI) / 180);
    const clearance = (x: number, y: number): number => {
        let best = Infinity;
        for (const ring of rings) {
            for (let i = 1; i < ring.length; i++) {
                const [ax, ay] = [(ring[i - 1][0] - x) * shrink, ring[i - 1][1] - y];
                const [dx, dy] = [(ring[i][0] - ring[i - 1][0]) * shrink, ring[i][1] - ring[i - 1][1]];
                const length = dx * dx + dy * dy;
                const t = length > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length)) : 0;
                best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
            }
        }
        return best;
    };
    let point: Position = [rings[0][0][0], rings[0][0][1]];
    let most = -1;
    const LINES = 31;
    for (let k = 0; k < LINES; k++) {
        const y = south + ((k + 0.5) / LINES) * (north - south);
        const cuts: number[] = [];
        for (const ring of rings) {
            for (let i = 1; i < ring.length; i++) {
                const [[x1, y1], [x2, y2]] = [ring[i - 1], ring[i]];
                if (y1 > y !== y2 > y) cuts.push(x1 + ((x2 - x1) * (y - y1)) / (y2 - y1));
            }
        }
        cuts.sort((a, b) => a - b);
        for (let i = 1; i < cuts.length; i += 2) {
            const x = (cuts[i - 1] + cuts[i]) / 2;
            const space = clearance(x, y);
            if (space > most) {
                most = space;
                point = [x, y];
            }
        }
    }
    return point;
};

// Whether a label of a size (in degrees) centred at a point is inside a shape: its corners and the middle of its sides
export const labelFits = (g: PlaceShape, [x, y]: Position, width: number, height: number): boolean =>
    [-0.5, 0, 0.5].every((i) => [-0.5, 0.5].every((j) => contains(g, [x + i * width, y + j * height])));
