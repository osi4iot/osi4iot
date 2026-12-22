/*---
title: A cable struck by a load (membrane dynamics)
category: Membranes and cables
shows: "the membrane analysis in time: initial static equilibrium, a load with a time function, Rayleigh damping, the energy balance, animation"
benchmark: "without damping the energy is kept (balance ≈ 10⁻⁸); with damping it comes to rest: reactions = weight + P"
simulator:
  P: {label: Load at a third of the span, units: kN, min: 1, max: 30, default: 10, step: 1}
  xi: {label: Damping ratio ξ, units: "%", min: 0, max: 20, default: 10, step: 1}
charts:
  - title: Vertical displacement under the load
    x: t
    xLabel: t (s)
    yLabel: m
    series:
      - {y: uz, name: go.fem}
about: |
  The hanging cable of the previous slide (100 m span, 30 mm), now in time. `"analysis": {"type": "membrane", "dt",
  "steps", "initial": "static"}`: first it hangs in equilibrium under its weight, then a load P comes at a third of
  the span within a tenth of a second (a `ramp` function) and stays. The integration is the energy-conserving scheme:
  the cable may slacken and the energy is still kept. `damping` takes the ratio at two frequencies (Rayleigh).

  **Benchmark.** Without damping kinetic + strain − work stays constant (`energy.balance`, Newton's tolerance) and
  the cable swings about its new shape for ever. With damping (5 % or more) it comes to rest there, and the reactions
  (which leave out the inertia) carry its weight and P.
---*/
function example(p, fem) {
    const L = 100, f0 = 8, n = 30, d = 0.03, A = (Math.PI * d * d) / 4, E = 1.6e11, rho = 7850, g = 9.81, xi = p.xi / 100;
    const nodes = [];
    for (let i = 0; i <= n; i++) { const x = (L * i) / n; nodes.push([x, 0, (-4 * f0 * x * (L - x)) / (L * L)]); }
    const elements = [];
    for (let i = 0; i < n; i++) elements.push([i, i + 1]);
    const at = n / 3;
    const base = () => ({
        problem: "structural", elemType: "CABLE3D",
        nodes: nodes, elements: elements,
        materials: { strand: { E: E, rho: rho } }, sections: { cable: { A: A } },
        supports: [{ nodes: [0, n], fix: ["ux", "uy", "uz"] }, { nodes: "all", fix: ["uy"] }],
        loads: [{ gravity: [0, 0, -g] }],
    });
    const model = loose(base());
    model.loads.push({ nodes: at, fz: -p.P * 1e3, function: "strike" });
    model.functions = { strike: { type: "ramp", t0: 0, t1: 0.1 } };
    model.analysis = { type: "membrane", dt: 0.05, steps: 400, initial: "static" };
    if (xi > 0) model.analysis.damping = { rayleigh: { f1: 0.2, xi1: xi, f2: 2, xi2: xi } };
    model.output = { every: 4, history: [{ nodes: at, fields: ["uz"] }] };
    return {
        model: model,
        view: { animation: { frames: 40 } },
        report: (r) => {
            const h = r.history[0].values.map((v) => v[0]), u0 = h[0];
            let S0 = 0;
            for (let i = 0; i < n; i++) S0 += Math.hypot(nodes[i + 1][0] - nodes[i][0], nodes[i + 1][2] - nodes[i][2]);
            const W = rho * A * g * S0 + p.P * 1e3, settled = xi >= 0.05;
            return {
                rows: [
                    { q: "Vertical reactions at the end", v: r.summary.reactions.fz / 1000, unit: "kN", target: settled ? W / 1000 : undefined, ref: settled ? "weight + P (at rest)" : "", tol: 0.01 },
                    { q: "Last displacement under the load", v: h[h.length - 1] - u0, unit: "m" },
                    { q: "Largest displacement", v: Math.min(...h) - u0, unit: "m" },
                    { q: "Energy balance", v: r.energy.balance, target: xi === 0 ? 0 : undefined, ref: xi === 0 ? "kept (Newton's tolerance)" : "", tol: 1e-6, abs: true },
                ],
                data: { t: r.time, uz: h.map((u) => u - u0) },
            };
        },
    };
}
