/*---
title: Simply supported beam
category: Beams and frames
shows: "a material by its name (S275), point loads inside a bar (atDistance), trapezoidal loads on a part of the span (span), elements.extremes"
benchmark: midspan deflection by the influence line, reactions by statics
live: {q: load, P: load, w: load}
simulator:
  L: {label: Span L, units: m, min: 2, max: 12, default: 6, step: 0.5}
  q: {label: Uniform load q, units: kN/m, min: 0, max: 30, default: 10, step: 1}
  P: {label: Point load P, units: kN, min: 0, max: 100, default: 40, step: 5}
  a: {label: Position of P (a/L), units: "-", min: 0.05, max: 0.95, default: 0.3, step: 0.05}
  w: {label: Triangular load on the right half (peak), units: kN/m, min: 0, max: 40, default: 15, step: 1}
charts:
  - title: Bending moment and shear
    x: x
    xLabel: x (m)
    yLabel: kN·m · kN
    series:
      - {y: M, name: Mz (kN·m), style: area}
      - {y: V, name: Vy (kN)}
about: |
  An IPE 300 of steel S275 (`"materials": {"steel": "S275"}`: E, ν and ρ from the table of materials) on a pin and a
  roller. The bar is **one element**: the point load goes inside it with `atDistance`, and the triangular load covers
  only its right half with `span: [0.5, 1]` and `qy: [0, −w]`. In a static analysis the forces and the deflection
  along a frame are exact with any number of elements.

  **Benchmark.** The midspan deflection of any load q(x) is ∫ q(x)·G(x) dx, with the influence line
  G(x) = x·(3L² − 4x²)/(48EI) for x ≤ L/2, symmetric about the middle. The table integrates it numerically. The left
  reaction comes from the equilibrium of moments. `elements.extremes` gives the largest moment and where it is.
---*/
function example(p, fem) {
    const L = p.L, q = p.q * 1e3, P = p.P * 1e3, a = p.a * L, w = p.w * 1e3, E = 210e9, I = 8356e-8;
    const model = {
        ...fem.Beam({ L: L, n: 1 }),
        problem: "structural",
        materials: { steel: "S275" },
        sections: { IPE300: { A: 53.8e-4, Iz: I } },
        supports: [{ nodes: "start", fix: "pinned" }, { nodes: "end", fix: "rollerX" }],
        loads: [
            { elements: 0, qy: -q },
            { elements: 0, atDistance: a, fy: -P },
            { elements: 0, qy: [0, -w], span: [0.5, 1] },
        ],
    };
    // the load per length at x, and the influence line of the midspan deflection
    const load = (x) => q + (x >= L / 2 ? (w * (x - L / 2)) / (L / 2) : 0);
    const G = (x) => { const s = x <= L / 2 ? x : L - x; return (s * (3 * L * L - 4 * s * s)) / (48 * E * I); };
    let delta = P * G(a);
    const n = 2000, h = L / n;
    for (let i = 0; i <= n; i++) delta += ((i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * h / 3) * load(i * h) * G(i * h);
    const W = (w * L) / 4, RA = (q * L) / 2 + P * (1 - a / L) + W * (1 - 5 / 6);
    return {
        model: model,
        view: { diagrams: ["Mz", "Vy"] },
        report: (r) => {
            const mid = r.elements.x[0].findIndex((x) => Math.abs(x - L / 2) < 1e-9);
            const ex = r.elements.extremes[0].Mz;
            return {
                rows: [
                    { q: "Midspan deflection", v: -r.elements.uy[0][mid] * 1000, unit: "mm", target: delta * 1000, ref: "∫q·G dx (influence line)", tol: 1e-4 },
                    { q: "Left reaction", v: r.reactions.fy["0"] / 1000, unit: "kN", target: RA / 1000, ref: "ΣM = 0", tol: 1e-6 },
                    { q: "Largest moment", v: ex.max / 1000, unit: "kN·m", ref: "elements.extremes" },
                    { q: "… at x", v: ex.xMax, unit: "m", ref: "where V = 0" },
                ],
                data: { x: r.elements.x[0], M: r.elements.Mz[0].map((m) => m / 1000), V: r.elements.Vy[0].map((v) => v / 1000) },
            };
        },
    };
}
