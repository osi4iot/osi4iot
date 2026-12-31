/*---
title: "A pressure vessel (solid of revolution)"
category: 2D continuum
shows: "planeType axisymmetric: a whole vessel from its section, pressure on a curved wall, principal stresses, the solid drawn whole or cut (revolve)"
benchmark: "Lamé: thick cylinder, σθ(a) = p·(a² + b²)/(b² − a²); thick sphere, σ(a) = p·(b³ + 2a³)/(2(b³ − a³))"
live: {p: load}
simulator:
  p: {label: Pressure, units: MPa, min: 1, max: 40, default: 15, step: 1}
  t: {label: Wall thickness, units: mm, min: 20, max: 100, default: 50, step: 5}
  depth: {label: Depth of the heads / radius, units: "-", min: 0.3, max: 1, default: 1, step: 0.05}
  turn: {label: Draw it turned, options: ["270°", "360°", "180°"]}
charts:
  - title: Stresses inside, from the middle to the top
    x: s
    xLabel: Length along the wall (m)
    yLabel: MPa
    series:
      - {y: hoop, name: Around (hoop)}
      - {y: along, name: Along the wall}
about: |
  **What it does.** A steel vessel of 0.5 m of inner radius with a cylindrical wall of 2 m and a head at each end holds a
  gas under pressure. The example finds its stresses, and shows why the heads of these vessels are round.

  **The model.** A solid of revolution is the same all around its axis, and so is its load: it is enough to mesh the
  section on one side of the axis. `"planeType": "axisymmetric"` does it: x is the radius and y the axis. Some 400 nodes
  take the place of the tens of thousands of a solid mesh, and the results are those of the whole vessel. The pressure
  acts on the inner side, given by its nodes: `{"boundary": [nodes], "p": p}`.

  **The drawing.** `"revolve": 270` in the options of the view turns the section around the axis: the 3D model is the
  solid, with a quarter taken out to see inside. **Draw it turned** shows it whole, or cut in half.

  **Results to see** in the settings of the 3D model (**FEM**): `Stress_Sz` is the hoop stress, around the axis;
  `Stress_S1`, the largest principal stress; `Von_Mises`, what is compared with the yield strength.

  **Try:** lower the depth of the heads. At 1 they are half spheres, which carry the pressure with about half the stress
  of the cylinder. Flatter ones bend: the stress grows at their centre, and near the joint the hoop stress of the head
  becomes a compression, which can buckle it.

  **Benchmark** (Lamé, 1852). In the middle of the cylinder, far from the heads, the hoop and the axial stress are those
  of a thick tube with closed ends; at the top of a half sphere, those of a thick sphere.
---*/
function example(p, fem) {
    const a = 0.5, half = 1, t = p.t / 1000, q = p.p * 1e6, E = 2.1e11, nu = 0.3, deep = p.depth * a;
    const nt = 3, nc = 8, nh = 10; // elements through the wall, along half of the cylinder and along a head
    const mesh = fem.Rect({ lx: 1, ly: 2 * (nc + nh), nx: nt, ny: 2 * (nc + nh), origin: [0, -(nc + nh)], elemType: "QU08" });
    // x: through the wall, from inside; y: along it, from the bottom to the top
    const nodes = mesh.nodes.map(([u, v]) => {
        const w = Math.abs(v), side = v < 0 ? -1 : 1;
        if (w <= nc) return [a + u * t, (v / nc) * half];
        if (w > nc + nh - 1e-9) return [0, side * (half + deep + u * t)]; // on the axis
        const f = ((w - nc) / nh) * (Math.PI / 2), n = [Math.cos(f) / a, Math.sin(f) / deep], size = Math.hypot(n[0], n[1]);
        return [a * Math.cos(f) + (u * t * n[0]) / size, side * (half + deep * Math.sin(f) + (u * t * n[1]) / size)];
    });
    const at = (u, v) => mesh.nodes.findIndex((n) => Math.abs(n[0] - u) < 1e-9 && Math.abs(n[1] - v) < 1e-9);
    const inside = mesh.nodes.map((n, i) => (n[0] < 1e-9 ? i : -1)).filter((i) => i >= 0);
    const model = {
        problem: "structural", planeType: "axisymmetric", elemType: "QU08", nodes: nodes, elements: mesh.elements,
        materials: { steel: { E: E, nu: nu, rho: 7850 } },
        supports: [{ nodes: [at(1, 0)], fix: ["uy"] }],
        loads: [{ boundary: inside, p: q }],
    };
    return {
        model: model,
        view: { revolve: parseInt(p.turn, 10) },
        report: (r) => {
            const b = a + t, up = inside.filter((i) => mesh.nodes[i][1] >= 0).sort((i, j) => mesh.nodes[i][1] - mesh.nodes[j][1]);
            const N = r.nodes, mid = up[0], top = up[up.length - 1], s = [0];
            for (let k = 1; k < up.length; k++) s.push(s[k - 1] + Math.hypot(nodes[up[k]][0] - nodes[up[k - 1]][0], nodes[up[k]][1] - nodes[up[k - 1]][1]));
            // the stress along the wall: with the hoop one and −p across, they add up to sxx + syy + szz
            const along = up.map((i) => (N.sxx[i] + N.syy[i] + q) / 1e6), hoop = up.map((i) => N.szz[i] / 1e6);
            const c = (q * a * a) / (b * b - a * a), sphere = (q * (b ** 3 + 2 * a ** 3)) / (2 * (b ** 3 - a ** 3));
            const round = p.depth > 0.999;
            return {
                rows: [
                    { q: "Cylinder: hoop stress inside", v: hoop[0], unit: "MPa", target: (c * (1 + (b * b) / (a * a))) / 1e6, ref: "Lamé, tube", tol: 0.02 },
                    { q: "Cylinder: axial stress", v: N.syy[mid] / 1e6, unit: "MPa", target: c / 1e6, ref: "p·a²/(b² − a²)", tol: 0.02 },
                    round ? { q: "Top of the head: stress inside", v: hoop[hoop.length - 1], unit: "MPa", target: sphere / 1e6, ref: "Lamé, sphere", tol: 0.02 }
                        : { q: "Top of the head: stress inside", v: hoop[hoop.length - 1], unit: "MPa", ref: "a half sphere: " + (sphere / 1e6).toFixed(1) + " MPa" },
                    { q: "Smallest hoop stress inside", v: Math.min(...hoop), unit: "MPa", ref: "negative: compression" },
                    { q: "Largest von Mises", v: r.summary.max.vonMises.value / 1e6, unit: "MPa" },
                    { q: "The cylinder widens (radius)", v: N.ux[mid] * 1000, unit: "mm" },
                ],
                data: { s: s, hoop: hoop, along: along },
            };
        },
    };
}
