/*---
title: "A double pendulum (explicit method with hinges)"
category: Dynamics
shows: "the explicit method with released ends of frames: the hinge is tied exactly, without a penalty; energy; animation"
benchmark: "the equations of the double pendulum of two point masses, integrated by Runge–Kutta"
simulator:
  a1: {label: Angle of the first bar, units: deg, min: 10, max: 120, default: 90, step: 5}
  a2: {label: Angle of the second bar, units: deg, min: -120, max: 120, default: 45, step: 5}
  m2: {label: Second mass, units: kg, min: 1, max: 20, default: 10, step: 1}
  time: {label: Duration, units: s, min: 1, max: 5, default: 3, step: 0.5}
charts:
  - title: Path of the second mass
    x: x
    xLabel: x (m)
    yLabel: y (m)
    series:
      - {y: y, name: go.fem}
      - {x: xr, y: yr, name: Runge–Kutta, style: scatter}
about: |
  Two stiff bars of 1 m with a mass at the end of each, joined by a hinge, let go from rest. The hinge is the released end
  of the second bar, `"releases": {"start": ["rz"]}`.

  `"method": "explicit"` divides each step into thousands of small ones without solving any system (central differences).
  The hinge is a **tie**: at each of them the two sides are given the accelerations that keep them together, by equal and
  opposite impulses, which do no work. A penalty would make the steps shorter, and the hinge would give a little.

  **Benchmark.** The equations of the double pendulum, which have no solution in closed form, integrated here by
  Runge–Kutta. With large angles the motion is **chaotic**: a tiny difference grows with time, so in long runs the two
  curves part even though both are right.
---*/
function pendulum(a1, a2, m1, m2, time, n) { // [x, y] of the second mass at n + 1 instants, L = 1
    const g = 9.81, sub = 40, h = time / n / sub;
    const f = (y) => {
        const [p, q, u, v] = y;
        const d = p - q, D = 2 * m1 + m2 - m2 * Math.cos(2 * d);
        return [u, v,
            (-g * (2 * m1 + m2) * Math.sin(p) - m2 * g * Math.sin(p - 2 * q) - 2 * Math.sin(d) * m2 * (v * v + u * u * Math.cos(d))) / D,
            (2 * Math.sin(d) * (u * u * (m1 + m2) + g * (m1 + m2) * Math.cos(p) + v * v * m2 * Math.cos(d))) / D];
    };
    const plus = (y, k, s) => y.map((v, i) => v + s * k[i]);
    let y = [a1, a2, 0, 0];
    const out = [];
    for (let i = 0; i <= n; i++) {
        out.push([Math.sin(y[0]) + Math.sin(y[1]), -Math.cos(y[0]) - Math.cos(y[1])]);
        for (let j = 0; j < sub; j++) {
            const k1 = f(y), k2 = f(plus(y, k1, h / 2)), k3 = f(plus(y, k2, h / 2)), k4 = f(plus(y, k3, h));
            y = y.map((v, c) => v + (h / 6) * (k1[c] + 2 * k2[c] + 2 * k3[c] + k4[c]));
        }
    }
    return out;
}

function example(p, fem) {
    const rad = Math.PI / 180, a1 = p.a1 * rad, a2 = p.a2 * rad, m1 = 10, steps = 150;
    const A = [Math.sin(a1), -Math.cos(a1)], B = [A[0] + Math.sin(a2), A[1] - Math.cos(a2)];
    const model = {
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], A, B], elements: [[0, 1], [1, 2]],
        materials: { steel: { E: 1e10, rho: 1 } },
        sections: { bar: { shape: { rect: [0.03, 0.03] } } },
        properties: [{ elements: "all", material: "steel", section: "bar", divisions: 1 }, { elements: 1, releases: { start: ["rz"] } }],
        supports: [{ nodes: 0, fix: "pinned" }],
        masses: [{ nodes: 1, m: m1 }, { nodes: 2, m: p.m2 }],
        loads: [{ gravity: [0, -9.81] }],
        analysis: { type: "transient", geometry: "nonlinear", method: "explicit", dt: p.time / steps, steps: steps },
        output: { history: [{ nodes: 2, fields: ["ux", "uy"] }] },
    };
    return {
        model: model,
        view: { animation: { frames: 60, duration: p.time } },
        report: (r) => {
            const of = (f) => r.history.find((h) => h.field === f).values.map((v) => v[0]);
            const x = of("ux").map((v) => v + B[0]), y = of("uy").map((v) => v + B[1]), ref = pendulum(a1, a2, m1, p.m2, p.time, steps);
            const off = x.map((v, i) => Math.hypot(v - ref[i][0], y[i] - ref[i][1])), second = Math.min(steps, Math.round(steps / p.time));
            return {
                rows: [
                    { q: "Distance to Runge–Kutta in the first second", v: Math.max(...off.slice(0, second + 1)) * 1000, unit: "mm", target: 0, ref: "the same motion (of bars of 1 m)", tol: 20 },
                    { q: "Distance in the whole run", v: Math.max(...off) * 1000, unit: "mm", ref: "it grows: the motion is chaotic" },
                    { q: "Energy balance", v: r.energy.balance, ref: "0: the hinge does no work" },
                    { q: "Substeps", v: r.explicit.substeps },
                ],
                data: { x: x, y: y, xr: ref.map((v) => v[0]), yr: ref.map((v) => v[1]) },
            };
        },
    };
}
