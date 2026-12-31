// The particles of a vectors layer (the wind): points that move with the field (u east, v north) and leave a trail that
// fades, drawn on a canvas over the map. Their speed is on the screen, so neither the field's units nor the size of its
// cells matter: the fastest vector of the field moves some 1.5 pixels a frame (times the layer's speed), as fast on a
// forecast of 10 km cells as on a local wind of 15 m; each lives some 100 frames and starts again somewhere else. They follow the map when it moves (the trails are cleared
// then). To project a point is slow, above all on a relief, so what is projected are the nodes of the grid, once while the
// map is still, and the particles go between them (ScreenLattice).
import type { Map as MapLibreMap } from "maplibre-gl";
import { GeoGrid, bilinear, gridProjection } from "./geoSets";
import type { MapColormap } from "./mapPanel";
import { colorAt } from "./geoField";

export interface ParticleField {
    grid: GeoGrid;
    u: ArrayLike<number>;
    v: ArrayLike<number>;
}

export interface Particle {
    // fractional index in the grid
    i: number;
    j: number;
    age: number;
}

const LIFE = 100;
const PIXELS_PER_FRAME = 1.5;
// and never more than a cell a frame (a map far away: its cells are a few pixels)
const MAX_CELLS_PER_FRAME = 1;

// the step of the particles, in cells a frame per unit of the field: the fastest moves pixels a frame on the screen,
// where a cell takes cellPixels
export const particleScale = (most: number, cellPixels: number, speed: number): number => {
    if (!(most > 0) || !(cellPixels > 0)) return 0;
    return Math.min((PIXELS_PER_FRAME * speed) / cellPixels, MAX_CELLS_PER_FRAME) / most;
};

// the largest speed of a field
export const maxSpeed = ({ u, v }: ParticleField): number => {
    let most = 0;
    for (let k = 0; k < u.length; k++) {
        const s = Math.hypot(u[k], v[k]);
        if (Number.isFinite(s) && s > most) most = s;
    }
    return most;
};

export const randomParticle = (grid: GeoGrid, random = Math.random): Particle => ({
    i: random() * (grid.nx - 1),
    j: random() * (grid.ny - 1),
    age: Math.floor(random() * LIFE),
});

// one step of a particle; false: it left the grid, or the field has no value there, or it is old (it starts again)
export const stepParticle = (p: Particle, field: ParticleField, scale: number): boolean => {
    const { grid } = field;
    const u = bilinear(grid, field.u, p.i, p.j);
    const v = bilinear(grid, field.v, p.i, p.j);
    if (!Number.isFinite(u) || !Number.isFinite(v)) return false;
    p.i += u * scale;
    p.j += v * scale;
    p.age++;
    return p.age < LIFE && p.i >= 0 && p.j >= 0 && p.i <= grid.nx - 1 && p.j <= grid.ny - 1;
};

export interface ParticleStyle {
    color: string;
    opacity: number;
    count: number;
    speed: number;
    // coloured by the speed with this scale, from the first to the second value of range
    colormap?: MapColormap;
    range?: [number, number];
}

// the colours of the particles: this many steps of the scale (the lines of each are drawn together)
const STEPS = 24;

// the step of a speed in the scale
export const colourStep = (speed: number, [min, max]: [number, number]): number =>
    Math.min(STEPS - 1, Math.max(0, Math.floor(((speed - min) / (max - min || 1)) * STEPS)));

// the colours of the steps; a layer without a scale, its colour alone
export const particleColours = (style: ParticleStyle): string[] =>
    style.colormap && style.range
        ? Array.from({ length: STEPS }, (_, k) => {
              const [r, g, b] = colorAt(style.colormap!, (k + 0.5) / STEPS);
              return `rgb(${r}, ${g}, ${b})`;
          })
        : [style.color];

// how far apart on the screen the nodes of the lattice are, and how many it keeps
const LATTICE_PIXELS = 16;
const LATTICE_NODES = 50_000;
// the time a frame may take projecting nodes, ms: what is left waits for the next ones
const PROJECT_MS = 5;
// how long the map must be still for its points to be projected again: after it moves, and after it is drawn otherwise (the
// tiles of its relief that arrive)
const STILL_MS: [number, number] = [120, 400];

type Project = (i: number, j: number) => { x: number; y: number };

// Where the points of a grid are on the screen: the nodes of a lattice some pixels apart are projected when they are first
// needed, and the rest are between them
export class ScreenLattice {
    // the cells between two nodes (a part of one where the cells are large)
    private readonly every: number;
    private readonly nodes = new Map<number, { x: number; y: number }>();
    private until = Infinity;

    constructor(
        cellPixels: number,
        private readonly project: Project,
        private readonly clock: () => number = () => performance.now(),
    ) {
        this.every = LATTICE_PIXELS / Math.max(cellPixels, 1e-3);
    }

    // a frame starts: it may project for some ms
    begin(ms = PROJECT_MS) {
        this.until = this.clock() + ms;
        if (this.nodes.size > LATTICE_NODES) this.nodes.clear();
    }

    private node(a: number, b: number): { x: number; y: number } | null {
        const key = b * 2 ** 26 + a;
        let p = this.nodes.get(key);
        if (!p) {
            if (this.clock() > this.until) return null;
            const { x, y } = this.project(a * this.every, b * this.every);
            p = { x, y };
            this.nodes.set(key, p);
        }
        return p;
    }

    // null: the frame has no time left to project it
    at(i: number, j: number): [number, number] | null {
        const [fa, fb] = [i / this.every, j / this.every];
        const [a, b] = [Math.floor(fa), Math.floor(fb)];
        const p = this.node(a, b);
        const q = p && this.node(a + 1, b);
        const r = q && this.node(a, b + 1);
        const u = r && this.node(a + 1, b + 1);
        if (!p || !q || !r || !u) return null;
        const [s, t] = [fa - a, fb - b];
        return [(1 - t) * ((1 - s) * p.x + s * q.x) + t * ((1 - s) * r.x + s * u.x), (1 - t) * ((1 - s) * p.y + s * q.y) + t * ((1 - s) * r.y + s * u.y)];
    }
}

export class ParticleOverlay {
    private field: ParticleField | null = null;
    private colours: string[];
    private particles: Particle[] = [];
    private frame = 0;
    private scale = 0;
    // where the grid is on the screen; null: the map moved, and nothing is drawn until it stops
    private lattice: ScreenLattice | null = null;
    private pixels = 0;
    private paused = false;
    private movedAt = -Infinity;
    // when the map was last drawn since the lattice was made (0: it was not)
    private renderedAt = 0;
    private moved = () => {
        this.lattice = null;
        this.movedAt = performance.now();
        this.clear();
    };
    private rendered = () => {
        this.renderedAt = performance.now();
    };
    private lonLat: (i: number, j: number) => [number, number] = () => [0, 0];
    private clear = () => this.context?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    private readonly context: CanvasRenderingContext2D | null;

    constructor(
        private readonly map: MapLibreMap,
        private readonly canvas: HTMLCanvasElement,
        private style: ParticleStyle,
    ) {
        this.context = canvas.getContext("2d");
        this.colours = particleColours(style);
        map.on("move", this.moved);
        map.on("resize", this.moved);
        map.on("render", this.rendered);
    }

    // paused: the particles stay as they are, and nothing is drawn
    setPaused(paused: boolean) {
        this.paused = paused;
        if (paused) this.stop();
        else this.start();
    }

    private start() {
        if (!this.frame && this.field && !this.paused) this.frame = requestAnimationFrame(this.draw);
    }

    setStyle(style: ParticleStyle) {
        const recount = style.count !== this.style.count;
        this.style = style;
        this.colours = particleColours(style);
        if (recount && this.field) this.particles = Array.from({ length: style.count }, () => randomParticle(this.field!.grid));
        this.setScale();
    }

    setField(field: ParticleField | null) {
        const grid = field?.grid;
        const sameGrid = !!grid && !!this.field && JSON.stringify(grid) === JSON.stringify(this.field.grid);
        this.field = field;
        if (!field || !grid) {
            this.stop();
            this.clear();
            return;
        }
        const { to } = gridProjection(grid);
        this.lonLat = (i, j) => to(grid.origin[0] + i * grid.dx, grid.origin[1] + j * grid.dy);
        if (!sameGrid) this.particles = Array.from({ length: this.style.count }, () => randomParticle(grid));
        this.setScale();
        this.lattice = null;
        this.start();
    }

    private most = 0;

    private setScale() {
        this.most = this.field ? maxSpeed(this.field) : 0;
    }

    // the pixels of a cell at the middle of the grid, as the map is now
    private cellPixels(): number {
        const grid = this.field!.grid;
        const [i, j] = [(grid.nx - 1) / 2, (grid.ny - 1) / 2];
        const a = this.map.project(this.lonLat(i, j));
        const b = this.map.project(this.lonLat(i + 1, j));
        const c = this.map.project(this.lonLat(i, j + 1));
        return (Math.hypot(b.x - a.x, b.y - a.y) + Math.hypot(c.x - a.x, c.y - a.y)) / 2;
    }

    private draw = () => {
        this.frame = 0;
        const { context, field, canvas } = this;
        if (!context || !field) return;
        const now = performance.now();
        if (now - this.movedAt < STILL_MS[0]) {
            this.frame = requestAnimationFrame(this.draw);
            return;
        }
        const ratio = window.devicePixelRatio || 1;
        const [w, h] = [canvas.clientWidth * ratio, canvas.clientHeight * ratio];
        if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
        // the trails fade
        context.globalCompositeOperation = "destination-in";
        context.fillStyle = "rgba(0, 0, 0, 0.92)";
        context.fillRect(0, 0, w, h);
        context.globalCompositeOperation = "source-over";
        context.globalAlpha = this.style.opacity;
        if (!this.lattice || (this.renderedAt && now - this.renderedAt > STILL_MS[1])) {
            this.renderedAt = 0;
            this.pixels = this.cellPixels();
            this.lattice = new ScreenLattice(this.pixels, (i, j) => this.map.project(this.lonLat(i, j)));
        }
        const { lattice } = this;
        lattice.begin();
        this.scale = particleScale(this.most, this.pixels, this.style.speed);
        const { colours } = this;
        // (a little wider with a scale, for its colours to be seen)
        context.lineWidth = (colours.length > 1 ? 2 : 1.5) * ratio;
        const range = colours.length > 1 ? this.style.range : undefined;
        const lines: number[][] = colours.map(() => []);
        for (let k = 0; k < this.particles.length; k++) {
            const p = this.particles[k];
            const from = lattice.at(p.i, p.j);
            if (!stepParticle(p, field, this.scale)) {
                this.particles[k] = randomParticle(field.grid);
                continue;
            }
            const to = from && lattice.at(p.i, p.j);
            if (!to) continue; // it moves on unseen
            const speed = range ? Math.hypot(bilinear(field.grid, field.u, p.i, p.j), bilinear(field.grid, field.v, p.i, p.j)) : 0;
            lines[range && Number.isFinite(speed) ? colourStep(speed, range) : 0].push(from[0] * ratio, from[1] * ratio, to[0] * ratio, to[1] * ratio);
        }
        lines.forEach((ends, step) => {
            if (ends.length === 0) return;
            context.beginPath();
            for (let k = 0; k < ends.length; k += 4) {
                context.moveTo(ends[k], ends[k + 1]);
                context.lineTo(ends[k + 2], ends[k + 3]);
            }
            context.strokeStyle = colours[step];
            context.stroke();
        });
        context.globalAlpha = 1;
        this.frame = requestAnimationFrame(this.draw);
    };

    stop() {
        if (this.frame) cancelAnimationFrame(this.frame);
        this.frame = 0;
    }

    remove() {
        this.stop();
        this.map.off("move", this.moved);
        this.map.off("resize", this.moved);
        this.map.off("render", this.rendered);
        this.clear();
    }
}
