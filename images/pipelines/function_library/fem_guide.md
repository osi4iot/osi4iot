# Guide to `go.fem`

How to use the finite element package of the Function nodes, with examples. Every script here runs in the tests (`function_library/fem_guide_test.go`). The reference of the models and results is [FORMAT.md](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md).

- [A first beam](#a-first-beam)
- [When something is wrong](#when-something-is-wrong)
- [Loads inside the bars](#loads-inside-the-bars)
- [Frames and trusses](#frames-and-trusses)
- [Elastic supports](#elastic-supports)
- [Inclined supports](#inclined-supports)
- [Plates, walls and shells](#plates-walls-and-shells)
- [Modes](#modes)
- [Response to harmonic loads](#response-to-harmonic-loads)
- [Response in time](#response-in-time)
- [Earthquakes](#earthquakes)
- [One degree of freedom](#one-degree-of-freedom)
- [Heat](#heat)
- [Thermal stresses](#thermal-stresses)
- [The 3D viewer](#the-3d-viewer)
- [Stresses in cross sections](#stresses-in-cross-sections)
- [Fabric, cables and air](#fabric-cables-and-air)
- [Calculating in a twin](#calculating-in-a-twin)
- [Models of sopy_fem](#models-of-sopy_fem)
- [Agents](#agents)

## A first beam

A model is an object. The generators make its mesh, with named sets of nodes, and the script adds the rest. Units are yours, as long as they are consistent; here, SI.

```js
const { fem } = Go().All();

const model = {
    ...fem.Beam({ L: 4, n: 1 }), // FRAME2D; sets: start, end
    problem: "structural",
    materials: { steel: { E: 210e9, nu: 0.3, rho: 7850 } },
    sections: { s: { shape: { rect: [0.1, 0.2] } } }, // width, height
    supports: [{ nodes: "start", fix: "fixed" }],
    loads: [{ nodes: "end", fy: -1000 }],
};
const r = fem.Solve(model);

const deflection = r.nodes.uy[1];
const moment = r.elements.extremes[0].Mz.min;
// FL³/3EI
check(deflection, (-1000 * 4 ** 3) / (3 * 210e9 * (0.1 * 0.2 ** 3) / 12));
check(moment, -4000);
```

The mesh may also be written in the model, which is then only data:

```js
const { fem } = Go().All();

const r = fem.Solve({
    problem: "structural",
    mesh: { beam: { L: 4, n: 1 } },
    materials: { steel: { E: 210e9 } },
    sections: { s: { shape: { rect: [0.1, 0.2] } } },
    supports: [{ nodes: "start", fix: "fixed" }],
    loads: [{ nodes: "end", fy: -1000 }],
});
check(r.nodes.uy[1], (-1000 * 4 ** 3) / (3 * 210e9 * (0.1 * 0.2 ** 3) / 12));
```

`r.summary` is the short version: maxima, reactions and their balance with the loads.

A script that solves many models, for a curve or a convergence study, should ask only for what it reads: the whole result is handed to the script, and that costs about as much as solving a small model.

```js
const { fem } = Go().All();

const model = {
    problem: "structural",
    mesh: { beam: { L: 4, n: 1 } },
    materials: { steel: { E: 210e9 } },
    sections: { s: { shape: { rect: [0.1, 0.2] } } },
    supports: [{ nodes: "start", fix: "fixed" }],
    loads: [{ nodes: "end", fy: -1000 }],
};
const tip = fem.Solve(model, { results: ["nodes.uy"] }).nodes.uy[1];
check(tip, (-1000 * 4 ** 3) / (3 * 210e9 * (0.1 * 0.2 ** 3) / 12));
```

## When something is wrong

`fem.Solve` throws. `e.errors` lists every mistake of the model with its path; it is empty when the model is right but has no solution (a mechanism, for example). `fem.Validate` gives the list without solving. `fem.Estimate(model)` gives its size without solving it: `{equations, profile, entries, solver, memoryMB, matricesMB, elementsMB, limitMB, operations}` (`memoryMB` counts the matrices and the elements, `elementsMB` the stiffness of the elements; `operations`, those of a factorisation by the skyline: from 1e8, or with `analysis.solver: "mumps"`, `fem_runner` factorises by MUMPS).

```js
const { fem } = Go().All();

let path = "";
try {
    fem.Solve({ ...fem.Beam({ L: 4 }), problem: "structural", suports: [] });
} catch (e) {
    path = e.errors.map((x) => x.path).join();
}
checkTrue(path.includes("suports"));
```

A calculation stops at the functions timeout of the platform (5 s by default).

## Loads inside the bars

A frame bar does not need to be divided to have loads inside it: its forces and its deflection are exact along it. `elements.x` are the stations where they are given; a point load appears twice, before and after.

```js
const { fem } = Go().All();

const r = fem.Solve({
    ...fem.Beam({ L: 5, n: 1 }),
    problem: "structural",
    materials: { m: { E: 1e7 } },
    sections: { s: { A: 1, Iz: 0.01 } },
    supports: [{ nodes: "start", fix: "pinned" }, { nodes: "end", fix: "rollerX" }],
    loads: [
        { elements: 0, atDistance: 2, fy: -10 },
        { elements: 0, qy: [0, -3], span: [0.5, 1] }, // triangular, on the second half
    ],
});
const i = r.elements.x[0].findIndex((x, k, all) => k > 0 && Math.abs(x - 2) < 1e-9 && Math.abs(all[k - 1] - 2) < 1e-9);
check(r.elements.Vy[0][i] - r.elements.Vy[0][i - 1], -10);
```

## Frames and trusses

`properties` gives each element its section, material and type.

```js
const { fem } = Go().All();

const r = fem.Solve({
    problem: "structural",
    elemType: "FRAME2D",
    nodes: [[0, 0], [0, 3], [5, 3], [5, 0]],
    elements: [[0, 1], [1, 2], [2, 3], [0, 2]],
    materials: { steel: { E: 210e9 } },
    sections: { bar: { A: 5.38e-3, Iz: 3.69e-5 }, brace: { A: 1e-3 } },
    properties: [
        { elements: "all", section: "bar" },
        { elements: 3, section: "brace", elemType: "TRUSS2D" },
    ],
    supports: [{ nodes: { y: 0 }, fix: "fixed" }],
    loads: [{ nodes: 1, fx: 10000 }, { elements: 1, qy: -8000 }],
});
check(r.summary.reactions.fy, 40000);
checkTrue(r.elements.N[3][0] > 0); // the brace pulls
```

In `FRAME3D`, `Iz` is for the bending in the vertical plane of a horizontal bar; `orientation` changes it.

## Elastic supports

`springs` holds the structure elastically: a node with a spring of so many N/m (or N·m/rad), or a frame or a shell on the ground (Winkler: N/m² per unit length, N/m³ per unit area). Their force is part of the reactions.

```js
const { fem } = Go().All();

// a long beam on the ground, with a load in the middle (Hetényi): w = Pλ/2k, M = P/4λ
const P = 1e5, k = 5e7, EI = 2e11 * 4e-5;
const ground = fem.Solve({
    problem: "structural",
    elemType: "FRAME2D",
    nodes: [[0, 0], [20, 0], [40, 0]],
    elements: [[0, 1], [1, 2]],
    materials: { steel: { E: 2e11, nu: 0.3 } },
    sections: { s: { A: 0.01, Iz: 4e-5 } },
    supports: [{ nodes: 1, fix: ["ux"] }], // the ground does not hold it along its axis
    springs: [{ elements: "all", k: { uy: k } }],
    loads: [{ nodes: 1, fy: -P }],
});
const lambda = Math.pow(k / (4 * EI), 0.25);
check(ground.nodes.uy[1], (-P * lambda) / (2 * k), 0.01);
check(ground.elements.Mz[0][ground.elements.Mz[0].length - 1], P / (4 * lambda), 0.01);
check(ground.summary.springs.fy, P, 1e-6);

// a cantilever whose tip rests on a spring
const tip = fem.Solve({
    ...fem.Beam({ L: 3, n: 4, elemType: "FRAME2D" }),
    problem: "structural",
    materials: { steel: { E: 2e11, nu: 0.3 } },
    sections: { s: { A: 0.01, Iz: 4e-5 } },
    supports: [{ nodes: "start", fix: "fixed" }],
    springs: [{ nodes: "end", k: { uy: 2e6 } }],
    loads: [{ nodes: "end", fy: -1e4 }],
});
check(tip.nodes.uy[4], -1e4 / (2e6 + (3 * EI) / 27), 1e-6);
check(tip.springReactions.fy["4"], -2e6 * tip.nodes.uy[4], 1e-6);
```

## Inclined supports

A support (or a spring) with `angle` (degrees from x, about z) or `axes` (`{x: [..], y: [..]}` in 3D) holds the node along its own axes: `fix: ["uy"]` with `angle: 30` is a roller on a plane at 30°. It is exact in every analysis, also with geometry nonlinear and in the membranes. The reactions stay in global axes, and `localReactions` gives them along the local axes held.

```js
const { fem } = Go().All();

// a beam pinned at one end and on a roller on a plane at 30° at the other: the roller pushes across its plane,
// R = P/(2·cos 30°), and the pin takes its horizontal part
const P = 1e4, a = (30 * Math.PI) / 180;
const beam = fem.Solve({
    ...fem.Beam({ L: 4, n: 2, elemType: "FRAME2D" }),
    problem: "structural",
    materials: { steel: { E: 2e11, nu: 0.3 } },
    sections: { s: { A: 0.01, Iz: 4e-5 } },
    supports: [{ nodes: "start", fix: "pinned" }, { nodes: "end", fix: ["uy"], angle: 30 }],
    loads: [{ nodes: 1, fy: -P }],
});
const R = P / (2 * Math.cos(a));
check(beam.localReactions.fy["2"], R, 1e-9);
check(beam.reactions.fx["2"], -R * Math.sin(a), 1e-9);
check(beam.reactions.fx["0"], R * Math.sin(a), 1e-9);
// the end slides along its plane: nothing across it
check(1 + (-Math.sin(a) * beam.nodes.ux[2] + Math.cos(a) * beam.nodes.uy[2]) / beam.nodes.ux[2], 1, 1e-9);

// the same end on a spring across the plane instead
const sprung = fem.Solve({
    ...fem.Beam({ L: 4, n: 2, elemType: "FRAME2D" }),
    problem: "structural",
    materials: { steel: { E: 2e11, nu: 0.3 } },
    sections: { s: { A: 0.01, Iz: 4e-5 } },
    supports: [{ nodes: "start", fix: "pinned" }],
    springs: [{ nodes: "end", k: { uy: 5e6 }, angle: 30 }],
    loads: [{ nodes: 1, fy: -P }],
});
const across = -Math.sin(a) * sprung.nodes.ux[2] + Math.cos(a) * sprung.nodes.uy[2];
check(across, -R / 5e6, 1e-6);
```

## Hinges and semi-rigid connections

`releases` in `properties` frees the rotations of the ends of a frame about the axes of the bar: a list is a hinge, `{rz: k}` a connection with a rotational stiffness k (N·m/rad). In `FRAME2D` only `rz`; in `FRAME3D` `rx`, `ry`, `rz` (a pinned beam usually frees `ry` and `rz`). It is exact in every analysis; in `FRAME3D` with geometry nonlinear the rotations kept are tied by a stiff spring that turns with the bar. `hinges` gives the rotation of each released end relative to its node, and the moment of the semi-rigid ones.

```js
const { fem } = Go().All();

// a portal pinned at its feet with the beam hinged on the right column: that column only takes an axial force, and
// the frame is statically determinate
const q = 5, H = 2, h = 3, L = 4;
const portal = fem.Solve({
    problem: "structural", elemType: "FRAME2D",
    nodes: [[0, 0], [0, h], [L, h], [L, 0]], elements: [[0, 1], [1, 2], [2, 3]],
    materials: { steel: { E: 2e11 } }, sections: { s: { A: 0.01, Iz: 1e-4 } },
    properties: [{ elements: 1, releases: { end: ["rz"] } }],
    supports: [{ nodes: [0, 3], fix: "pinned" }],
    loads: [{ elements: 1, qy: -q }, { nodes: 1, fx: H }],
});
check(portal.reactions.fy["3"], q * L / 2 + H * h / L, 1e-9);
check(1 + portal.reactions.fx["3"], 1, 1e-9);
const Mz = portal.elements.Mz[1];
check(1 + Mz[Mz.length - 1], 1, 1e-9); // no moment at the hinge
check(portal.hinges[0].node, 2, 0);

// a beam clamped at both ends through semi-rigid connections: the end moments fall from qL²/12 as
// 1/(1 + 2EI/(kL))
const EI = 2e11 * 1e-4, k = 5e7, Lb = 6, w = 1e4;
const beam = fem.Solve({
    ...fem.Beam({ L: Lb, n: 1, elemType: "FRAME2D" }),
    problem: "structural",
    materials: { steel: { E: 2e11 } }, sections: { s: { A: 0.01, Iz: 1e-4 } },
    properties: [{ elements: 0, releases: { start: { rz: k }, end: { rz: k } } }],
    supports: [{ nodes: "start", fix: "fixed" }, { nodes: "end", fix: "fixed" }],
    loads: [{ elements: 0, qy: -w }],
});
const M = (w * Lb * Lb) / 12 / (1 + (2 * EI) / (k * Lb));
check(beam.reactions.mz["0"], M, 1e-9);
check(-beam.hinges[0].moment.rz, M, 1e-9); // the moment of the bar on its node, opposite to the support's
```

A hinge at the end of a rigid offset (§4.6 of the format) is at the end of the offset, which turns with its node: a beam between the faces of its columns, hinged there, is simply supported over the clear span.

`lineHinges` does the same for shells along a line of nodes: the shells of each side turn freely about the line (or, with `k`, through a stiffness per metre of line).

```js
const { fem } = Go().All();

// a slab strip clamped at x = 0, hinged across at x = 2 and on a line support at x = 4: statically determinate
const q = 1e4, a = 2, b = 1;
const slab = fem.Solve({
    ...fem.Rect({ lx: 2 * a, ly: b, nx: 8, ny: 2, elemType: "SHELL3D" }),
    problem: "structural",
    materials: { concrete: { E: 3e10, nu: 0 } },
    sections: { slab: { t: 0.2 } },
    lineHinges: [{ nodes: { x: a } }],
    supports: [{ nodes: "left", fix: "fixed" }, { nodes: "right", fix: ["uz"] }],
    loads: [{ elements: "all", qz: -q }],
});
const sum = (o) => Object.values(o).reduce((s, v) => s + v, 0);
check(sum(slab.reactions.fz), q * 2 * a * b, 1e-9);
// the hinge carries the shear q·a/2 per metre to the cantilever: the clamp takes q·a² per metre
check(Math.abs(sum(slab.reactions.my)), q * a * a * b, 1e-9);
check(slab.hinges.length, 3, 0);
```

## Load cases and combinations

Each load names its `case`; `combinations` multiplies the cases by factors, one by one or by the rules of EN 1990 from the kind of each case in `loadCases`. Every combination is analysed; the result is that of one of them (`analysis.combination`, or the first), `combinations` sums up each one and `envelope` gives the least and greatest value of every field and the combination that gives it.

```js
const { fem } = Go().All();

// a beam of two spans: the dead load on both, the live load on each span apart (a live load may be on one span
// or on both: two cases, not a group)
const model = {
    ...fem.Beam({ L: 10, n: 2, elemType: "FRAME2D" }),
    problem: "structural",
    materials: { steel: { E: 2e11 } },
    sections: { s: { A: 0.01, Iz: 1e-4 } },
    supports: [{ nodes: "start", fix: "pinned" }, { nodes: [1, 2], fix: ["uy"] }],
    loads: [
        { elements: [0, 1], qy: -10e3, case: "G" },
        { elements: 0, qy: -20e3, case: "Q1" },
        { elements: 1, qy: -20e3, case: "Q2" },
    ],
    loadCases: { G: { type: "permanent" }, Q1: { type: "variable" }, Q2: { type: "variable" } },
    combinations: [{ rule: "ULS" }],
};
const r = fem.Solve(model);
// 1.35 or 1.0 times G, alone or with Q1 or Q2 leading (1.5) and the other accompanying (1.5 × 0.7) or absent
check(r.combinations.length, 10, 0);
// over the middle support the moment is greatest with both spans loaded: 1.35·G + 1.5·Q1 + 1.05·Q2 (or the reverse)
const Mz = r.envelope.elements.Mz;
const over = Mz.min[0].length - 1, by = r.combinations[Mz.minBy[0][over]];
check(by.factors.Q1 > 0 && by.factors.Q2 > 0 ? 1 : 0, 1, 0);
// two equal spans under w1 and w2: M = (w1 + w2)·L²/16 over the support
const w1 = 1.35 * 10e3 + 1.5 * 20e3, w2 = 1.35 * 10e3 + 1.05 * 20e3;
check(-Mz.min[0][over], ((w1 + w2) * 25) / 16, 1e-9);
// the sagging moment of span 1 is greatest with span 2 unloaded and 1.35·G
const sag = Math.max(...Mz.max[0]);
check(r.combinations[Mz.maxBy[0][Mz.max[0].indexOf(sag)]].factors.Q2 ?? 0, 0, 0);
```

## Plastic hinges and pushover

`plasticHinges` in `properties` puts a plastic hinge at the ends of the frames (or at the fractions of their length in `at`): the bar bends rigidly there until its moment reaches `Mp` (or the material's `fy` times the section's plastic modulus) and then turns at that moment. The static analysis follows them step by step by arc length: `plastic` gives the hinges in the order they yield, with the load factor of each, and where the structure becomes a mechanism the collapse load factor (`plastic.peakFactor`, `summary.criticalFactor`). The analysis stops at all the loads; `collapse: true` goes on to the mechanism. Loads with `fixed: true` are applied first and kept. `pushover: {node, dof, target}` pushes the lateral loads past them until that displacement reaches the target: `path` is the capacity curve. In the other analyses the hinges are rigid.

```js
const { fem } = Go().All();

// a beam clamped at both ends under w: the ends yield at 12·Mp/L², midspan at 16·Mp/L², the collapse
const Mp = 100e3, L = 6, w = 60e3;
const beam = fem.Solve({
    ...fem.Beam({ L, n: 1, elemType: "FRAME2D" }),
    problem: "structural",
    materials: { steel: { E: 2e11 } }, sections: { s: { A: 0.01, Iz: 1e-4 } },
    properties: [{ elements: 0, divisions: 12, plasticHinges: { at: [0, 0.5, 1], Mp } }],
    supports: [{ nodes: "start", fix: "fixed" }, { nodes: "end", fix: "fixed" }],
    loads: [{ elements: 0, qy: -w }],
});
check(beam.plastic.mechanism ? 1 : 0, 1, 0);
check(beam.plastic.peakFactor, (16 * Mp) / (L * L) / w, 1e-3);
check(beam.plastic.sequence[0].load, (12 * Mp) / (L * L) / w, 1e-3);
check(beam.plastic.sequence[2].end === "inside" ? 1 : 0, 1, 0);

// a pushover of a portal clamped at its feet: its weight on the beam (fixed), a lateral load at the top; the sway
// mechanism (four hinges at the ends of the columns) at 4·Mp/h
const h = 4, H = 10e3;
const portal = fem.Solve({
    problem: "structural", elemType: "FRAME2D",
    nodes: [[0, 0], [0, h], [6, h], [6, 0]], elements: [[0, 1], [1, 2], [2, 3]],
    materials: { steel: { E: 2e11 } }, sections: { s: { A: 0.01, Iz: 1e-4 } },
    properties: [{ elements: "all", plasticHinges: { Mp } }, { elements: 1, plasticHinges: { at: [0, 0.5, 1], Mp } }],
    supports: [{ nodes: [0, 3], fix: "fixed" }],
    loads: [{ nodes: 1, fx: H }, { elements: 1, fy: -60e3, at: 0.5, fixed: true }],
    analysis: { type: "static", pushover: { node: 1, dof: "ux", target: 0.15 } },
});
check(portal.plastic.pushover.reached ? 1 : 0, 1, 0);
check(portal.plastic.pushover.peakBaseShear, (4 * Mp) / h, 2e-3);
const last = portal.path[portal.path.length - 1];
check(last.value >= 0.15 ? 1 : 0, 1, 0); // the capacity curve: [{load, value}], the load factor against ux of node 1
```

With `geometry: "nonlinear"` the hinges turn with the bars and the capacity curve falls after its peak (P-Δ). In `FRAME3D` the hinges bend about both axes of the bar, on the ellipse (My/Mpy)² + (Mz/Mpz)² = 1.

`plasticity` in `properties` does it for the continuum (the 2D and 3D elements): von Mises' yield surface with `fy` (or the material's), a linear `hardening` H and, if wanted, part of it `kinematic`. `plastic` counts the points that yield and `nodes.plasticStrain` (`gauss.plasticStrain`) is the equivalent plastic strain; the viewer draws it as `Plastic_Strain`.

```js
const { fem } = Go().All();

// a strip pulled to 1.2·fy: the plastic strain is 0.2·fy/H, and the strip contracts across by half of it (no change
// of volume) plus ν times the elastic strain
const E = 2e11, nu = 0.3, fy = 250e6, H = 2e9, t = 0.01, b = 0.1, L = 1;
const strip = fem.Solve({
    ...fem.Rect({ lx: L, ly: b, nx: 4, ny: 1, elemType: "QU04" }),
    problem: "structural",
    materials: { steel: { E, nu } }, sections: { s: { t } },
    properties: [{ elements: "all", plasticity: { fy, hardening: H } }],
    supports: [{ nodes: "left", fix: ["ux"] }, { nodes: 0, fix: ["uy"] }],
    loads: [{ boundary: "right", qx: 1.2 * fy * t }],
});
const sigma = 1.2 * fy, ep = (0.2 * fy) / H;
check(Math.max(...strip.nodes.ux), L * (sigma / E + ep), 1e-6);
check(-Math.min(...strip.nodes.uy), b * ((nu * sigma) / E + ep / 2), 1e-6);
check(strip.plastic.maxPlasticStrain, ep, 1e-6);
check(strip.plastic.yieldingPoints, strip.plastic.points, 0);
```

## Plates, walls and shells

```js
const { fem } = Go().All();

const wall = fem.Solve({
    ...fem.Rect({ lx: 2, ly: 1, nx: 8, ny: 4, elemType: "QU08" }),
    problem: "structural",
    planeType: "planeStress",
    materials: { m: { E: 30e9, nu: 0.2 } },
    sections: { s: { t: 0.2 } },
    supports: [{ nodes: "left", fix: ["ux"] }, { nodes: "bl", fix: ["uy"] }],
    loads: [{ boundary: "right", qx: 1e5 }], // per unit length of edge
});
check(wall.nodes.sxx[0], 1e5 / 0.2);

const plate = fem.Solve({
    ...fem.Rect({ lx: 1, ly: 1, nx: 16, ny: 16, elemType: "SHELL3D" }),
    problem: "structural",
    materials: { m: { E: 210e9, nu: 0.3 } },
    sections: { s: { t: 0.01 } },
    supports: [{ nodes: { union: [{ union: ["left", "right"] }, { union: ["bottom", "top"] }] }, fix: "fixed" }],
    loads: [{ elements: "all", p: -1000 }],
});
const D = (210e9 * 0.01 ** 3) / (12 * (1 - 0.3 ** 2));
check(plate.summary.max.uz.value, (-0.00126532 * 1000) / D, 0.02);
```

A beam below a slab is a `FRAME3D` along the sides of the shell with an `offset`. Use 8 or more sides per span: with few, it is too flexible.

## Solids

The 3D continuum has three displacements a node and no section: `TETRA4`, the linear tetrahedron; `TETRA10`, the quadratic one (its corners, then the middles of the edges 0-1, 1-2, 2-0, 0-3, 1-3, 2-3); `HEXA8`, the brick (a face 0 1 2 3, and 4 5 6 7 over it); and, for imported meshes that mix them, `WEDGE6`, the wedge (a triangle 0 1 2, and 3 4 5 over it), and `PYRA5`, the pyramid (its base 0 1 2 3 and its apex 4), which joins bricks and tetrahedra. `fem.Brick` meshes a block of any of them, with the node sets `left`, `right` (x), `front`, `back` (y), `bottom` and `top` (z).

```js
const { fem } = Go().All();

// in tension the stress is uniform, which all of them give exactly
for (const elemType of ["TETRA4", "TETRA10", "HEXA8", "WEDGE6", "PYRA5"]) {
    const bar = fem.Solve({
        ...fem.Brick({ lx: 1, ly: 0.2, lz: 0.2, nx: 5, elemType }),
        problem: "structural",
        materials: { steel: { E: 210e9, nu: 0.3 } },
        // free to contract: x held on the face x = 0, and two nodes against the rigid body motions
        supports: [{ nodes: "left", fix: ["ux"] }, { nodes: { near: [0, 0, 0] }, fix: "fixed" }, { nodes: { near: [0, 0.2, 0] }, fix: ["uz"] }],
        loads: [{ boundary: "right", qx: 1e6 }], // N/m² on the faces outside with all their nodes on the right
    });
    check(bar.summary.max.ux.value, 1e6 / 210e9, 1e-9);
    check(bar.summary.max.sxx.value, 1e6, 1e-9);
}

// in bending: a cantilever 2 m long, 0.2 × 0.3 m, against the beam with its shear
const [L, b, h, F] = [2, 0.2, 0.3, 5e4];
const I = (b * h ** 3) / 12;
const beam = (F * L ** 3) / (3 * 210e9 * I) + (F * L) / ((5 / 6) * (210e9 / 2.6) * b * h);
const tip = (elemType, nx, ny, nz) =>
    -fem.Solve({
        ...fem.Brick({ lx: L, ly: b, lz: h, nx, ny, nz, elemType }),
        problem: "structural",
        materials: { steel: { E: 210e9, nu: 0.3 } },
        supports: [{ nodes: "left", fix: "fixed" }],
        loads: [{ boundary: "right", qz: -F / (b * h) }],
    }).summary.max.uz.value / beam;
checkTrue(tip("TETRA10", 10, 2, 2) > 0.97); // the quadratic tetrahedron: the beam
checkTrue(tip("HEXA8", 10, 1, 1) > 0.98); // the brick, with its incompatible modes: the beam with one across
checkTrue(tip("TETRA4", 20, 2, 3) < 0.7); // the linear tetrahedron is much too stiff
```

- `TETRA10` is the element for anything that bends: two cells (of 6 tetrahedra) across the depth give the beam within a percent, and its frequencies and buckling loads as close. `HEXA8` has incompatible modes and bends as well with one element across (`incompatibleModes: false` in `properties` gives the classic one, about 10 % too stiff with 2 across); `TETRA4` locks much (half the deflection with 2 cells across).
- Strains and stresses are those of the points of stiffness (`gauss.sxx`…: one in `TETRA4`, 4 in `TETRA10`, 8 in `HEXA8` and `PYRA5`, 6 in `WEDGE6`), and `nodes.sxx`… the average of the values each element extrapolates to the node.
- Loads on its faces take the `boundary` selector: the faces outside (of one element) whose nodes are all selected, with `qx`, `qy`, `qz` per unit area, `p` normal to them or `hydrostatic`; and `gravity`, `dT`, `plasticity`, geometry nonlinear, buckling, modes and dynamics as the 2D continuum.
- Its nodes have no rotations: `fix: "fixed"` holds the three displacements, and a frame or a shell joined at one node is hinged there.
- From a 3D scene, `fem.FromScene` meshes the blocks with the role `solid` with tetrahedra (FORMAT.md §13).

## Deep beams, thick plates and composites

The section of a steel bar is the name of its profile, `sections: { s: { shape: { profile: "IPE 200" } } }`: its properties come from the catalogue of the library (IPE, IPN, HE, UPN, UPE, angles, hollow sections hot finished and cold formed, UB, UC, UBP, PFC; the names in [FORMAT.md §4.3](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md)). An unknown name is an error that lists those of its series.

A deep beam bends also by shear: `Avy`/`Avz` in the section, or `"shearDeformation": true` in the analysis (the shear areas then from `shape`), make the frames Timoshenko beams, exact with any division. The same key makes the shells thick (the DKMT, the DKT when thin). Shells take orthotropic materials (`E2`, with `E` = E1, `nu` = ν12, `G` = G12) at an `angle` from the local x, and sections of `layers`; the result has the stresses of each ply in its axes and the Tsai–Wu index.

```js
const { fem } = Go().All();

// a deep cantilever, 2 m long and 0.6 m deep: shear adds P·L/(G·Av) to P·L³/(3EI)
const [P, L, b, h, E, G] = [1e5, 2, 0.3, 0.6, 3e10, 1.25e10];
const beam = fem.Solve({
    problem: "structural", elemType: "FRAME2D",
    nodes: [[0, 0], [L, 0]], elements: [[0, 1]],
    materials: { c: { E, G } }, sections: { s: { shape: { rect: [b, h] } } },
    supports: [{ nodes: 0, fix: "fixed" }], loads: [{ nodes: 1, fy: -P }],
    analysis: { type: "static", shearDeformation: true },
});
const I = (b * h ** 3) / 12, Av = (5 / 6) * b * h;
check(-beam.nodes.uy[1], (P * L ** 3) / (3 * E * I) + (P * L) / (G * Av), 1e-9);

// a strip of carbon fibre [0/90/90/0], 4 × 1 m in 8 × 2 cells, pulled along its fibres at 0°
const cfrp = { E: 140e9, E2: 10e9, nu: 0.3, G: 5e9, rho: 1600, Xt: 1500e6, Xc: 1200e6, Yt: 50e6, Yc: 200e6, S12: 70e6 };
const ply = (angle) => ({ material: "cfrp", t: 0.25e-3, angle });
const r = fem.Solve({
    problem: "structural", mesh: { rect: { lx: 4, ly: 1, nx: 8, ny: 2, elemType: "SHELL3D" } },
    materials: { cfrp }, sections: { lam: { layers: [ply(0), ply(90), ply(90), ply(0)] } },
    supports: [{ nodes: "all", fix: ["uz", "rx", "ry", "rz"] }, { nodes: { x: 0, y: 0 }, fix: ["ux", "uy"] }, { nodes: { x: 0 }, fix: ["ux"] }],
    loads: [{ boundary: { x: 4 }, qx: 1e5 }],
});
const p0 = r.shells.plies[0][0]; // the bottom 0° ply of the first element
check(r.shells.Nx[0][3], 1e5, 1e-6);
check(p0.bottom[0] > 5 * r.shells.plies[0][1].bottom[0], true); // the fibres along the load take it
```

- With `layers`, the section needs no material: its weight is that of the mean density. `B` couples stretching and bending in an unsymmetric laminate (it curls when heated).
- With the shear deformation frames also have the rotary inertia of their sections in their mass, and the geometric stiffness of their exact shapes: Timoshenko's frequencies and Engesser's buckling load. The shears `Qx`, `Qy` of shells come from the moments as before.
- A shell may yield (`"plasticity": {fy}` in `properties`): von Mises in isotropic layers (with the transverse shears of a thick shell), Hill's in orthotropic ones (`fy`, `fy2`, `fs12` of the material), points across each layer, the static analysis to its limit load:

```js
const { fem } = Go().All();

// a steel plate 1 × 0.2 m, 50 mm thick, clamped at one end and held in plane strain (εy = 0), pushed at the other
const r = fem.Solve({
    problem: "structural", mesh: { rect: { lx: 1, ly: 0.2, nx: 16, ny: 2, elemType: "SHELL3D" } },
    materials: { s: { E: 2e11, nu: 0 } }, sections: { p: { t: 0.05 } },
    properties: [{ elements: "all", plasticity: { fy: 250e6 } }],
    supports: [{ nodes: "all", fix: ["uy", "rx"] }, { nodes: { x: 0 }, fix: "fixed" }],
    loads: [{ boundary: { x: 1 }, qz: -1e4 }],
    analysis: { type: "static", collapse: true },
});
const Mp = (250e6 * 0.2 * 0.05 ** 2) / 4 * (2 / Math.sqrt(3)); // the plastic moment in plane strain
const ratio = (r.plastic.peakFactor * 1e4 * 0.2 * 1) / Mp;
check(ratio > 0.96 && ratio < 1.0, true); // seven points through the thickness: about 4 % under it
check(r.summary.max.plasticStrain.value > 0, true);
```

## Response spectrum

`"type": "spectrum"` takes the modes and excites each with the acceleration that a spectrum gives at its period: a table `[[T, Sa], …]` or that of EN 1998-1 (`{"ec8": {ag, ground, type, importance, q}}`: elastic, or of design with the behaviour factor `q`). The peaks of each result are combined over the modes (CQC) and the directions (SRSS or the 30 % rule): magnitudes, without sign. `spectrum` in the result has each mode's period, Sa and base shear, the base shear along each direction and the share of the mass that the modes take (it should be 90 %).

```js
const { fem } = Go().All();

// a water tower: a mass of 20 t on a steel column 12 m high, ground C, ag 0.16 g, elastic spectrum
const [m, H, EI] = [20000, 12, 2e11 * 8e-4];
const r = fem.Solve({
    problem: "structural", elemType: "FRAME2D",
    nodes: [[0, 0], [0, H]], elements: [[0, 1]],
    materials: { steel: { E: 2e11, rho: 1e-6 } }, // the column's own mass left out
    sections: { s: { A: 0.03, Iz: 8e-4 } },
    supports: [{ nodes: 0, fix: "fixed" }],
    masses: [{ nodes: 1, m }],
    analysis: { type: "spectrum", modes: 2, spectrum: { ec8: { ag: 0.16 * 9.81, ground: "C" } } },
});
const T = 2 * Math.PI * Math.sqrt(m / ((3 * EI) / H ** 3)); // one mass on a cantilever
check(r.spectrum.modes[0].period, T, 1e-3);
const Sa = r.spectrum.modes[0].Sa.x; // here between TC and TD: ag·S·2.5·TC/T
check(Sa, 0.16 * 9.81 * 1.15 * 2.5 * (0.6 / T), 1e-3);
check(r.spectrum.baseShear.x, m * Sa, 1e-3);
check(r.reactions.mz["0"], m * Sa * H, 1e-3); // the moment at its foot
check(r.nodes.ux[1], Sa / (2 * Math.PI / T) ** 2, 1e-3);
```

- Gravity is not part of it: analyse the gravity loads statically and add the seismic result (with both signs) as the code asks.
- With `q` the design spectrum (no damping correction); `directions: {x: 1, y: 1}` excites both horizontals, and z (y in 2D) takes the vertical spectrum.

## One-way parts

Cables and slender braces work only in tension, struts and contacts only in compression, the ground only pushes. `only` in `properties` makes trusses one way; `unilateral: "+"` makes a support (or a spring of nodes) push only along +, the node free to lift off. The static analysis finds which work, solving again until none works the wrong way; `unilateral` in the result tells which are out.

```js
const { fem } = Go().All();

// a square panel of trusses with two diagonals that work only in tension, pushed sideways: one is slack and the other
// carries the shear
const H = 1e4;
const panel = fem.Solve({
    problem: "structural", elemType: "TRUSS2D",
    nodes: [[0, 0], [3, 0], [3, 3], [0, 3]],
    elements: [[0, 3], [1, 2], [3, 2], [0, 1], [0, 2], [1, 3]],
    materials: { steel: { E: 2e11 } }, sections: { s: { A: 1e-3 } },
    properties: [{ elements: [4, 5], only: "tension" }],
    supports: [{ nodes: [0, 1], fix: "pinned" }],
    loads: [{ nodes: 3, fx: H }],
});
check(panel.elements.N[4][0], H * Math.SQRT2);
check(panel.unilateral.slack[0], 5, 0);

// a beam of two spans on supports that only push, loaded on its first span: the far end lifts off (with supports
// that hold both ways it would pull down qL/16), and the first span is simply supported
const [L, q, EI] = [4, -1e4, 2e11 * 1e-4];
const beam = fem.Solve({
    problem: "structural", elemType: "FRAME2D",
    nodes: [[0, 0], [L, 0], [2 * L, 0]], elements: [[0, 1], [1, 2]],
    materials: { steel: { E: 2e11 } }, sections: { s: { A: 0.01, Iz: 1e-4 } },
    supports: [{ nodes: [0, 2], fix: ["uy"], unilateral: "+" }, { nodes: 1, fix: "pinned" }],
    loads: [{ elements: 0, qy: q }],
});
check(beam.unilateral.lifted[0].node, 2, 0);
check(beam.unilateral.lifted[0].gap, (-q * L ** 4) / (24 * EI));
check(beam.reactions.fy["0"], (-q * L) / 2);
```

- Each load combination finds its own (one-way parts do not add up); buckling takes those that work under its loads.
- A slack truss has `N` 0 and no stiffness: if what is left is a mechanism (a node held only by slack cables, a beam lifted off all its supports), the error tells which were out.

## Ground and contact

The ground under a surface is a spring per unit area along its normal: `springs` with `boundary` (the sides and faces of the continuum) or `elements` (shells) and `k: {n}`, linear, or only pushing (`unilateral`), with a `gap` or a `curve` of pressure against penetration. Two bodies that may touch are a pair of `contacts`: a slave surface (the finer one) and a master; the static analysis finds where they touch. With `friction` (Coulomb's μ), `self` (one surface touching itself), geometry nonlinear (large sliding) or the transient analysis (geometry nonlinear) the contact goes by a penalty, in load steps or time steps.

```js
const { fem } = Go().All();

// a stiff footing 2 m wide on a ground that only pushes, loaded 0.6 m off its centre (beyond B/6): it lifts off, and
// the ground presses along 3·(B/2 − e) = 1.2 m from the loaded edge, up to 2N/1.2 there
const [B, N, e] = [2, 1e5, 0.6];
const footing = fem.Solve({
    ...fem.Rect({ lx: B, ly: 0.4, nx: 40, ny: 2 }),
    problem: "structural",
    materials: { concrete: { E: 1e14, nu: 0 } }, sections: { s: { t: 1 } },
    supports: [{ nodes: 0, fix: ["ux"] }],
    springs: [{ boundary: "bottom", k: { n: 1e8 }, unilateral: true }],
    loads: [{ nodes: { near: [B / 2 + e, 0.4] }, fy: -N }],
});
check(footing.surfaceSupports[0].maxPressure, (2 * N) / 1.2, 0.03);

// a block on another of a different mesh, pressed from above: the pressure goes through uniform
const lower = fem.Rect({ lx: 1, ly: 0.5, nx: 4, ny: 2 });
const upper = fem.Rect({ lx: 1, ly: 0.5, nx: 3, ny: 2, origin: [0, 0.5] });
const n0 = lower.nodes.length, e0 = lower.elements.length;
const blocks = fem.Solve({
    problem: "structural", elemType: "QU04",
    nodes: [...lower.nodes, ...upper.nodes],
    elements: [...lower.elements, ...upper.elements.map((el) => el.map((k) => k + n0))],
    elementSets: { lower: [...Array(e0).keys()], upper: upper.elements.map((_, i) => e0 + i) },
    materials: { m: { E: 1e9, nu: 0.3 } }, sections: { s: { t: 1 } },
    supports: [{ nodes: { y: 0 }, fix: ["uy"] }, { nodes: 0, fix: ["ux"] }, { nodes: { near: [0, 1] }, fix: ["ux"] }],
    loads: [{ boundary: { y: 1 }, p: 1e6 }],
    contacts: [{ slave: { elements: "upper", boundary: { y: 0.5 } }, master: { elements: "lower", boundary: { y: 0.5 } } }],
});
check(blocks.contact.pairs[0].maxPressure, 1e6, 1e-9);

// the upper block, pressed, dragged by its top 1 cm with friction 0.3: it slides, and the friction is μ·N
const dragged = fem.Solve({
    problem: "structural", elemType: "QU04", planeType: "planeStress",
    nodes: [...lower.nodes, ...upper.nodes],
    elements: [...lower.elements, ...upper.elements.map((el) => el.map((k) => k + n0))],
    elementSets: { lower: [...Array(e0).keys()], upper: upper.elements.map((_, i) => e0 + i) },
    materials: { m: { E: 1e9, nu: 0.3 } }, sections: { s: { t: 1 } },
    supports: [{ nodes: { y: 0 }, fix: ["ux", "uy"] }, { nodes: { y: 1 }, fix: { ux: 0.01 } }],
    loads: [{ boundary: { y: 1 }, p: 1e6 }],
    contacts: [{ slave: { elements: "upper", boundary: { y: 0.5 } }, master: { elements: "lower", boundary: { y: 0.5 } }, friction: 0.3 }],
    analysis: { type: "static", increments: 4 },
});
check(-dragged.contact.pairs[0].force[0], 0.3e6, 1e-6);
```

- Both surfaces of a pair are at the same place: `elements` with `boundary` tells which body each one is of.
- Without friction nor `self`, static and geometry linear, the contact is exact (dual mortar); otherwise by the penalty: `penalty` (default 100, times E/h) sets how stiff, a pressure p going through by p·h/(100·E). The ground supports that are not linear are for the static analysis (other analyses take them linear).
- `method: "dual"` in a pair takes the contact without a penalty also with friction and large sliding: exact contact and stick, whatever the stiffness. For all the solids, 2D and 3D, and shells, static or transient with `geometry: "nonlinear"` (not the explicit method), `self` too (of the continuum). In dynamics it never adds energy; an impact takes a little, less with a finer mesh (almost all of it in shells). Give enough `increments` to slide less than an element in each. Take the softer body as the slave (a stiff one with the finer mesh gives pressures that alternate). `method: "penalty"` forces the penalty (to compare them).
- Friction depends on the path: give the loads in the order they come (`fixed` loads first), and enough `increments`. `contact.pairs[].points[]` has `shear` and `slip`, and with geometry nonlinear `path[i].contact` the force [x, y, z] on the slave of each pair at each step.
- In the transient analysis contact needs `geometry: "nonlinear"`; a little stiffness damping (`damping: { rayleigh: { alpha: 0, beta: … } }`) calms the vibrations the penalty and friction excite.
- `nodes.contactPressure` and `nodes.groundPressure`, and in the viewer `Contact_Pressure` and `Ground_Pressure`.

## Modes

```js
const { fem } = Go().All();

const r = fem.Solve({
    ...fem.Beam({ L: 0.8, n: 1 }),
    problem: "structural",
    materials: { aluminium: { E: 69e9, rho: 2700 } },
    sections: { s: { shape: { rect: [0.04, 0.003] } } },
    supports: [{ nodes: "start", fix: "fixed" }],
    analysis: { type: "modal", modes: 3 }, // each bar is divided into 4
});
const f1 = (1.875104 ** 2 / (2 * Math.PI * 0.8 ** 2)) * Math.sqrt((69e9 * 0.003 ** 2) / (12 * 2700));
check(r.modes[0].f, f1, 1e-3);
checkTrue(r.modes[0].effectiveMassRatio.y > 0.6);
```

A structure without supports has rigid body modes (`f: 0`), which are added to the ones asked for.

## Buckling

```js
const { fem } = Go().All();

const r = fem.Solve({
    ...fem.Beam({ L: 3, n: 1, direction: [0, 1] }),
    problem: "structural",
    materials: { steel: { E: 210e9, rho: 7850 } },
    sections: { s: { shape: { rect: [0.05, 0.05] } } },
    supports: [{ nodes: "start", fix: "fixed" }],
    loads: [
        { nodes: "end", fy: -10000 }, // multiplied by the factor
        { gravity: [0, -9.81], fixed: true }, // there as it is
    ],
    analysis: { type: "buckling", modes: 2, frameDivisions: 8 },
});
const EI = (210e9 * 0.05 ** 4) / 12, q = 7850 * 0.05 ** 2 * 9.81;
// Timoshenko: P + 0.3·q·L ≈ π²·EI/(4L²) for a cantilever with its weight
check(r.summary.criticalFactor * 10000, (Math.PI ** 2 * EI) / (4 * 3 ** 2) - 0.3 * q * 3, 5e-3);
```

`type: "buckling"` gives the factors by which the loads must be multiplied for the structure to buckle (`r.buckling`, each with its `factor` and `shape`; the lowest in `r.summary.criticalFactor`), from a linear static analysis and the geometric stiffness of each element ([FORMAT.md §6.2b](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md#62b-buckling)). The loads marked `fixed: true` (the weight, a prestress) are not multiplied. Frames, trusses, shells and the continuum buckle, including a frame that turns sideways (lateral–torsional). A factor below 1 means the loads already buckle it. It is the load of the perfect structure: imperfections and plasticity lower it, much in thin shells; The viewer animates the shapes as it does the modes.

Past the linear factor, the path itself: a static analysis with `geometry: "nonlinear"` tells at each step whether the equilibrium is stable (`r.path[i].unstable`, the directions in which it is not) and finds where it stops being so (`r.critical`: `limit` where the load peaks and the structure snaps, `bifurcation` where another path crosses, as a perfect column's buckled one).

```js
const { fem } = Go().All();

const column = (P, analysis) => ({
    ...fem.Beam({ L: 3, n: 2, direction: [0, 1] }),
    problem: "structural",
    materials: { steel: { E: 210e9 } },
    sections: { s: { shape: { rect: [0.05, 0.05] } } },
    supports: [{ nodes: "start", fix: "pinned" }, { nodes: "end", fix: ["ux"] }],
    loads: [{ nodes: "end", fy: -P }],
    analysis: { frameDivisions: 8, ...analysis },
});
const PE = fem.Solve(column(1000, { type: "buckling", modes: 1 })).summary.criticalFactor * 1000; // Euler's load
// the perfect column, past Euler's load: a bifurcation, and the column stays straight (unstable)
const perfect = fem.Solve(column(1.5 * PE, { type: "static", geometry: "nonlinear", increments: 4 }));
checkTrue(perfect.critical[0].kind === "bifurcation" && Math.abs(perfect.critical[0].load * 1.5 - 1) < 0.01);
// bowed by L/500 in its buckling shape, at 0.8·PE its middle goes out about 4 times as much
const bowed = fem.Solve(column(0.8 * PE, { type: "static", geometry: "nonlinear", increments: 4, imperfection: { mode: 1, amplitude: 3 / 500 } }));
check(Math.abs(bowed.nodes.ux[1]), ((3 / 500) * 0.8) / (1 - 0.8), 0.02);
```

`imperfection` adds the shapes of linear buckling (`mode`, from 1) to the geometry, each with its largest translation `amplitude`; the structure then bends from the first load, as a real one, and with `control: "arcLength"` the path shows its limit load if it has one (a shell, an arch), below the linear factor. Or keep it perfect and add `branch: "secondary"` (with `control: "arcLength"`): at the first bifurcation the path leaves along the buckled shape and follows it ([FORMAT.md §6.1](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md#61-static), stability). Here too a load may be `fixed: true` (the weight): it is applied first and stays, and the path, its critical points and the load factor are those of the other loads.

## Response to harmonic loads

```js
const { fem } = Go().All();

const r = fem.Solve({
    ...fem.Beam({ L: 4, n: 1 }),
    problem: "structural",
    materials: { m: { E: 210e9, rho: 7850 } },
    sections: { s: { shape: { rect: [0.1, 0.2] } } },
    supports: [{ nodes: "start", fix: "fixed" }],
    loads: [{ nodes: "end", fy: 1000 }], // an amplitude
    analysis: { type: "harmonic", method: "modal", modes: 4, frequencies: { from: 1, to: 30, steps: 290 }, damping: { ratio: 0.02 } },
    output: { history: [{ nodes: "end", fields: ["uy"] }] },
});
const peak = r.summary.peaks[0];
check(peak.frequency, 10.45, 0.01);
// h.amplitude[i][j], h.phase[i][j]: frequency i, node j of the selection
checkTrue(r.history[0].amplitude.length === 291);
```

To see it in the 3D viewer at one of the frequencies: `fem.ViewerUpdate(model, { frequency: 8 })` sends the vibration at 8 Hz, with its real size.

## Response in time

`functions` are multiplied by the loads that name them. Ask in `output.history` for what you want to keep: the maxima (`max`, `tMax`…) are those of every step, whatever `every` is.

```js
const { fem } = Go().All();

const r = fem.Solve({
    ...fem.Beam({ L: 0.8, n: 1 }),
    problem: "structural",
    materials: { m: { E: 69e9, rho: 2700 } },
    sections: { s: { shape: { rect: [0.04, 0.003] } } },
    supports: [{ nodes: "start", fix: "fixed" }],
    masses: [{ elements: 0, atDistance: 0.732, m: 0.19 }], // a phone near the tip
    loads: [{ nodes: "end", fy: -5, function: "blow" }],
    functions: { blow: { type: "table", t: [0, 0.01, 0.02], v: [0, 1, 0], after: 0 } },
    analysis: { type: "transient", method: "modal", modes: 4, dt: 0.0005, steps: 4000, damping: { ratio: 0.006 } },
    output: { every: 10, history: [{ nodes: "end", fields: ["uy", "ay"] }, { elements: 0, at: 0, fields: ["Mz"] }] },
});
const h = r.history[0]; // h.values[i][j]: step i, node j
checkTrue(h.values.length === 401 && r.time.length === 401);
checkTrue(h.min[0] < 0 && h.tMin[0] > 0);
```

`method: "modal"` integrates each mode exactly and is the fastest; `direct` (the default) is Newmark on the whole structure. Newmark's parameters may be changed: what is not stable for that `dt` is an error.

With large displacements and rotations (a pendulum, a mast that whips, a cable that swings) add `geometry: "nonlinear"` to the analysis: each step is then solved by Newton with a scheme that keeps the energy exactly ([FORMAT.md §6.4](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md#64-transient)), stable with any `dt` where Newmark's would blow up. `r.energy` has the kinetic and strain energy, the work of the loads and what the damping took at each kept step; without damping `r.energy.balance` (about 10⁻⁸) tells that nothing was lost. It costs a few factorisations per step instead of one for the whole run.

For what snaps and folds, a tube crushed into lobes, a crash box, an impact, a wave, use `method: "explicit"` instead ([FORMAT.md §6.4b](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md#64b-transient-by-the-explicit-method)): central differences with the mass lumped, no system to solve, substeps below the stable one (microseconds: a slow crushing takes thousands, so give the density a factor, mass scaling, and keep `r.energy.kinetic` small against `r.energy.strain`). It takes all the elements of the nonlinear geometry, alone or mixed (solids in 2D and 3D, trusses, frames, shells), with the plasticity of solids and shells (solids: plastic strains of any size) and their contact (`self` too), and moves the supports with values along `analysis.motion` (a function) or at a constant speed. `r.explicit.drive` is the force of those supports at each instant. Such a run takes minutes: solve it once and save it in a slide (`fem.SaveToSlide(fem.ToViewer(model, {animation: {frames: 31}, fields: ["Shell_Top_Von_Mises", "Plastic_Strain", "Contact_Pressure"]}))`), not in a node that answers live.

With `geometry: "nonlinear"`, static or in time, a load with `"follower": true` turns with the structure ([FORMAT.md §5.2](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md#52-structural-loads)): a pressure acts on the surface as it is now (the water on a roof that sags gets deeper), a force at a node of a frame or shell turns with the node, and the loads of a frame turn with the bar. Use it where the load comes from something that moves with the structure (a fluid, a thruster, a cable fixed to it); the others (weight, a load hung from a fixed point) are dead. A column pushed along its axis by a load that follows its top does not buckle; in time it flutters.

## Earthquakes

The base moves; displacements are relative to it.

```js
const { fem } = Go().All();

const accelerogram = [];
for (let i = 0; i < 500; i++) accelerogram.push(0.3 * Math.sin(2 * Math.PI * 1.5 * i * 0.02) * Math.exp(-((i - 250) ** 2) / 8000));

const r = fem.Solve({
    problem: "structural",
    elemType: "FRAME2D",
    nodes: [[0, 0], [0, 3], [5, 3], [5, 0]],
    elements: [[0, 1], [1, 2], [2, 3]],
    materials: { m: { E: 30e9, rho: 2500 } },
    sections: { s: { shape: { rect: [0.3, 0.3] } } },
    supports: [{ nodes: { y: 0 }, fix: "fixed" }],
    masses: [{ elements: 1, mPerLength: 4000 }],
    functions: { quake: { type: "table", dt: 0.02, v: accelerogram } }, // in g
    analysis: { type: "transient", dt: 0.01, steps: 1000, base: { direction: "x", function: "quake", scale: 9.81 }, damping: { ratio: 0.05 } },
    output: { absoluteAcceleration: true, history: [{ nodes: 1, fields: ["ux", "ax"] }] },
});
checkTrue(Math.abs(r.history[0].max[0]) > 0 && r.rayleigh.alpha > 0);
```

## One degree of freedom

```js
const { fem } = Go().All();

const ag = [];
for (let i = 0; i < 400; i++) ag.push(Math.sin(i * 0.05));
const exact = fem.SdofDuhamel({ m: 1, k: 400, xi: 0.05, dt: 0.01, ag });
const newmark = fem.SdofNewmark({ m: 1, k: 400, xi: 0.05, dt: 0.01, ag });
check(newmark.u[399], exact.u[399], 0.05);
check(fem.Amplification(1, 0.05).D, 10);
```

## Heat

```js
const { fem } = Go().All();

const wall = {
    ...fem.Rect({ lx: 0.2, ly: 0.1, nx: 8, ny: 2 }),
    problem: "thermal",
    materials: { m: { k: 1.5, rho: 2000, c: 900 } },
    loads: [
        { boundary: "left", h: 8, Tinf: 20 },
        { boundary: "right", h: 25, Tinf: 0 },
    ],
};
const steady = fem.Solve(wall);
const q = 20 / (1 / 8 + 0.2 / 1.5 + 1 / 25);
check(steady.nodes.qx[0], q);

const cooling = fem.Solve({
    ...wall,
    analysis: { type: "thermalTransient", dt: 600, steps: 200, T0: 20 },
    output: { history: [{ nodes: "left", fields: ["T"] }] },
});
check(cooling.history[0].values[200][0], steady.nodes.T[0], 0.02);
```

## Thermal stresses

Either a temperature change as a load (`dT`), or the problem `thermomechanical`, which solves the heat first at each step.

```js
const { fem } = Go().All();

const bar = {
    ...fem.Beam({ L: 2, n: 1 }),
    materials: { steel: { E: 210e9, alpha: 1.2e-5, k: 50, rho: 7850, c: 460 } },
    sections: { s: { shape: { rect: [0.1, 0.1] } } },
    supports: [{ nodes: "all", fix: "fixed" }],
};
const a = fem.Solve({ ...bar, problem: "structural", loads: [{ elements: 0, dT: 30 }] });
check(a.elements.N[0][0], -210e9 * 0.01 * 1.2e-5 * 30);

const b = fem.Solve({
    ...bar,
    problem: "thermomechanical",
    loads: [{ elements: "all", h: 50, Tinf: 50 }], // heated by the air
    analysis: { type: "thermomechanical", dt: 60, steps: 600, T0: 20, Tref: 20 },
    output: { every: 60, history: [{ nodes: 0, fields: ["T"] }, { elements: 0, fields: ["N"] }] },
});
const N = b.history.find((h) => h.field === "N");
check(N.values[10][0], a.elements.N[0][0], 0.01);
```

## Heat and structure together

`thermomechanical` also takes solids whose structure is not linear: properties given by tables of temperatures, plasticity, contact (with the heat that goes through it) and large displacements. With `coupling: "twoWay"` the structure heats too: the plastic flow, the friction and the elastic strain (FORMAT.md §6.7b).

```js
const { fem } = Go().All();

// a block held at its ends, heated by 400 degrees and cooled again: hot it yields, cold it is left in tension
const E = 2e11;
const weld = fem.Solve({
    ...fem.Rect({ lx: 1, ly: 0.5, nx: 4, ny: 2 }),
    problem: "thermomechanical",
    materials: { steel: { E, nu: 0.3, rho: 7800, k: 50, c: 500, alpha: 1e-5, fy: [[0, 3e8], [400, 1e8]] } },
    properties: [{ elements: "all", material: "steel", plasticity: true }],
    supports: [{ nodes: "left", fix: ["ux"] }, { nodes: "right", fix: ["ux"] }, { nodes: "bottom", fix: ["uy"] }],
    temperatures: [{ nodes: "all", T: 400, function: "cycle" }],
    functions: { cycle: { type: "table", t: [0, 10, 20], v: [0, 1, 0] } },
    analysis: { type: "thermomechanical", dt: 1, steps: 20, T0: 0, Tref: 0 },
    output: { fields: [10, 20], history: [{ nodes: 0, fields: ["T", "uy"] }] },
});
check(weld.snapshots[0].nodes.sxx[0], -1e8, 1e-4); // at 400 degrees, its yield strength there
check(weld.snapshots[1].nodes.sxx[0], 3e8, 1e-4); // back at 0: residual tension, up to the yield strength cold

// pulled fast, it heats by its plastic flow: 0.9 of its work, over rho*c
const pull = fem.Solve({
    ...fem.Rect({ lx: 1, ly: 0.5, nx: 4, ny: 2 }),
    problem: "thermomechanical",
    materials: { steel: { E, nu: 0.3, rho: 7800, k: 50, c: 500, alpha: 0, fy: 3e8 } },
    properties: [{ elements: "all", material: "steel", plasticity: true }],
    supports: [{ nodes: "left", fix: ["ux"] }, { nodes: "right", fix: { ux: 0.02 } }, { nodes: "bottom", fix: ["uy"] }],
    functions: { pull: { type: "ramp", t1: 1 } },
    analysis: { type: "thermomechanical", coupling: "twoWay", motion: "pull", dt: 0.05, steps: 20, T0: 293, Tref: 293 },
    output: { fields: "last", history: [{ nodes: 0, fields: ["T", "uy"] }] },
});
check(pull.snapshots[0].nodes.T[0] - 293, (0.9 * 3e8 * (0.02 - 3e8 / E)) / (7800 * 500), 0.01);
```

## The 3D viewer

`fem.ToViewer` gives a `.glb` and its FEM results, with the diagrams that are asked for. Save them once and load them in a slide (its 3D Model panel, and **Files**). With modal superposition the file has the modes, and a message moves them. A model that an AI agent has just solved, given to the flow that shows its models, is not solved again: the first `ToViewer`, `ViewerUpdate` or `SectionStresses` of that same model takes the agent's solution, so that a large model fits in the time limit of the script.

```js
const { fem } = Go().All();

const x = fem.ToViewer(
    {
        ...fem.Beam({ L: 4, n: 1 }),
        problem: "structural",
        materials: { m: { E: 210e9, rho: 7850 } },
        sections: { s: { shape: { rect: [0.1, 0.2] } } },
        supports: [{ nodes: "start", fix: "fixed" }],
        loads: [{ nodes: "end", fy: -1000 }],
        analysis: { type: "transient", method: "modal", modes: 4, dt: 0.002, steps: 500 },
    },
    { diagrams: ["Mz"], normalize: "max" },
);
// the beam, the strip of Mz, and the loads, the supports and the reactions
checkTrue(x.glb.length > 1000 && x.results.meshResults.length === 6);

// In the node that animates it: the coordinates of an instant, with the layout (kept in kvStore).
const message = { femResultsModalValues: fem.ViewerCoordinates(x.result.modalCoordinates[100], x.layout) };
checkTrue(message.femResultsModalValues.length === 6);
```

The loads on surfaces (shells and faces of solids) are drawn as arrows outside the structure, one for each zone of a regular grid with its mean value, in rows and columns that also follow the walls of a tank, a cone or a dome: red where they push, blue where they suck. The result `Load_Pressure` (Pa) shows the same load on each element as a colour (positive pushing, negative sucking): in static models and with `superposition`.

The viewer draws the bars as solids of their sections only with the colours of a result of their own (a displacement, the temperature…); otherwise (no result, an internal force, a result of the shells) as thin lines (*Bar size as lines* in the FEM settings), so that they hide neither the scene under the FEM model nor the shells they hold. Without a result, the button *Draw the bars in 3D* of their collection (FEM objects) draws them as solids too, without colours. A diagram is seen when its force is the result chosen in the viewer: the bars are lines, without colours, and the strip has them. The **loads** (red arrows) and the **supports** (blue: a pyramid where a node is held, a cube where it is fixed, springs at elastic supports and on the ground) are two more meshes, which the viewer shows by itself when the bars are lines (an internal force is shown), or with *Show loads* and *Show supports* in the FEM settings; the pointer tells what each is (`Fz = −15.0 kN`). The **reactions** of a static result are two more: their forces (green arrows, one for each component, Rx, Ry and in 3D Rz, ending at the support symbol: `Rz = 516 kN (node 4)`), shown with *Show force reactions*, and their moments (purple arcs around the axis of each component, by the right hand: `My = 11.0 kN·m (node 4)`), shown with *Show moment reactions*; both are off by default. The local axes of the shells, in which `Shell_Mx'`… are given (their moments in N·m/m; `Shell_M1` and `Shell_M2` are the principal ones, drawn with their directions), and those of the frames, in which their internal forces are given (x along the bar), are drawn by the viewer with the button of local axes of their collection (FEM objects). As lines, the bars reach their nodes even where their solids are cut at a joint; the mesh of a collection never shows that of the strips of the diagrams. `{symbols: false}` leaves the loads, the supports and the reactions out.

**Animations.** Results with steps (transients, nonlinear static paths, the inflation of a membrane) are animated by default, with the frames that fit; `{animation: false}` leaves only the result (the smallest live message). The viewer scales those of a single state by itself, from 0 to 1 (the **Animation** switch of its FEM tab). `{animation: true}` (or `{frames, duration, mode, loop}`) in the options of `ToViewer` gives the viewer frames that it plays by itself, with a bar over the 3D model, without messages: a vibration mode (`modal`, `mode: 2`), a buckling mode growing and shrinking, the response of a transient by modal superposition, the full fields of a direct or thermal transient at some instants (`frames`, 40 by default, at most 100: they make the file larger), or the steps of a static path (geometry nonlinear, plastic hinges, a pushover, the plasticity of the continuum), with the load factor of each on the bar: a snap-through, a column past buckling or a beam to its collapse loading up. The colours keep the range of the whole animation.

```js
const { fem } = Go().All();

const x = fem.ToViewer(
    {
        ...fem.Beam({ L: 1, n: 20, elemType: "BAR02" }),
        problem: "thermal",
        materials: { m: { k: 50, rho: 7850, c: 450 } },
        sections: { s: { A: 1e-4 } },
        temperatures: [{ nodes: "start", T: 100 }],
        analysis: { type: "thermalTransient", dt: 10, steps: 360, T0: 20 },
    },
    { animation: { frames: 37, duration: 6 } },
);
checkTrue(x.results.metadata.animation.frames.length === 37);
```

**Load cases, modes and an earthquake in one file.** `{superposition: true}` writes each load case of a linear static model as a state of the file, and the viewer adds them up with any factors. With `dynamics` it also has the vibration modes and the response along the time, to be combined with the cases:

```js
const { fem } = Go().All();
const frame = {
    problem: "structural", elemType: "FRAME2D",
    nodes: [[0, 0], [0, 4], [6, 4], [6, 0]], elements: [[0, 1], [1, 2], [2, 3]],
    materials: { steel: { E: 210e9, rho: 7850 } }, sections: { s: { A: 118e-4, Iz: 14920e-8, hy: 0.26 } },
    supports: [{ nodes: [0, 3], fix: "fixed" }],
    loads: [{ elements: "all", gravity: [0, -9.81], case: "G" }, { elements: 1, qy: -12000, case: "Q" }],
    loadCases: { G: { type: "permanent", label: "Self weight" }, Q: { type: "variable", label: "Live load" } },
    combinations: [{ rule: "ULS" }],
};
const x = fem.ToViewer(frame, { superposition: {
    dynamics: [{
        name: "quake",
        analysis: { type: "transient", method: "modal", modes: 3, dt: 0.01, steps: 400, damping: { ratio: 0.05 }, base: { direction: "x", function: "a" } },
        functions: { a: { type: "harmonic", frequency: 2 } },
        masses: [{ elements: 1, mPerLength: 600 }],
    }],
    combinations: [{ name: "seismic", factors: { G: 1, Q: 0.3, quake: 1 } }],
} });
checkTrue(x.results.metadata.states.map((s) => s.name).join(" ") === "G Q mode_1 mode_2 mode_3 quake_residual");
checkTrue(x.results.metadata.defaultCombination === "seismic");
```

Save it once with `fem.SaveToSlide`. From then on the node only sends factors by name in `dtm2sim`, without solving again: `femResultsModalValues: { G: 1.35, Q: 1.5 }`, or `femResultsHistory` with the coefficients along the time and the constant ones in `base`. The last state is the static correction, what the modes left out give ([FORMAT.md §11.0](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md#110-load-cases-modes-and-histories-in-one-file-superposition)). It is only for linear models: with plasticity, large displacements or one-way supports the cases do not add up, and it is an error.

**A response spectrum and the envelope.** With an analysis `spectrum` in `dynamics`, the file has the largest coefficient of each mode, and a combination with it has two values in each point, its loads + E and its loads − E. `envelope: true` adds the least and the greatest value of each point over all the combinations:

```js
const { fem } = Go().All();
const x = fem.ToViewer({
    problem: "structural", elemType: "FRAME2D",
    nodes: [[0, 0], [0, 4], [6, 4], [6, 0]], elements: [[0, 1], [1, 2], [2, 3]],
    materials: { steel: { E: 210e9, rho: 7850 } }, sections: { s: { A: 118e-4, Iz: 14920e-8, hy: 0.26 } },
    supports: [{ nodes: [0, 3], fix: "fixed" }],
    loads: [{ elements: "all", gravity: [0, -9.81], case: "G" }, { elements: 1, qy: -12000, case: "Q" }],
}, { superposition: {
    dynamics: [{ name: "EC8", analysis: { type: "spectrum", modes: 3, spectrum: { ec8: { ag: 1.6, ground: "C", q: 2 } } }, masses: [{ elements: 1, mPerLength: 600 }] }],
    combinations: [{ name: "seismic", factors: { G: 1, Q: 0.3, EC8: 1 } }, { name: "ULS", factors: { G: 1.35, Q: 1.5 } }],
    envelope: true,
} });
checkTrue(x.results.metadata.spectra[0].directions[0].peaks.length === 3);
checkTrue(x.results.metadata.sequences[0].labels.join(" ") === "min max");
```

In a message, the sign of the factor of the spectrum is the side: `femResultsModalValues: { G: 1, Q: 0.3, EC8: -1 }` is G + 0.3·Q − E. `{ envelope: 1 }` is the greatest of the envelope and `{ envelope: -1 }` the least. Both are calculated from the results saved in the slide, not in `fem.ViewerUpdate`.

**A moving load.** `moving` places a load at several positions along a line: each position is a state of the file, and a history goes over them by a variable, the position. A message moves the load with `femResultsParameters`, and between two positions calculated the viewer takes both in part:

```js
const { fem } = Go().All();
// a beam of two spans of 10 m and a truck of two axles, 4 m apart
const beam = {
    ...fem.Beam({ L: 20, n: 8 }),
    problem: "structural", elemType: "FRAME2D",
    materials: { steel: { E: 210e9 } }, sections: { s: { A: 0.02, Iz: 4e-4, hy: 0.5 } },
    supports: [{ nodes: 0, fix: { ux: 0, uy: 0 } }, { nodes: [4, 8], fix: { uy: 0 } }],
    loads: [{ elements: "all", qy: -10000, case: "G" }],
};
const values = [];
for (let x = 0; x <= 24; x += 2) values.push(x); // the front axle, until the truck has left
const x = fem.ToViewer(beam, { superposition: {
    moving: [{ name: "truck", label: "Truck", parameter: "x_truck", units: "m", values: values,
        path: [[0, 0], [20, 0]], loads: [{ fy: -200000 }, { offset: -4, fy: -100000 }] }],
    combinations: [{ name: "ULS", factors: { G: 1.35, truck: 1.35 } }],
    envelope: true,
} });
const h = x.results.metadata.histories[0];
checkTrue(h.axis === "parameter" && h.parameter === "x_truck" && h.values.length === values.length);
checkTrue(x.results.metadata.parameters[0].name === "x_truck");
checkTrue(x.results.metadata.states.length === 1 + values.length); // G and a position for each value

// saved once with fem.SaveToSlide(x, {slide}); then, in each message, where the truck is and the factors
const payload = { femResultsParameters: { x_truck: 7.3 }, femResultsModalValues: { G: 1.35, truck: 1.35 } }; // to dtm2sim
```

The load is a point load at each position, on the node that is there or in the span of the frame that passes by, and an axle off the line does not act. Instead of `path` and `loads`, `cases` names a load case of the model for each value (`""` where nothing acts). Two vehicles are two entries with two variables. The envelope takes the least and the greatest over the positions ([FORMAT.md §11.0](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md#110-load-cases-modes-and-histories-in-one-file-superposition)).

**A reduced model.** A nonlinear analysis may be too slow to follow a sensor, and its results do not add up. `fem.ReducedModel` analyses it once for several values of its parameters and keeps the few fields that give all those results. From then on, each message only needs their coefficients:

```js
const { fem } = Go().All();
// a thin cantilever that bends a lot
const strip = (P) => ({
    ...fem.Rect({ lx: 1, ly: 0.05, nx: 10, ny: 1 }),
    problem: "structural",
    materials: { m: { E: 2e9, nu: 0.3 } },
    sections: { s: { t: 0.1 } },
    supports: [{ nodes: "left", fix: "fixed" }],
    loads: [{ nodes: "right", fy: -P / 2 }],
    analysis: { type: "static", geometry: "nonlinear" },
});
const cases = [0, 400, 800, 1200, 1600, 2000].map((P) => ({ parameters: { P }, model: strip(P) }));
const x = fem.ReducedModel(cases, { reduction: { tolerance: 0.001 } });
checkTrue(x.rom.error <= 0.001 && x.rom.states.length < cases.length);
checkTrue(x.rom.leaveOneOut < 0.05); // are there enough cases?

// in each message, with x.rom kept in kvStore or in the script
const q = fem.ReducedCoefficients(x.rom, { P: 1000 });
const payload = { femResultsModalValues: q }; // to dtm2sim: {pod_1: …, pod_2: …}

// the same, against its analysis: the lowest displacement
const lowest = (values) => Math.min(...values);
const uy = x.rom.states.map((name, k) => x.results.meshResults[0].resultFields.Disp_Y.modalValues["Disp_Y__" + (k + 1)].array);
const reduced = uy[0].map((_, i) => x.rom.states.reduce((sum, name, k) => sum + q[name] * uy[k][i], 0));
check(lowest(reduced), lowest(fem.Solve(strip(1000)).nodes.uy), 0.01);
```

The parameters must not change the mesh, and the values asked for must be among those of the cases. `rom.cases` is also the table to train a network with (an ONNX model of the pipeline), when there are many parameters: [FORMAT.md §11.0b](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md#110b-reduced-models-femreducedmodel).

**A parametric model.** When several actions act together on a nonlinear structure (an inflated membrane under the wind), nothing adds up and each combination of their values is an analysis of its own. `fem.ParametricModel` analyses the model at each point of some variables and saves every result whole; the viewer shows the point asked for, or interpolates between the points around it. The **families** say which variables change together, the actions that may be concomitant; the others keep their fixed value (their `default`). `fem.Points` gives the points of all the families, each once:

```js
const { fem } = Go().All();
// a thin cantilever that bends a lot, under a load P at its end and a load H along it
const strip = (p) => ({
    ...fem.Rect({ lx: 1, ly: 0.05, nx: 10, ny: 1 }),
    problem: "structural",
    materials: { m: { E: 2e9, nu: 0.3 } },
    sections: { s: { t: 0.1 } },
    supports: [{ nodes: "left", fix: "fixed" }],
    loads: [{ nodes: "right", fy: -p.P / 2, fx: p.H / 2 }],
    analysis: { type: "static", geometry: "nonlinear" },
});
const study = {
    name: "strip", play: "P",
    parameters: [{ name: "P", units: "N" }, { name: "H", units: "N" }],
    families: [
        { name: "bending", grid: { P: [0, 500, 1000, 1500] } },                       // H = 0
        { name: "with_pull", grid: { P: [0, 1000], H: [0, 2000] }, order: ["H", "P"] }, // together
    ],
};
const points = fem.Points(study);
checkTrue(points.length === 6); // 4 + 4, with P = 0 and P = 1000 without H shared
const x = fem.ParametricModel(study, points.map((parameters) => ({ parameters, model: strip(parameters) })));
checkTrue(x.points.every((c) => c.step !== undefined)); // a point that did not converge would have its problem instead
checkTrue(x.results.metadata.sequences[0].axis === "parameters");

// each step is the analysis of its point
const k = x.points.findIndex((c) => c.parameters.P === 1000 && c.parameters.H === 2000);
const uy = x.results.meshResults[0].resultFields.Disp_Y.modalValues["Disp_Y__" + (x.points[k].step + 1)].array;
check(Math.min(...uy), Math.min(...fem.Solve(strip({ P: 1000, H: 2000 })).nodes.uy), 1e-4);

// saved once with fem.SaveToSlide(x, {slide}); then, in each message, the values (those not given take their default)
const payload = { femResultsParameters: { P: 700, H: 1500 } }; // to dtm2sim: interpolated in the family with_pull
```

Each point is calculated from the start, in one call within the time limit of the function. The models have the same mesh; they are static, linear or not, or membranes. A value beyond those calculated is taken to the end, with a warning (`{P: 1500, H: 1500}` shows P = 1000, the largest of `with_pull`). Values that no family has together (two winds of two families at once) keep what was shown, and the viewer says why: those actions were not calculated together. [FORMAT.md §11.0c](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md#110c-parametric-models-fempoints-femparametricmodel).

To follow a calculation in real time, with loads, dimensions or supports that change, `fem.ViewerUpdate` sends the model as it is now. The slide needs a model saved with the same options (its meshes are recognised by their names; those the saved model lacks, added by a newer version, are left out). After `fem.Solve` of the same model (the same object, or the same JSON) the export does not solve it again: the solution is kept for it, with the steps of a nonlinear static path for its animation, so solving and showing cost one analysis:

```js
const { fem } = Go().All();

const update = fem.ViewerUpdate({
    ...fem.Beam({ L: 4, n: 1 }),
    problem: "structural",
    materials: { m: { E: 210e9 } },
    sections: { s: { shape: { rect: [0.1, 0.2] } } },
    supports: [{ nodes: "start", fix: "fixed" }],
    loads: [{ elements: 0, at: 0.3, fy: -10000 }],
});
const payload = { femModelUpdate: update }; // to dtm2sim
checkTrue(payload.femModelUpdate.meshes.length === 8); // the beam, N, Vy, Mz, the loads, the supports, the reactions and their moments
```

The script can save it in a slide, instead of a user. First, an Editor marks **The pipeline can replace this 3D model** in the 3D Model panel of the slide (its settings, **Files**), which also says how the slide is named. The viewers that show the slide load the new model by themselves. A slide is saved up to 10 times in a row and then once a minute, and nothing is done if it already has that model:

```js
const { fem, log } = Go().All();

const x = fem.ToViewer({
    ...fem.Rect({ lx: 2, ly: 1, nx: 8, ny: 4 }),
    problem: "structural",
    materials: { m: { E: 30e9, nu: 0.2 } },
    sections: { s: { t: 0.2 } },
    supports: [{ nodes: "left", fix: "fixed" }],
    loads: [{ nodes: "tr", fy: -1000 }],
});
const r = fem.SaveToSlide(x, { slide: "slide-1" });
if (!r.saved && r.reason === "too soon") {
    // it can be tried with a later message
}
checkTrue(r.saved);
checkTrue(fem.SaveToSlide(x, { slide: "slide-1" }).reason === "unchanged");
// another FEM model of the same slide, beside the first one (a cross section, another field...)
checkTrue(fem.SaveToSlide(x, { slide: "slide-1", fem: "seccion_A" }).saved);
```

## Stresses in cross sections

`fem.SectionStresses` draws the stresses inside some cross sections of the frames and trusses of a static model: the normal stress (`Normal_Stress`, σ = N/A − Mz·y/Iz + My·z/Iy), the shear stresses of the shear forces and the torsion (`Shear_Stress`, and its components `Shear_Stress_Y` and `Shear_Stress_Z` in the local axes of the bar) and `Von_Mises`. The section needs a `shape` (`rect`, `circle`, `tube`, or the `profile` of a round tube, CHS). In a 2D model each section is turned onto the plane of the structure, so that it is seen from the front, and goes beside its bar, on the side opposite to the diagram of the moment (past the loads drawn on the bar), where it does not hide the diagram. `SaveToSlide` saves each section as a FEM model of its own, `<fem>--<section>` (one alone: `<fem>`), with a small legend drawn in 3D next to it: each one has its result, and its placement, which moves its legend too.

```js
const { fem } = Go().All();

const portal = {
    problem: "structural",
    elemType: "FRAME2D",
    nodes: [[0, 0], [0, 3], [5, 3], [5, 0]],
    elements: [[0, 1], [1, 2], [2, 3]],
    materials: { m: { E: 210e9, nu: 0.3 } },
    sections: { s: { shape: { rect: [0.3, 0.5] } } }, // [width (local z), depth (local y)]
    supports: [{ nodes: { y: 0 }, fix: "fixed" }],
    loads: [{ elements: 1, qy: -20000 }, { nodes: 1, fx: 15000 }],
};
const cuts = fem.SectionStresses(
    portal,
    [
        { element: 0, at: 0, name: "A" }, // the base of the left column
        { element: 1, at: 0.5, name: "B" }, // the middle of the beam
    ],
    { name: "cuts", scale: 2 },
);
const B = cuts.sections[1];
check(B.sigmaMax, B.N / 0.15 + (B.Mz * 0.25) / 0.003125); // the bottom of the beam, in tension
checkTrue(B.Mz > 0 && cuts.results.meshResults.length === 2);

fem.SaveToSlide(fem.ToViewer(portal, { diagrams: ["Mz"] }), { slide: "slide-1" });
// the frame and its sections, each one a FEM model of the slide: sections--A and sections--B
const saved = fem.SaveToSlide(cuts, { slide: "slide-1", fem: "sections" });
checkTrue(saved.saved && saved.models[1].fem === "sections--B");
```

`sections` has, for each one, its forces (`N`, `Vy`, `Vz`, `T`, `My`, `Mz`) and `sigmaMin`, `sigmaMax`, `tauMax` and `vonMisesMax`. `at` is the fraction of the length (0.5 by default); at a point load, the forces are those just before it. Instead of `element` and `at`, `point` gives a point of the bar: `{ point: [2.5, 3] }` is the middle of that beam. `scale` enlarges the sections, `offset` places them (in the axes of the nodes, from their point of the bar, instead of beside it) and `flat: false` leaves them across the bar, as they are (by default in 3D). The sections of before that are not saved again go (`fem.RemoveFromSlide` of `sections` removes them all).

## Fabric, cables and air

Inflatable structures, tents and cable nets take their shape and their stiffness from their tension: the linear analyses do not apply. The `membrane` analysis ([FORMAT.md §6.8](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md#68-membrane)) follows large displacements, lets the fabric (`MEMBRANE3`) wrinkle and slacken and the cables (`CABLE3D`) go slack, and keeps the air of the chambers.

A cable stretched straight between two supports has no stiffness across it: a load at its middle sags it until the tension carries it. With E·A = 10⁵ N and 1 kN, it sags some 12.6 cm on each metre:

```js
const { fem } = Go().All();

const EA = 1e5, P = 1000;
const r = fem.Solve({
    problem: "structural", elemType: "CABLE3D",
    nodes: [[0, 0, 0], [1, 0, 0], [2, 0, 0]],
    elements: [[0, 1], [1, 2]],
    materials: { steel: { E: EA } },
    sections: { c: { A: 1 } },
    supports: [{ nodes: [0, 2], fix: "pinned" }, { nodes: 1, fix: "uy" }],
    loads: [{ nodes: 1, fz: -P }],
    analysis: { type: "membrane" },
});

const sag = -r.nodes.uz[1], T = r.elements.N[0][0];
const sin = sag / Math.hypot(1, sag);
check(2 * T * sin, P, 1e-3);                    // the two halves carry the load
check(T, EA * (Math.hypot(1, sag) - 1), 1e-3);  // and are stretched by their tension
check(r.convergence.converged, true);
```

A cable that hangs is given in the shape it was cut to (a parabola through its supports, which fixes its length at rest) with `rho` and `gravity`: the analysis hangs it under its weight first, which tensions it, and then applies the other loads, so a point load anywhere along it is carried. Without weight or air a cable or a fabric cut without tension is a mechanism under a load that is not along it.

An inflated structure is a mesh of `MEMBRANE3` (and its straps, `CABLE3D`), with:

- **the fabric per unit width**: `t: 1` and E·t in N/m. The card of a fabric gives its strength (daN/5 cm: ×200 for N/m) and its elongation under load; E·t is roughly the load over the elongation. Its warp (`orientation`, one vector per element if it turns with the surface) matters when the fabric is orthotropic, above all for its small shear stiffness `G`.
- **chambers**: the walls of each, its pressure and, if the valves are shut, `closed: true`: the wind that squeezes it raises its pressure (Boyle). The floor need not be meshed (`ground`).
- **the geometry at rest**: that of the cut fabric. The analysis inflates it first and applies the wind, snow or weight afterwards, the wind as pressures on the elements (`p`, positive along their normal); with `"follower": true` they push along the normal the fabric has now, as the air does, where the deflections are large enough to turn it.

A rubber that stretches to several times its length is another material, `"model": "neo-Hookean"`, and is inflated to a volume (`V` in the chamber) instead of to a pressure, because the pressure of a balloon falls once it is past a certain size. Whatever its shape as cut, the air ends by making a sphere of it, with p = 2·μt/R (μ = E/3), as in a soap bubble. An eighth of a cube of 1 m, with symmetry on its three planes:

```js
const { fem } = Go().All();

const n = 6, a = 0.5, R = 1.5, E = 1e6, t = 1e-3;
const nodes = [], elements = [], id = {};
const at = (...p) => (id[p] ??= nodes.push(p.map((i) => (a * i) / n)) - 1);
for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    for (const f of [(u, v) => at(u, v, n), (u, v) => at(n, u, v), (u, v) => at(v, n, u)]) {
        elements.push([f(i, j), f(i + 1, j), f(i + 1, j + 1)], [f(i, j), f(i + 1, j + 1), f(i, j + 1)]);
    }
}
const r = fem.Solve({
    problem: "structural", elemType: "MEMBRANE3", nodes: nodes, elements: elements,
    materials: { rubber: { model: "neo-Hookean", E: E } },
    sections: { wall: { t: t } },
    supports: [{ nodes: { x: 0 }, fix: "ux" }, { nodes: { y: 0 }, fix: "uy" }, { nodes: { z: 0 }, fix: "uz" }],
    chambers: [{ elements: "all", V: (4 / 3) * Math.PI * R ** 3 / 8 }],
    analysis: { type: "membrane", increments: 10 },
});
check(r.chambers[0].p, (2 * (E / 3) * t) / R, 0.03);
```

`chambers[0].path` has the pressure and the volume step by step, and `fem.ToViewer(model, { animation: true, mirror: ["x", "y", "z"] })` draws the whole balloon being inflated.

A fabric or cables **held by bars, shells or solids**, with the tension they are built with (a tensile roof on its masts, a stayed column), is a `static` analysis with `geometry: "nonlinear"` ([FORMAT.md §6.1b](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md)): the same `CABLE3D` and `MEMBRANE3` among `FRAME3D`, `SHELL3D`…, with `prestress` in their `properties`: the axial force (N) of a cable, the force per width (N/m) of a fabric, a number or `[warp, weft]`. It is the tension in the geometry given; the structure yields to it, so the one at the end is lower. A stay of 5 m that pulls the top of a column of 3 m:

```js
const { fem } = Go().All();

const E = 2e11, EA = 2e7, EI = 5e6, N0 = 1000, L = 5, h = 3;
const r = fem.Solve({
    problem: "structural", elemType: "FRAME3D",
    nodes: [[0, 0, 0], [0, 0, h], [L, 0, h]],
    elements: [[0, 1], [1, 2]],
    materials: { steel: { E: E } },
    sections: { column: { A: 1e-2, Iy: EI / E, Iz: EI / E, J: EI / E }, stay: { A: EA / E } },
    properties: [
        { elements: [0], section: "column" },
        { elements: [1], elemType: "CABLE3D", section: "stay", prestress: N0 },
    ],
    supports: [{ nodes: 0, fix: "fixed" }, { nodes: 2, fix: "pinned" }],
    analysis: { type: "static", geometry: "nonlinear" },
});

const d = N0 / (EA / L + 3 * EI / (h * h * h)); // the column bends towards the stay, which loses tension
check(r.nodes.ux[1], d, 1e-3);
check(r.elements.N[1][0], N0 - EA * d / L, 1e-3);
```

With many cables that go slack give `maxIterations: 300` in `analysis`. This analysis has no chambers of air.

What to look at: `membranes.N1` against the strength of the fabric, `summary.membrane.wrinkledArea` (a wrinkled fabric has lost its stiffness across the wrinkles: a large area is a structure close to folding), the tension of the straps (`elements.N`), the reactions of the anchors and the pressure of the chambers (`chambers`). If `convergence.converged` is false, the loads were more than the tension can carry from some fraction on (`convergence.load`), or the model is a mechanism (a cable network without supports in some direction).

The fabric moving in time, a gust that shakes the hangar or a tent that flaps, is the same model with `dt` and `steps` in `analysis`, `rho` in every material and a `function` on the loads that vary (§6.8 of [FORMAT.md](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md#68-membrane)): the chambers are inflated first, then the steps keep the energy exactly while the fabric wrinkles and the straps slacken. Ask for `output.history` (`uz` of a node, `N1` of an element, `N` of a strap) and look at `summary.peaks`. A step costs two to five iterations of the static analysis.

To follow it live, `fem.ViewerUpdate(model, options)` gives the message of a membrane model as of any other (`fem.Solve` first, for the values of the text panels: the update takes that result without solving again); the slide needs a model saved with the same options, and the mesh, the same. A membrane model with many cables does not fit in a message (700 kB): with `geometry: false` in the options of `ViewerUpdate` it goes without its mesh, that of the model saved, when only the pressures, the loads or the materials change.

A hangar of 2400 nodes takes 0.3 s inflated and 1 to 2.5 s with a strong wind: fine every few minutes, not for every sample. A script that solves several cases shares the time of the script among them with `timeLimit` (`fem.Solve(model, {timeLimit: 2})`): a membrane analysis that reaches it gives the fraction of the loads it reached (`convergence.load`, `convergence.timedOut`) instead of failing. `fem.ToViewer` of the same model right after takes that result without solving again.

## Calculating in a twin

A calculation per message is right for small models: a beam takes less than a millisecond, and 2000 steps of 60 degrees of freedom about 5 ms. Then:

- Keep what does not change (a mesh, a modal basis, the `layout` of the viewer) in `kvStore`, and not in global variables: there are several copies of each script, and several replicas.
- Put in `msg.payload` what is needed, not the whole result.
- A script may be stopped at any time: what must not be lost goes to `kvStore` before a long calculation.

This estimates the Young's modulus of a cantilever from its measured frequency, f ∝ √E:

```js
const { fem } = Go().All();

const frequency = (E) =>
    fem.Solve({
        ...fem.Beam({ L: 0.8, n: 1 }),
        problem: "structural",
        materials: { m: { E, rho: 2700 } },
        sections: { s: { shape: { rect: [0.04, 0.003] } } },
        supports: [{ nodes: "start", fix: "fixed" }],
        masses: [{ elements: 0, atDistance: 0.732, m: 0.19 }],
        analysis: { type: "modal", modes: 1 },
    }).modes[0].f;

const measured = frequency(71e9);
const E = 69e9 * (measured / frequency(69e9)) ** 2;
check(E, 71e9, 1e-6);
```

## Loads from the map

The geo sets of the slides (the forecast of a Weather node, a flood or a wind over the terrain of a FEM Runner node) give
the loads of a model at the asset: `geo.ReadFromSlide({slide, set, lon?, lat?, variables?, time?, from?, to?})` reads a
set at a point (by default the digital twin's asset) over its times, a vector as `{speed, direction}`, and
`geo.WindPressure({speed, height?, z0?, gust?})` gives the pressure of a wind at a height, q = ½·ρ·v², from its speed at
10 m by the logarithmic profile of the roughness. A face takes q times its pressure coefficient (`p`, or `qx`, `qy`,
`qz` on a bar: q times the coefficient times the width); a water level takes `hydrostatic: {level}` on the faces under
it. Run the model for the worst time of the forecast, or for each, and send the result with `fem.ToViewer` or a FEM
Runner node when the forecast changes. Where OpenFOAM calculated the wind around the buildings (a FEM Runner node of
type cfd_wind that named the buildings of its pressures, `cfdLoadBuildings`), the pressure coefficients of their walls
and roofs load a 3D model placed on one of them: `geo.CfdPressureLoads(model, {speed, direction, gust?, internal?,
origin: {lon, lat, bearing?, z?}, elements?})` gives `{loads, faces, loaded, q, minPressure, maxPressure, force,
warnings}`; add `loads` to those of the model (shells and membranes take q·(Cp − internal), free faces of solids q·Cp).
The model is in metres with z up, its (0, 0, 0) at `origin` and its y axis towards `bearing` (degrees from the north).
A FEM Runner node of type viewer or solve does the same by itself with *Loads of the wind of OpenFOAM* and
`payload.windLoad`. A mast of 12 m in the greatest gust of a forecast:

```js
const { fem } = Go().All();

// const forecast = geo.ReadFromSlide({ slide: "site", set: "forecast", variables: ["wind_10m"], from: now, to: tomorrow });
const forecast = { times: ["2026-12-24T12:00:00Z", "2026-12-24T15:00:00Z"], values: { wind_10m: { speed: [9, 14], direction: [250, 270] } } };
const speeds = forecast.values.wind_10m.speed;
const worst = speeds.indexOf(Math.max(...speeds));
// geo.WindPressure({ speed: speeds[worst], height: 12, z0: 0.05, gust: 1.6 }).q, here written out:
const v = speeds[worst] * (Math.log(12 / 0.05) / Math.log(10 / 0.05)) * 1.6;
const q = 0.5 * 1.25 * v * v;
const D = 0.3; // the diameter of the mast; a cylinder has a drag coefficient of about 0.7
const w = q * 0.7 * D;
const r = fem.Solve({
    ...fem.Beam({ L: 12, n: 1 }),
    problem: "structural",
    materials: { steel: { E: 210e9 } },
    sections: { tube: { shape: { tube: [D, 0.008] } } },
    supports: [{ nodes: "start", fix: "fixed" }],
    loads: [{ elements: 0, qy: -w }],
});
check(-r.nodes.uy[1], (w * 12 ** 4) / (8 * 210e9 * ((Math.PI / 64) * (D ** 4 - (D - 0.016) ** 4))), 1e-3);
```

## Models of sopy_fem

`fem.Solve` takes them as they are, and `fem.FromSopy` converts them, to change them.

```js
const { fem } = Go().All();

const model = fem.FromSopy({
    ProblemType: "Structural_Mechanics",
    AnalysisType: "StaticAnalysis",
    Mesh: {
        ElemType: "TRUSS02",
        Nodes: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 0 }],
        Elements: [{ Connectivities: [1, 2], MaterialId: 1 }, { Connectivities: [2, 3], MaterialId: 1 }],
    },
    Materials: [{ Young: 20000, Density: 7800, Area: 0.01 }],
    Constraints: [{ Node: 1, Activation: [1, 1], Values: [0, 0] }, { Node: 3, Activation: [1, 1], Values: [0, 0] }],
    Loads: { Point_Loads: [{ Node: 2, Values: [10, 0] }] },
});
check(fem.Solve(model).elements.N[0][0], 10 * Math.SQRT2);
```

## Agents

An `AiAgent` node that chooses the server **Finite element solver** (`fem_solver`) and the skill `fem-modelling` in its **Tools** tab can be asked, in words, for things such as "how much does a 4 m IPE 200 cantilever deflect with 1 kN at its tip?" or "draw its second mode". It writes the model, solves it with `fem_solver__solve` and draws charts with `fem_solver__chart`. Nodes that do not choose it do not have the tools: they take up about 600 tokens in every request.
