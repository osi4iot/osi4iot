/*---
title: A hanging cable (elastic catenary)
category: Membranes and cables
shows: "the membrane analysis with CABLE3D: tension only, large displacements, own weight, a point load"
benchmark: "Irvine's elastic catenary (solved exactly by bisection): sag and horizontal tension"
live: {P: all}
simulator:
  span: {label: Span, units: m, min: 20, max: 200, default: 100, step: 5}
  sag0: {label: Sag of the cut shape, units: "% of span", min: 2, max: 20, default: 8, step: 1}
  d: {label: Diameter of the cable, units: mm, min: 10, max: 60, default: 30, step: 1}
  P: {label: Load at mid-span, units: kN, min: 0, max: 50, default: 0, step: 1}
about: |
  A steel cable between two towers at the same height. Its nodes are given along the shape it was cut to (a
  parabola), which fixes its length at rest. `"type": "membrane"` hangs it under its weight (`gravity`, `rho`) and the
  load: CABLE3D carries tension only, with large displacements, and a cable shorter than its length at rest is slack.
  `elements.N` gives the tension of each segment.

  **Benchmark** (H. M. Irvine, *Cable Structures*, 1981, §2.2): the elastic catenary of a cable of length S0, weight
  w per length and axial stiffness EA: x(s) = H·s/EA + (H/w)·asinh(w·s/H), z(s) = w·s²/(2EA) + (H/w)·(√(1 + (w·s/H)²)
  − 1), from its lowest point. H is found so that x(S0/2) = span/2. With a load at mid-span the table gives only the
  results of go.fem. The cable is cut without tension, so it starts as a mechanism: the analysis hangs it under its
  weight first, which tensions it, and then applies the load, wherever it is.
---*/
function example(p, fem) {
    const L = p.span, f0 = (p.sag0 / 100) * L, n = 40, d = p.d / 1000, A = (Math.PI * d * d) / 4, E = 1.6e11, rho = 7850, g = 9.81;
    const nodes = [];
    for (let i = 0; i <= n; i++) { const x = (L * i) / n; nodes.push([x, 0, (-4 * f0 * x * (L - x)) / (L * L)]); }
    const elements = [];
    for (let i = 0; i < n; i++) elements.push([i, i + 1]);
    let S0 = 0;
    for (let i = 0; i < n; i++) S0 += Math.hypot(nodes[i + 1][0] - nodes[i][0], nodes[i + 1][2] - nodes[i][2]);
    const model = loose({
        problem: "structural", elemType: "CABLE3D",
        nodes: nodes, elements: elements,
        materials: { strand: { E: E, rho: rho } }, sections: { cable: { A: A } },
        supports: [{ nodes: [0, n], fix: ["ux", "uy", "uz"] }, { nodes: "all", fix: ["uy"] }],
        loads: [{ gravity: [0, 0, -g] }],
        analysis: { type: "membrane" },
    });
    if (p.P > 0) model.loads.push({ nodes: n / 2, fz: -p.P * 1e3 });
    const w = rho * A * g, EA = E * A, s = S0 / 2;
    const xh = (H) => (H * s) / EA + (H / w) * Math.asinh((w * s) / H);
    let lo = 1e-3, hi = 1e12;
    for (let i = 0; i < 200; i++) { const m = Math.sqrt(lo * hi); if (xh(m) > L / 2) hi = m; else lo = m; }
    const H = Math.sqrt(lo * hi), sag = (w * s * s) / (2 * EA) + (H / w) * (Math.sqrt(1 + ((w * s) / H) ** 2) - 1);
    const exact = p.P === 0;
    return {
        model: model,
        view: {},
        report: (r) => {
            const mid = n / 2, zmid = nodes[mid][2] + r.nodes.uz[mid];
            const Nmid = r.elements.N[mid][0], Nend = r.elements.N[0][0];
            return {
                rows: [
                    { q: "Sag at mid-span", v: -zmid, unit: "m", target: exact ? sag : undefined, ref: exact ? "Irvine, elastic catenary" : "", tol: 0.002 },
                    { q: "Tension at mid-span (≈ H)", v: Nmid / 1000, unit: "kN", target: exact ? H / 1000 : undefined, ref: exact ? "H, Irvine" : "", tol: 0.005 },
                    { q: "Tension at a support", v: Nend / 1000, unit: "kN", target: exact ? Math.hypot(H, w * s) / 1000 : undefined, ref: exact ? "√(H² + (w·S0/2)²)" : "", tol: 0.005 },
                    { q: "Length at rest S0", v: S0, unit: "m" },
                    { q: "Fraction of the loads reached", v: r.convergence.load, target: 1, ref: "equilibrium reached", tol: 1e-9 },
                ],
            };
        },
    };
}
