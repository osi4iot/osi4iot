/*---
title: Snap-through of a shallow truss
category: Stability and large displacements
shows: "geometry nonlinear trusses (total Lagrangian), arc length past a limit point, the path"
benchmark: "limit load 2·EA·h³/(3√3·L³) (von Mises truss)"
live: {P: all}
simulator:
  h: {label: Rise h, units: m, min: 0.05, max: 0.6, default: 0.25, step: 0.05}
  b: {label: Half span b, units: m, min: 1, max: 4, default: 2, step: 0.25}
  EA: {label: Axial stiffness EA, units: MN, min: 10, max: 500, default: 100, step: 10}
  P: {label: Load at the end P/Plim, units: "-", min: 0.2, max: 2, default: 1.5, step: 0.05}
charts:
  - title: Load against the drop of the apex
    x: w
    xLabel: drop w (m)
    yLabel: P (kN)
    series:
      - {y: P, name: go.fem, style: scatter}
      - {x: we, y: Pe, name: exact}
about: |
  Two bars meeting at a shallow apex, pushed down. As the apex drops the bars shorten and push back, until they are
  horizontal and push nothing: past a **limit load** the truss snaps through to the other side. Load control cannot
  pass the peak; `control: "arcLength"` follows the path over it, down and up again. `critical` gives the limit
  points.

  **Benchmark.** The bars are total Lagrangian: Green's strain and EA·ε the force. The apex at z = h − w carries
  P = EA·z·(h² − z²)/L³, with a peak at z = h/√3: P = 2·EA·h³/(3√3·L³). The apex is held sideways (symmetry).

  **Load and animation.** The simulator sets the load at the end of the path, P/Plim. Below 1 the truss only sags;
  above 1 it snaps through. The bar over the 3D model plays the path step by step (`"animation": true` in the
  options of the 3D view): its load factor times P climbs to the limit, falls while the apex snaps through, and
  climbs again.
---*/
function example(p, fem) {
    const h = p.h, b = p.b, EA = p.EA * 1e6, L = Math.hypot(b, h);
    const Plim = (2 * EA * h ** 3) / (3 * Math.sqrt(3) * L ** 3), P = p.P * Plim;
    const model = {
        problem: "structural", elemType: "TRUSS2D",
        nodes: [[-b, 0], [b, 0], [0, h]], elements: [[0, 2], [1, 2]],
        materials: { m: { E: EA } }, sections: { s: { A: 1 } },
        supports: [{ nodes: [0, 1], fix: "pinned" }, { nodes: 2, fix: ["ux"] }],
        loads: [{ nodes: 2, fy: -P }],
        analysis: { type: "static", geometry: "nonlinear", control: "arcLength", monitor: { node: 2, dof: "uy" }, increments: 20, maxSteps: 300 },
    };
    const we = [], Pe = [];
    for (let i = 0; i <= 80; i++) { const w = (2.3 * h * i) / 80, z = h - w; we.push(w); Pe.push((EA * z * (h * h - z * z)) / L ** 3 / 1000); }
    return {
        model: model,
        view: { animation: true },
        report: (r) => {
            const lim = (r.critical || []).find((c) => c.kind === "limit");
            return {
                rows: [
                    lim ? { q: "Limit load", v: (lim.load * P) / 1000, unit: "kN", target: Plim / 1000, ref: "2EAh³/(3√3·L³)", tol: 0.002 }
                        : { q: "Limit load (not reached: P < Plim)", v: Plim / 1000, unit: "kN", ref: "2EAh³/(3√3·L³)" },
                    lim ? { q: "Drop at the limit", v: -lim.value, unit: "m", target: h - h / Math.sqrt(3), ref: "h(1 − 1/√3)", tol: 0.01 }
                        : { q: "Drop at P", v: -r.nodes.uy[2], unit: "m" },
                    { q: "Steps of the path", v: r.path.length },
                ],
                data: { w: r.path.map((s) => -s.value), P: r.path.map((s) => (s.load * P) / 1000), we: we, Pe: Pe },
            };
        },
    };
}
