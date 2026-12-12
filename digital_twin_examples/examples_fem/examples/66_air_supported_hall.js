/*---
title: An air-supported hall
category: Membranes and cables
shows: "MEMBRANE3 fabric with a chamber of air (inflation, the volume to the floor), wrinkling, wind as a pressure"
benchmark: "a cylinder under pressure: hoop N = p·R, axial N = p·R/2 (far from the ends)"
simulator:
  p: {label: Inner pressure, units: Pa, min: 100, max: 600, default: 300, step: 25}
  R: {label: Radius R, units: m, min: 5, max: 15, default: 10, step: 1}
  wind: {label: Wind suction on the windward half, units: Pa, min: 0, max: 600, default: 0, step: 50}
about: |
  A hall of fabric held up by the air inside: half a cylinder closed by two quarter spheres, anchored to the ground
  along its edges. The fabric is `MEMBRANE3` (E·t = 1 MN/m per unit width, t = 1); `chambers` gives the air:
  `{"elements": "all", "p": p}`, its volume taken between the fabric and the floor, which is not meshed. The
  `membrane` analysis inflates it first and then applies the other loads, a wind pressure on half of it.
  `membranes` gives the forces per width (N1, N2, and whether each triangle is taut, wrinkled or slack).

  **Benchmark** (the boiler formula): far from its ends the cylinder carries the hoop force p·R and an axial force
  p·R/2 (the pressure on the ends shared by the half circumference). With a strong wind the windward fabric
  wrinkles: `summary.membrane.wrinkledArea`.
---*/
function example(p, fem) {
    const R = p.R, Lc = 3 * R, nt = 16, nx = 12, nphi = 5;
    const nodes = [], elements = [];
    const ring = []; // ring[i][k]: the node at x index i, angle k
    for (let i = 0; i <= nx; i++) {
        ring.push([]);
        for (let k = 0; k <= nt; k++) { const th = (Math.PI * k) / nt; ring[i].push(nodes.length); nodes.push([(Lc * i) / nx, R * Math.cos(th), R * Math.sin(th)]); }
    }
    const quad = (a, b, c, d) => { elements.push([a, b, c], [a, c, d]); };
    for (let i = 0; i < nx; i++) for (let k = 0; k < nt; k++) quad(ring[i][k], ring[i + 1][k], ring[i + 1][k + 1], ring[i][k + 1]);
    const cap = (x0, dir, seam) => {
        let prev = seam;
        for (let j = 1; j <= nphi; j++) {
            const phi = ((Math.PI / 2) * j) / (nphi + 1), now = [];
            for (let k = 0; k <= nt; k++) { const th = (Math.PI * k) / nt; now.push(nodes.length); nodes.push([x0 + dir * R * Math.sin(phi), R * Math.cos(phi) * Math.cos(th), R * Math.cos(phi) * Math.sin(th)]); }
            for (let k = 0; k < nt; k++) quad(prev[k], now[k], now[k + 1], prev[k + 1]);
            prev = now;
        }
        const pole = nodes.length;
        nodes.push([x0 + dir * R, 0, 0]);
        for (let k = 0; k < nt; k++) elements.push([prev[k], pole, prev[k + 1]]);
    };
    cap(Lc, 1, ring[nx]);
    cap(0, -1, ring[0]);
    // every normal outwards: from the axis (the centres of the caps beyond the ends of the cylinder)
    for (const e of elements) {
        const [a, b, c] = e.map((k) => nodes[k]), u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const m = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
        const o = [Math.min(Lc, Math.max(0, m[0])), 0, 0];
        if (nrm[0] * (m[0] - o[0]) + nrm[1] * (m[1] - o[1]) + nrm[2] * (m[2] - o[2]) < 0) { const t = e[1]; e[1] = e[2]; e[2] = t; }
    }
    const windward = elements.map((e, i) => i).filter((i) => elements[i].every((k) => nodes[k][1] >= -1e-9));
    const model = {
        problem: "structural", elemType: "MEMBRANE3",
        nodes: nodes, elements: elements,
        materials: { fabric: { E: 1e6, nu: 0.3 } }, sections: { fabric: { t: 1 } },
        supports: [{ nodes: { z: 0 }, fix: ["ux", "uy", "uz"] }],
        chambers: [{ name: "hall", elements: "all", p: p.p }],
        loads: [],
        analysis: { type: "membrane" },
    };
    if (p.wind > 0) model.loads.push({ elements: windward, p: p.wind });
    const crown = ring[nx / 2][nt / 2], crownEls = [];
    elements.forEach((e, i) => { if (e.includes(crown) && i < 2 * nx * nt) crownEls.push(i); });
    return {
        model: model,
        view: {},
        report: (r) => {
            const mean = (f) => crownEls.reduce((s, i) => s + r.membranes[f][i], 0) / crownEls.length;
            const n1 = mean("N1"), n2 = mean("N2");
            const still = p.wind === 0;
            return {
                rows: [
                    { q: "Hoop force at the crown (N1)", v: n1 / 1000, unit: "kN/m", target: still ? (p.p * R) / 1000 : undefined, ref: still ? "p·R" : "", tol: 0.03 },
                    { q: "Axial force at the crown (N2)", v: n2 / 1000, unit: "kN/m", target: still ? (p.p * R) / 2000 : undefined, ref: still ? "p·R/2" : "", tol: 0.08 },
                    { q: "Rise of the crown", v: r.nodes.uz[crown] * 100, unit: "cm" },
                    { q: "Fabric wrinkled", v: r.summary.membrane.wrinkledArea * 100, unit: "%" },
                    { q: "Volume of air", v: r.chambers[0].V, unit: "m³" },
                ],
            };
        },
    };
}
