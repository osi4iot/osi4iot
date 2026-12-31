/*---
title: Large deflection of a cantilever
category: Stability and large displacements
shows: "geometry nonlinear frames, dead and follower loads (follower: true)"
benchmark: "Bisshopp & Drucker / Mattiasson: the elastica of a cantilever under a tip load"
live: {k: all}
simulator:
  k: {label: Load P·L²/EI, units: "-", min: 0.5, max: 10, default: 2, step: 0.5}
  load: {label: Load, options: [dead (vertical), follower]}
about: |
  A cantilever with a load at its tip, large enough to bend it far. A **dead** load keeps its direction; a
  **follower** load (`"follower": true`) turns with the tip and stays perpendicular to it, as a thrust would. The
  model is the same, and only that key changes.

  **Benchmark** for the dead load: the elastica of Bisshopp & Drucker (Q. Appl. Math. 3, 1945), tabulated by
  Mattiasson (IJNME 17, 1981): the tip deflection v/L and the shortening u/L for P·L²/EI = 1, 2, 3, 4, 5 and 10.

  **Animation:** the bar over the 3D model plays the load steps from no load to P (`"animation": {"frames": 16}` in
  the options of the 3D view): the dead load bends the cantilever down until it hangs, the follower one curls it up.
---*/
function example(p, fem) {
    const table = { 1: [0.30172, 0.05643], 2: [0.49346, 0.16064], 3: [0.60325, 0.25442], 4: [0.66996, 0.32894], 5: [0.71379, 0.38763], 10: [0.81061, 0.55500] };
    const k = Number(p.k), L = 3, E = 210e9, b = 0.05, I = b ** 4 / 12, EI = E * I, P = (k * EI) / (L * L);
    const follower = p.load === "follower";
    const load = loose({ nodes: "end", fy: -P });
    if (follower) load.follower = true;
    const model = {
        ...fem.Beam({ L: L, n: 10 }),
        problem: "structural",
        materials: { steel: { E: E } },
        sections: { s: { shape: { rect: [b, b] } } },
        supports: [{ nodes: "start", fix: "fixed" }],
        loads: [load],
        analysis: { type: "static", geometry: "nonlinear", increments: 20 },
    };
    return {
        model: model,
        view: { animation: { frames: 16 } },
        report: (r) => {
            const t = follower ? undefined : table[k]; // the values tabulated
            return {
                rows: [
                    { q: "Tip deflection v/L", v: -r.nodes.uy[10] / L, target: t && t[0], ref: t ? "Mattiasson (1981)" : "", tol: 0.003 },
                    { q: "Tip shortening u/L", v: -r.nodes.ux[10] / L, target: t && t[1], ref: t ? "Mattiasson (1981)" : "", tol: 0.005 },
                    { q: "Tip rotation", v: (-r.nodes.rz[10] * 180) / Math.PI, unit: "°" },
                ],
            };
        },
    };
}
