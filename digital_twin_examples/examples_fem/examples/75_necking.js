/*---
title: "Necking of a round bar (large plastic strains)"
category: Plasticity
shows: "bodies of revolution (planeType axisymmetric), plasticity with large strains, the fall of the load past its maximum (pushover), the body drawn turned around its axis"
benchmark: "Considère, for the straight bar: the load is largest where σ = H, Pmax = A0·H·e^(−(1 − fy/H))"
simulator:
  waist: {label: Waist (radius missing at the middle), units: "%", min: 5, max: 30, default: 15, step: 1}
  elong: {label: Elongation ΔL/L, units: "%", min: 4, max: 15, default: 10, step: 1}
  fy: {label: Yield strength fy, units: MPa, min: 200, max: 500, default: 300, step: 10}
  ratio: {label: Hardening H / fy, units: "-", min: 1.05, max: 1.5, default: 1.1, step: 0.05}
  draw: {label: Draw the bar, options: [Whole, Cut in half]}
charts:
  - title: Tensile test
    x: e
    xLabel: Elongation (%)
    yLabel: P/A0 (MPa)
    series:
      - {y: s, name: With the waist}
      - {x: eS, y: sS, name: Straight bar}
about: |
  The tensile test of a round bar, 12 mm across and 50 mm long, with a smooth **waist** at its middle: the section is
  smaller there, so it yields first and takes nearly all the stretching, while the rest of the bar stays almost as it
  was. The plastic strain gathers in the waist, which thins into a neck.

  Only half of its section is meshed: `"planeType": "axisymmetric"` turns it around the axis y, and the 3D model
  draws the whole bar; **Draw the bar: Cut in half** shows its inside. With `"geometry": "nonlinear"` the plastic strains may be of any size. The path is
  followed past the maximum load by `"pushover": {node, dof, target}`.

  The elements are `QU08`. Plastic strains keep the volume, and the `QU04` can hardly do that when they are large: they
  **lock**, too stiff, and the neck does not form.

  **Benchmark** (Considère), on a straight bar solved beside it. The steel hardens with its **true** strain,
  σ = fy + H·εp. While the bar stretches evenly its section thins as e^(−ε), and the load is largest where the hardening
  no longer makes up for it: dσ/dε = σ, that is H = fy + H·ε. With the waist the load is smaller, but not as much as the
  section: the thicker parts beside it hold it from thinning, which makes it stronger for its area (the notch effect).

  **Try:** play the path with the bar over the 3D model, with `Plastic_Strain` and **Deformation** on (log scale 0).
---*/
// the bar from its middle, y = 0, to an end; whole, also to the other
function barModel(p, fem, waist, whole) {
    const E = 2e11, fy = p.fy * 1e6, H = p.ratio * fy, R = 0.006, half = 0.025, Lw = 2 * R, low = whole ? -half : 0;
    const mesh = fem.Rect({ lx: R, ly: half - low, nx: 3, ny: whole ? 20 : 10, origin: [0, low], elemType: "QU08" });
    // finer towards the middle, and the waist there, as a wave from −Lw to Lw
    const nodes = mesh.nodes.map(([x, y]) => {
        const s = Math.abs(y) / half, Y = half * (0.4 * s + 0.6 * s * s);
        return [x * (1 - (waist / 100) * (Y < Lw ? (1 + Math.cos((Math.PI * Y) / Lw)) / 2 : 0)), y < 0 ? -Y : Y];
    });
    const top = nodes.findIndex((n) => Math.abs(n[0]) < 1e-12 && Math.abs(n[1] - half) < 1e-9);
    return {
        problem: "structural", planeType: "axisymmetric", elemType: "QU08",
        nodes: nodes, elements: mesh.elements,
        materials: { steel: { E: E, nu: 0.3, fy: fy } },
        properties: [{ elements: "all", material: "steel", plasticity: { hardening: H } }],
        supports: [{ nodes: { y: low }, fix: ["uy"] }],
        loads: [{ boundary: { y: half }, qy: H }],
        analysis: { type: "static", geometry: "nonlinear", increments: 10, maxSteps: 400, pushover: { node: top, dof: "uy", target: ((half - low) * p.elong) / 100 } },
    };
}

function example(p, fem) {
    const fy = p.fy * 1e6, H = p.ratio * fy, R = 0.006, half = 0.025, model = barModel(p, fem, p.waist, true), nodes = model.nodes;
    const curve = (r, L) => ({ e: [0, ...r.path.map((x) => (100 * x.value) / L)], s: [0, ...r.path.map((x) => (x.load * H) / 1e6)] });
    return {
        model: model,
        view: { animation: { frames: p.draw === "Cut in half" ? 12 : 8 }, revolve: p.draw === "Cut in half" ? 180 : 360, fields: ["Plastic_Strain", "Von_Mises"] },
        report: (r, fem) => {
            // half a percent less at its middle, so that the straight bar knows where to neck
            const a = curve(r, 2 * half), b = curve(fem.Solve(barModel(p, fem, 0.5, false)), half);
            const peak = Math.max(...a.s), part = (1 - p.waist / 100) ** 2, considere = (H * Math.exp(-(1 - fy / H))) / 1e6;
            const ux = r.nodes.ux, neck = Math.max(...nodes.map((n, i) => (Math.abs(n[1]) < 1e-12 ? n[0] + ux[i] : 0)));
            return {
                rows: [
                    { q: "Straight bar: largest load, P/A0", v: Math.max(...b.s), unit: "MPa", target: considere, ref: "H·e^(−(1 − fy/H)) (Considère)", tol: 0.02 },
                    { q: "With the waist: largest load, P/A0", v: peak, unit: "MPa" },
                    { q: "The same over the section of the waist", v: peak / part, unit: "MPa", ref: "notch effect: × " + (peak / part / considere).toFixed(2) },
                    { q: "Load at the end, P/A0", v: a.s[a.s.length - 1], unit: "MPa" },
                    { q: "Reduction of area at the neck", v: 100 * (1 - (neck / R) ** 2 / part), unit: "%", ref: "of the waist as it was" },
                    { q: "Largest plastic strain", v: 100 * r.plastic.maxPlasticStrain, unit: "%" },
                ],
                data: { e: a.e, s: a.s, eS: b.e, sS: b.s },
            };
        },
    };
}
