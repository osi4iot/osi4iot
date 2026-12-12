/*---
title: A pendulum (large rotations in time)
category: Dynamics
shows: "transient geometry nonlinear (energy-conserving scheme), gravity, the energy balance, animation of a transient"
benchmark: "period 4·√(L/g)·K(sin²(θ0/2)), longer than 2π·√(L/g) at large amplitudes"
simulator:
  theta: {label: Initial angle θ0, units: deg, min: 5, max: 170, default: 90, step: 5}
  L: {label: Length L, units: m, min: 0.5, max: 5, default: 2, step: 0.1}
charts:
  - title: Position of the mass
    x: t
    xLabel: t (s)
    yLabel: x (m)
    series:
      - {y: x, name: go.fem}
about: |
  A stiff bar pinned at its top, with a mass at its end, let go from rest at θ0. Linear dynamics cannot follow such
  rotations; `geometry: "nonlinear"` in the transient analysis integrates them by the energy-conserving scheme of
  Crisfield and Shi. Without damping kinetic + strain energy − work of the loads stays constant: `energy.balance`
  is that of Newton's tolerance. The 3D model plays the swing.

  **Benchmark.** The period of a pendulum of large amplitude is 4·√(L/g)·K(k), k = sin²(θ0/2) (K the complete
  elliptic integral): at 90° it is 18 % longer than 2π·√(L/g).
---*/
function K(m) { // the complete elliptic integral of the first kind, of the parameter m, by the arithmetic–geometric mean
    let a = 1, b = Math.sqrt(1 - m);
    for (let i = 0; i < 30; i++) { const c = (a + b) / 2; b = Math.sqrt(a * b); a = c; }
    return Math.PI / (2 * a);
}
function example(p, fem) {
    const L = p.L, th = (p.theta * Math.PI) / 180, g = 9.81;
    const T = 4 * Math.sqrt(L / g) * K(Math.sin(th / 2) ** 2), dt = T / 100;
    const x0 = L * Math.sin(th);
    const model = {
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], [x0, -L * Math.cos(th)]], elements: [[0, 1]],
        materials: { steel: { E: 2e11, rho: 1e-3 } },
        sections: { bar: { shape: { rect: [0.03, 0.03] } } },
        supports: [{ nodes: 0, fix: "pinned" }],
        masses: [{ nodes: 1, m: 10 }],
        loads: [{ gravity: [0, -g] }],
        analysis: { type: "transient", geometry: "nonlinear", dt: dt, steps: 220 },
        output: { history: [{ nodes: 1, fields: ["ux"] }] },
    };
    return {
        model: model,
        view: { animation: { frames: 40 } },
        report: (r) => {
            const x = r.history[0].values.map((v) => x0 + v[0]), t = r.time, cross = [];
            for (let i = 1; i < x.length; i++) if ((x[i - 1] > 0) !== (x[i] > 0)) cross.push(t[i - 1] + ((t[i] - t[i - 1]) * x[i - 1]) / (x[i - 1] - x[i]));
            return {
                rows: [
                    { q: "Period", v: cross.length >= 3 ? cross[2] - cross[0] : NaN, unit: "s", target: T, ref: "4·√(L/g)·K(sin²(θ0/2))", tol: 0.005 },
                    { q: "Small-amplitude period", v: 2 * Math.PI * Math.sqrt(L / g), unit: "s", ref: "2π·√(L/g)" },
                    { q: "Energy balance", v: r.energy.balance, ref: "≈ 10⁻⁸" },
                ],
                data: { t: t, x: x },
            };
        },
    };
}
