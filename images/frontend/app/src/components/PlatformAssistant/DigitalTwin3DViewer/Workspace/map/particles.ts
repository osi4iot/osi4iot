// The particles of a vectors layer (the wind): points that move with the field (u east, v north) and leave a trail that
// fades, drawn on a canvas over the map. They move in the grid's cells, so the field's units do not matter: the
// fastest vector of the field crosses a cell in some 20 frames (times the layer's speed); each lives some 100 frames
// and starts again somewhere else. The map is projected for each frame, so they follow when it moves (the trails are
// cleared then).
import type { Map as MapLibreMap } from "maplibre-gl";
import { GeoGrid, bilinear, gridProjection } from "./geoSets";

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
const CELLS_PER_FRAME = 0.05;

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
}

export class ParticleOverlay {
    private field: ParticleField | null = null;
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
        map.on("move", this.clear);
        map.on("resize", this.clear);
    }

    setStyle(style: ParticleStyle) {
        const recount = style.count !== this.style.count;
        this.style = style;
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

    private setScale() {
        const most = this.field ? maxSpeed(this.field) : 0;
        this.scale = most > 0 ? (CELLS_PER_FRAME * this.style.speed) / most : 0;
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
        context.strokeStyle = this.style.color;
        context.globalAlpha = this.style.opacity;
        context.lineWidth = 1.5 * ratio;
        context.beginPath();
        for (let k = 0; k < this.particles.length; k++) {
            const p = this.particles[k];
            const from = this.map.project(this.lonLat(p.i, p.j));
            if (!stepParticle(p, field, this.scale)) {
                this.particles[k] = randomParticle(field.grid);
                continue;
            }
            const to = this.map.project(this.lonLat(p.i, p.j));
            context.moveTo(from.x * ratio, from.y * ratio);
            context.lineTo(to.x * ratio, to.y * ratio);
        }
        context.stroke();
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
