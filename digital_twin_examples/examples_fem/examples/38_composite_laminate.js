/*---
title: Composite laminate (CFRP)
category: Shells and plates
shows: "orthotropic materials, layered sections (layers with angle), ply stresses and the Tsai–Wu index"
benchmark: "classical lamination theory: ply stresses and Tsai–Wu index computed by hand"
live: {Nx: all}
liveFirst: shells.plies # of this list the report only reads the first one (the element 0)
simulator:
  layup: {label: Layup, options: ["[0/90]s", "[±45]s", "[0/±45/90]s", "[0]4"]}
  Nx: {label: Load Nx, units: kN/m, min: 10, max: 1000, default: 100, step: 10}
about: |
  A strip of carbon fibre reinforced plastic pulled along x. The material is orthotropic (`E2`: E1 along the fibres,
  E2 across them, ν12, G12) with its five strengths (Xt, Xc, Yt, Yc, S12). The section is a list of `layers`, each
  with its thickness and the `angle` of its fibres from the local x. `shells.plies` gives the stresses of each ply
  in its own axes and its Tsai–Wu index (1 is failure).

  **Benchmark** (classical lamination theory): A = Σ Q̄·t, the strains A⁻¹·N, each ply's stresses Q·ε in its
  axes, and Tsai–Wu with F12 = −½·√(F11·F22). The table computes them by hand for the most loaded ply.
---*/
function example(p, fem) {
    const m = { E: 140e9, E2: 10e9, nu: 0.3, G: 5e9, rho: 1600, Xt: 1500e6, Xc: 1200e6, Yt: 50e6, Yc: 200e6, S12: 70e6 };
    const angles = { "[0/90]s": [0, 90, 90, 0], "[±45]s": [45, -45, -45, 45], "[0/±45/90]s": [0, 45, -45, 90, 90, -45, 45, 0], "[0]4": [0, 0, 0, 0] }[p.layup];
    const tp = 0.25e-3, N = p.Nx * 1e3;
    const model = {
        problem: "structural", mesh: { rect: { lx: 4, ly: 1, nx: 8, ny: 2, elemType: "SHELL3D" } },
        materials: { cfrp: m },
        sections: { lam: { layers: angles.map((a) => ({ material: "cfrp", t: tp, angle: a })) } },
        supports: [{ nodes: "all", fix: ["uz", "rx", "ry", "rz"] }, { nodes: { x: 0, y: 0 }, fix: ["ux", "uy"] }, { nodes: { x: 0 }, fix: ["ux"] }],
        loads: [{ boundary: { x: 4 }, qx: N }],
    };
    // classical lamination theory
    const n21 = (m.nu * m.E2) / m.E, d = 1 - m.nu * n21;
    const Q11 = m.E / d, Q22 = m.E2 / d, Q12 = (m.nu * m.E2) / d, Q66 = m.G;
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const ang of angles) {
        const c = Math.cos((ang * Math.PI) / 180), s = Math.sin((ang * Math.PI) / 180), c2 = c * c, s2 = s * s;
        const q = [
            [Q11 * c2 * c2 + 2 * (Q12 + 2 * Q66) * s2 * c2 + Q22 * s2 * s2, (Q11 + Q22 - 4 * Q66) * s2 * c2 + Q12 * (s2 * s2 + c2 * c2), (Q11 - Q12 - 2 * Q66) * s * c2 * c + (Q12 - Q22 + 2 * Q66) * s2 * s * c],
            [0, Q11 * s2 * s2 + 2 * (Q12 + 2 * Q66) * s2 * c2 + Q22 * c2 * c2, (Q11 - Q12 - 2 * Q66) * s2 * s * c + (Q12 - Q22 + 2 * Q66) * s * c2 * c],
            [0, 0, (Q11 + Q22 - 2 * Q12 - 2 * Q66) * s2 * c2 + Q66 * (s2 * s2 + c2 * c2)],
        ];
        q[1][0] = q[0][1]; q[2][0] = q[0][2]; q[2][1] = q[1][2];
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) A[i][j] += q[i][j] * tp;
    }
    const det3 = (M) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
    const rhs = [N, 0, 0], D3 = det3(A);
    const eps = [0, 1, 2].map((k) => det3(A.map((row, i) => row.map((v, j) => (j === k ? rhs[i] : v)))) / D3);
    const F1 = 1 / m.Xt - 1 / m.Xc, F2 = 1 / m.Yt - 1 / m.Yc, F11 = 1 / (m.Xt * m.Xc), F22 = 1 / (m.Yt * m.Yc), F66 = 1 / (m.S12 * m.S12), F12 = -0.5 * Math.sqrt(F11 * F22);
    const plies = angles.map((ang) => {
        const c = Math.cos((ang * Math.PI) / 180), s = Math.sin((ang * Math.PI) / 180);
        const e1 = c * c * eps[0] + s * s * eps[1] + s * c * eps[2], e2 = s * s * eps[0] + c * c * eps[1] - s * c * eps[2];
        const g12 = -2 * s * c * eps[0] + 2 * s * c * eps[1] + (c * c - s * s) * eps[2];
        const s1 = Q11 * e1 + Q12 * e2, s2 = Q12 * e1 + Q22 * e2, t12 = Q66 * g12;
        return { s1: s1, s2: s2, t12: t12, tw: F1 * s1 + F2 * s2 + F11 * s1 * s1 + F22 * s2 * s2 + F66 * t12 * t12 + 2 * F12 * s1 * s2 };
    });
    let worst = 0;
    plies.forEach((pl, i) => { if (pl.tw > plies[worst].tw) worst = i; });
    return {
        model: model,
        view: {},
        report: (r) => {
            const ply = r.shells.plies[0][worst];
            return {
                rows: [
                    { q: "Ply " + (worst + 1) + " (" + angles[worst] + "°): σ1", v: ply.bottom[0] / 1e6, unit: "MPa", target: plies[worst].s1 / 1e6, ref: "CLT", tol: 1e-4, abs: Math.abs(plies[worst].s1) < 1 },
                    { q: "… σ2", v: ply.bottom[1] / 1e6, unit: "MPa", target: plies[worst].s2 / 1e6, ref: "CLT", tol: 1e-4, abs: Math.abs(plies[worst].s2) < 1e3 },
                    { q: "… τ12", v: Math.abs(ply.bottom[2]) / 1e6, unit: "MPa", target: Math.abs(plies[worst].t12) / 1e6, ref: "CLT", tol: 1e-4, abs: Math.abs(plies[worst].t12) < 1e3 },
                    { q: "… Tsai–Wu index", v: ply.tsaiWu, target: plies[worst].tw, ref: "Tsai & Wu (1971)", tol: 1e-4 },
                    { q: "Strain εx", v: eps[0] * 1e6, unit: "µε" },
                ],
            };
        },
    };
}
