/*---
title: "Necking of a round bar (large plastic strains)"
category: Plasticity
shows: "bodies of revolution (planeType axisymmetric), plasticity with large strains, the fall of the load past its maximum (pushover), the body drawn turned around its axis"
benchmark: "Considère: the load is largest where σ = H, Pmax = A0·H·e^(−(1 − fy/H))"
simulator:
  fy: {label: Yield strength fy, units: MPa, min: 200, max: 500, default: 300, step: 10}
  ratio: {label: Hardening H / fy, units: "-", min: 1.05, max: 1.5, default: 1.1, step: 0.05}
  elong: {label: Elongation ΔL/L, units: "%", min: 20, max: 60, default: 45, step: 1}
  flaw: {label: Radius missing at the middle, units: "%", min: 0.2, max: 2, default: 1, step: 0.1}
charts:
  - title: Tensile test
    x: e
    xLabel: Elongation (%)
    yLabel: P/A0 (MPa)
    series:
      - {y: s, name: go.fem}
      - {x: eU, y: sU, name: A bar that does not neck}
about: |
  The tensile test of a round bar, 12 mm across and 50 mm long. Only a quarter of its section is meshed:
  `"planeType": "axisymmetric"` turns it around the axis y, and the plane y = 0 is the middle of the bar. The radius is
  slightly smaller there, so the neck knows where to begin.

  The steel hardens with its **true** strain: σ = fy + H·εp, with the logarithmic strain and the true stress. With
  `"geometry": "nonlinear"` the plastic strains may be of any size. The path is followed past the maximum load by
  `"pushover": {node, dof, target}`.

  **Benchmark** (Considère). While the bar stretches evenly its section thins as e^(−ε), and the load is largest where
  the hardening no longer makes up for it: dσ/dε = σ, that is H = fy + H·ε. From there on, one section takes all the
  stretching: the neck.

  **Try:** play the path with the bar over the 3D model, with `Plastic_Strain`. With more hardening the neck comes later.
---*/
function example(p, fem) {
    const E = 2e11, fy = p.fy * 1e6, H = p.ratio * fy, R = 0.006, half = 0.025, nx = 5, ny = 16;
    const mesh = fem.Rect({ lx: R, ly: half, nx: nx, ny: ny, elemType: "QU04" });
    // finer towards the middle (y = 0), and the radius a little smaller there
    const nodes = mesh.nodes.map(([x, y]) => {
        const s = y / half, Y = half * (0.45 * s + 0.55 * s * s);
        return [x * (1 - (p.flaw / 100) * Math.max(0, 1 - Y / R) ** 2), Y];
    });
    const top = nodes.findIndex((n) => Math.abs(n[0]) < 1e-12 && Math.abs(n[1] - half) < 1e-9);
    const model = {
        problem: "structural", planeType: "axisymmetric", elemType: "QU04",
        nodes: nodes, elements: mesh.elements,
        materials: { steel: { E: E, nu: 0.3, fy: fy } },
        properties: [{ elements: "all", material: "steel", plasticity: { hardening: H } }],
        supports: [{ nodes: { y: 0 }, fix: ["uy"] }],
        loads: [{ boundary: { y: half }, qy: H }],
        analysis: { type: "static", geometry: "nonlinear", increments: 10, maxSteps: 400, pushover: { node: top, dof: "uy", target: (half * p.elong) / 100 } },
    };
    const uniform = (e) => { const l = Math.log(1 + e), s = Math.min(E * l, (fy + H * l) / (1 + H / E)); return (s / (1 + e)) / 1e6; };
    return {
        model: model,
        view: { animation: { frames: 16 }, revolve: 180, fields: ["Plastic_Strain", "Von_Mises"] },
        report: (r) => {
            const e = [0, ...r.path.map((x) => (100 * x.value) / half)], s = [0, ...r.path.map((x) => (x.load * H) / 1e6)];
            const peak = Math.max(...s), at = e[s.indexOf(peak)];
            const ux = r.nodes.ux, low = nodes.map((n, i) => i).filter((i) => nodes[i][1] < 1e-12);
            const neck = Math.max(...low.map((i) => nodes[i][0] + ux[i]));
            const eU = [], sU = [];
            for (let i = 0; i <= 60; i++) { const x = (p.elong / 100) * (i / 60) ** 2; eU.push(100 * x); sU.push(uniform(x)); }
            return {
                rows: [
                    { q: "Largest load, P/A0", v: peak, unit: "MPa", target: (H * Math.exp(-(1 - fy / H))) / 1e6, ref: "H·e^(−(1 − fy/H)) (Considère)", tol: 0.02 },
                    { q: "Elongation at the largest load", v: at, unit: "%", ref: "even bar: e^(1 − fy/H) − 1 = " + (100 * (Math.exp(1 - fy / H) - 1)).toFixed(1) + " %" },
                    { q: "Load at the end, P/A0", v: s[s.length - 1], unit: "MPa" },
                    { q: "Reduction of area at the neck", v: 100 * (1 - (neck / R) ** 2), unit: "%" },
                    { q: "Largest plastic strain", v: 100 * r.plastic.maxPlasticStrain, unit: "%" },
                ],
                data: { e: e, s: s, eU: eU, sU: sU },
            };
        },
    };
}
