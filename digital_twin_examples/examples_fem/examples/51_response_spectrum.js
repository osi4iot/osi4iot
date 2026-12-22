/*---
title: Response spectrum (EN 1998-1)
category: Dynamics
shows: "spectrum analysis: the EC8 elastic and design spectra, ground types, behaviour factor q, CQC"
benchmark: "Sa(T) of EN 1998-1 §3.2.2; base shear m·Sa for one mass"
simulator:
  H: {label: Height H, units: m, min: 4, max: 30, default: 12, step: 1}
  m: {label: Mass on top, units: t, min: 5, max: 60, default: 20, step: 5}
  ag: {label: Ground acceleration ag, units: g, min: 0.04, max: 0.4, default: 0.16, step: 0.02}
  ground: {label: Ground type, options: [A, B, C, D, E]}
  q: {label: Behaviour factor, options: [elastic, "1.5", "2", "3", "4"]}
about: |
  A water tower: a mass on a steel column (a tube 600 × 20 mm), clamped at its foot. `"type": "spectrum"` with
  `{"ec8": {ag, ground, q}}` takes the modes and excites each with the acceleration of the spectrum of EN 1998-1 at
  its period; the results are combined over the modes (CQC) and are magnitudes. `spectrum` gives the period, Sa and
  base shear of each mode.

  **Benchmark** (EN 1998-1 §3.2.2.2 and §3.2.2.5, type 1): Sa(T) from S, TB, TC, TD of the ground. With one mass,
  the base shear is m·Sa and the moment at the foot m·Sa·H.
---*/
function example(p, fem) {
    const H = p.H, m = p.m * 1000, ag = p.ag * 9.81, E = 2.1e11, d = 0.6, tw = 0.02;
    const I = (Math.PI / 64) * (d ** 4 - (d - 2 * tw) ** 4);
    const ec8 = loose({ ag: ag, ground: p.ground });
    if (p.q !== "elastic") ec8.q = Number(p.q);
    const model = {
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], [0, H]], elements: [[0, 1]],
        materials: { steel: { E: E, rho: 1e-6 } },
        sections: { tube: { shape: { tube: [d, tw] } } },
        supports: [{ nodes: 0, fix: "fixed" }],
        masses: [{ nodes: 1, m: m }],
        analysis: { type: "spectrum", modes: 2, spectrum: { ec8: ec8 } },
    };
    const T = 2 * Math.PI * Math.sqrt(m / ((3 * E * I) / H ** 3));
    const [S, TB, TC, TD] = { A: [1, 0.15, 0.4, 2], B: [1.2, 0.15, 0.5, 2], C: [1.15, 0.2, 0.6, 2], D: [1.35, 0.2, 0.8, 2], E: [1.4, 0.15, 0.5, 2] }[p.ground];
    let Sa;
    if (p.q === "elastic") {
        Sa = T <= TB ? ag * S * (1 + (T / TB) * 1.5) : T <= TC ? ag * S * 2.5 : T <= TD ? ag * S * 2.5 * (TC / T) : ag * S * 2.5 * ((TC * TD) / (T * T));
    } else {
        const q = Number(p.q);
        Sa = T <= TB ? ag * S * (2 / 3 + (T / TB) * (2.5 / q - 2 / 3)) : T <= TC ? (ag * S * 2.5) / q : Math.max(T <= TD ? ((ag * S * 2.5) / q) * (TC / T) : ((ag * S * 2.5) / q) * ((TC * TD) / (T * T)), 0.2 * ag);
    }
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Period T", v: r.spectrum.modes[0].period, unit: "s", target: T, ref: "2π·√(m·H³/3EI)", tol: 1e-3 },
                { q: "Sa(T)", v: r.spectrum.modes[0].Sa.x, unit: "m/s²", target: Sa, ref: "EN 1998-1 §3.2.2", tol: 1e-3 },
                { q: "Base shear", v: r.spectrum.baseShear.x / 1000, unit: "kN", target: (m * Sa) / 1000, ref: "m·Sa", tol: 1e-3 },
                { q: "Moment at the foot", v: r.reactions.mz["0"] / 1000, unit: "kN·m", target: (m * Sa * H) / 1000, ref: "m·Sa·H", tol: 1e-3 },
            ],
        }),
    };
}
