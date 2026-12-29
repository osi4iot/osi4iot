// The particles of a vectors layer (the wind): points that move with the field (u east, v north) and leave a trail that
// fades, drawn on a canvas over the map. Their speed is on the screen, so neither the field's units nor the size of its
// cells matter: the fastest vector of the field moves some 1.5 pixels a frame (times the layer's speed), as fast on a
// forecast of 10 km cells as on a local wind of 15 m; each lives some 100 frames and starts again somewhere else. The map is projected for each frame, so they follow when it moves (the trails are
// cleared then).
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

export class ParticleOverlay {
    private field: ParticleField | null = null;
    private colours: string[];
    private particles: Particle[] = [];
    private frame = 0;
    private scale = 0;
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
        map.on("move", this.clear);
        map.on("resize", this.clear);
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
        if (!this.frame) this.frame = requestAnimationFrame(this.draw);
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
        const ratio = window.devicePixelRatio || 1;
        const [w, h] = [canvas.clientWidth * ratio, canvas.clientHeight * ratio];
        if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
        // the trails fade
        context.globalCompositeOperation = "destination-in";
        context.fillStyle = "rgba(0, 0, 0, 0.92)";
        context.fillRect(0, 0, w, h);
        context.globalCompositeOperation = "source-over";
        context.globalAlpha = this.style.opacity;
        this.scale = particleScale(this.most, this.cellPixels(), this.style.speed);
        const { colours } = this;
        // (a little wider with a scale, for its colours to be seen)
        context.lineWidth = (colours.length > 1 ? 2 : 1.5) * ratio;
        const range = colours.length > 1 ? this.style.range : undefined;
        const lines: number[][] = colours.map(() => []);
        for (let k = 0; k < this.particles.length; k++) {
            const p = this.particles[k];
            const from = this.map.project(this.lonLat(p.i, p.j));
            if (!stepParticle(p, field, this.scale)) {
                this.particles[k] = randomParticle(field.grid);
                continue;
            }
            const to = this.map.project(this.lonLat(p.i, p.j));
            const speed = range ? Math.hypot(bilinear(field.grid, field.u, p.i, p.j), bilinear(field.grid, field.v, p.i, p.j)) : 0;
            lines[range && Number.isFinite(speed) ? colourStep(speed, range) : 0].push(from.x * ratio, from.y * ratio, to.x * ratio, to.y * ratio);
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
        this.map.off("move", this.clear);
        this.map.off("resize", this.clear);
        this.clear();
    }
}
