/*---
title: Columns past buckling (elastica)
category: Stability and large displacements
shows: "geometry nonlinear with arc length, the secondary branch at a bifurcation, imperfections from the buckling shapes, critical points"
benchmark: "elastica: P/Pc = (2K(p)/π)², δ/L = p/K(p); imperfect: δ = a·(P/Pe)/(1 − P/Pe)"
live: {ratio: all}
simulator:
  ratio: {label: P/Pe, units: "-", min: 0.2, max: 2.5, default: 1.5, step: 0.05}
  how: {label: How it leaves the straight shape, options: [secondary branch, "imperfection L/500"]}
charts:
  - title: Path
    x: d
    xLabel: δ/L
    yLabel: P/Pe
    series:
      - {y: P, name: go.fem, style: scatter}
      - {x: de, y: Pe, name: exact}
about: |
  A pinned column under P. A perfect column stays straight past Euler's load Pe, unstable: the static analysis with
  `geometry: "nonlinear"` tells it, and gives the bifurcation in `critical`. Two ways to go on:

  - `branch: "secondary"` (with `control: "arcLength"`): at the bifurcation the path leaves along the buckled shape
    and follows the elastica.
  - `imperfection: {mode: 1, amplitude: L/500}`: the column is bowed in its first buckling shape and bends from the
    first load.

  Near Pe the deflection grows as √(P/Pc − 1), so it is compared with the elastica at P/Pc, Pc the bifurcation of the
  discrete column (24 divisions: within 0.1 % of Pe). Past 2.18·Pe the ends of the elastica have crossed: go.fem reports
  another bifurcation there, which it does not follow.

  **Animation:** the bar over the 3D model plays the path from no load to P, step by step, with its load factor
  (`"animation": true` in the options of the 3D view): straight up to the bifurcation, then bending. The axial force
  and the shear of a bar in large rotations are constant in each of its pieces (24 of them in each half), so their
  diagrams go in small steps along the column: N = −P·cos θ is a compression in the middle and turns to tension near
  the ends once they have turned more than 90°.

  **Benchmark.** The elastica (Timoshenko & Gere, §2.7): P/Pe = (2K(p)/π)² and the deflection δ/L = p/K(p), with K
  the complete elliptic integral and p = sin(α/2). The imperfect column below Pe: δ = a·(P/Pe)/(1 − P/Pe).
---*/
function K(m) { // the complete elliptic integral of the first kind, K(p) with p² = m, by the arithmetic–geometric mean
    let a = 1, b = Math.sqrt(1 - m);
    for (let i = 0; i < 30; i++) { const c = (a + b) / 2; b = Math.sqrt(a * b); a = c; }
    return Math.PI / (2 * a);
}
function example(p, fem) {
    const L = 3, b = 0.05, E = 210e9, I = b ** 4 / 12, Pe = (Math.PI ** 2 * E * I) / (L * L), P = p.ratio * Pe;
    const secondary = p.how === "secondary branch";
    const analysis = loose({ type: "static", geometry: "nonlinear", frameDivisions: 24, control: "arcLength", increments: 10, monitor: { node: 1, dof: "ux" } });
    if (secondary) analysis.branch = "secondary";
    else { analysis.imperfection = { mode: 1, amplitude: L / 500 }; }
    const model = {
        ...fem.Beam({ L: L, n: 2, direction: [0, 1] }),
        problem: "structural",
        materials: { steel: { E: E } },
        sections: { s: { shape: { rect: [b, b] } } },
        supports: [{ nodes: "start", fix: "pinned" }, { nodes: "end", fix: ["ux"] }],
        loads: [{ nodes: "end", fy: -P }],
        analysis: analysis,
    };
    // the elastica: P/Pe for each p, and δ/L
    const de = [0], Pex = [1];
    for (let i = 1; i <= 60; i++) { const s = (0.95 * i) / 60; Pex.push((2 * K(s * s) / Math.PI) ** 2); de.push(s / K(s * s)); }
    const elastica = (ratio) => { // δ/L of the elastica at P/Pc = ratio: p by bisection
        let lo = 0, hi = 0.9999;
        for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if ((2 * K(mid * mid) / Math.PI) ** 2 < ratio) lo = mid; else hi = mid; }
        return lo / K(lo * lo);
    };
    let target;
    if (!secondary && p.ratio < 0.95) target = (1 / 500) * p.ratio / (1 - p.ratio);
    return {
        model: model,
        view: { animation: true, diagrams: ["N"] },
        report: (r) => {
            const d = r.path.map((s) => Math.abs(s.value) / L), Pp = r.path.map((s) => s.load * p.ratio);
            const c = r.critical && r.critical[0];
            if (secondary && c && 1 / c.load > 1) target = elastica(1 / c.load); // P/Pc
            const rows = loose([{ q: "Midspan deflection δ/L", v: Math.abs(r.nodes.ux[1]) / L, target: target, ref: target === undefined ? "" : secondary ? "elastica at P/Pc" : "a·(P/Pe)/(1 − P/Pe)", tol: secondary ? 0.01 : 0.05 }]);
            if (c) rows.push({ q: "First critical point (" + c.kind + ")", v: c.load * p.ratio, unit: "× Pe", target: secondary ? 1 : undefined, ref: secondary ? "Euler" : "", tol: 0.01 });
            return { rows: rows, data: { d: d, P: Pp, de: de, Pe: Pex } };
        },
    };
}
