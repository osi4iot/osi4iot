/*---
title: Lateral–torsional buckling
category: Stability and large displacements
shows: "FRAME3D buckling with bending and torsion coupled (Yang–McGuire), fork supports"
benchmark: "Mcr = (π/L)·√(E·Iy·G·J) under a uniform moment"
simulator:
  L: {label: Span L, units: m, min: 1, max: 10, default: 4, step: 0.25}
  h: {label: Depth h, units: mm, min: 100, max: 500, default: 200, step: 10}
  b: {label: Width b, units: mm, min: 10, max: 60, default: 20, step: 1}
  mode: {label: Buckling mode shown, options: ["1", "2"]}
about: |
  A deep, narrow beam bent about its strong axis by equal moments at its ends. Past a moment it buckles sideways and
  twists. The ends are **fork supports**: held down, sideways and in twist, and free to turn in bending. The geometric
  stiffness of `FRAME3D` has the terms that couple the bending moments with the twist, which give this mode.

  **Benchmark** (Timoshenko & Gere, *Theory of Elastic Stability*, §6.2): Mcr = (π/L)·√(E·Iy·G·J). For a narrow
  rectangle, J = h·b³/3·(1 − 0.63·b/h). The moment given is 1 kN·m, so the factor is Mcr in kN·m.

  **Try:** a wider section raises Mcr as b², and a shorter span as 1/L.

  **Animation:** the bar over the 3D model plays the buckling shape of the mode chosen in the simulator
  (`"animation": {"mode": n}` in the options of the 3D view), with its critical factor.
---*/
function example(p, fem) {
    const L = p.L, h = p.h / 1000, b = p.b / 1000, E = 210e9, nu = 0.3, G = E / (2 * (1 + nu));
    const Iz = (b * h ** 3) / 12, Iy = (h * b ** 3) / 12, J = ((h * b ** 3) / 3) * (1 - (0.63 * b) / h);
    const model = {
        ...fem.Beam({ L: L, n: 2, elemType: "FRAME3D", direction: [1, 0, 0] }),
        problem: "structural",
        materials: { steel: { E: E, nu: nu } },
        sections: { s: { A: b * h, Iz: Iz, Iy: Iy, J: J } },
        supports: [{ nodes: "start", fix: ["ux", "uy", "uz", "rx"] }, { nodes: "end", fix: ["uy", "uz", "rx"] }],
        loads: [{ nodes: "start", my: 1000 }, { nodes: "end", my: -1000 }],
        analysis: { type: "buckling", modes: 2, frameDivisions: 12 },
    };
    return {
        model: model,
        view: { animation: { mode: Number(p.mode) || 1 } },
        report: (r) => ({
            rows: [
                { q: "Critical moment", v: r.summary.criticalFactor, unit: "kN·m", target: ((Math.PI / L) * Math.sqrt(E * Iy * G * J)) / 1000, ref: "(π/L)·√(E·Iy·G·J)", tol: 0.01 },
                { q: "Moment that yields it (fy 275 MPa)", v: (275e6 * Iz) / (h / 2) / 1000, unit: "kN·m" },
            ],
        }),
    };
}
