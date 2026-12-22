/*---
title: An inflated hall under two winds (parametric model)
category: Membranes and cables
shows: "fem.Points and fem.ParametricModel: 19 nonlinear analyses of a membrane, for the inner pressure and two winds that never blow together, saved whole in one file; femResultsParameters chooses the point and the viewer interpolates (precomputed)"
benchmark: "the hoop force p·R at the crown; a point that is not among those calculated against its own analysis"
precomputed: true
simulator:
  p: {label: Inner pressure, units: Pa, min: 250, max: 500, default: 300, step: 5}
  dir: {label: Wind, options: ["none", "front", "side"], default: "none"}
  w: {label: Wind pressure, units: Pa, min: 0, max: 150, default: 75, step: 5}
charts:
  - title: Rise of the crown in the analyses
    x: pCases
    xLabel: Inner pressure (Pa)
    yLabel: cm
    series:
      - {y: riseStill, name: Without wind, style: scatter}
      - {x: pFront, y: riseFront, name: Front wind of 150 Pa, style: scatter}
      - {x: pSide, y: riseSide, name: Side wind of 150 Pa, style: scatter}
about: |
  The hall of fabric of slide 66, held up by the air inside, now with a **wind** that blows on its front or on its side.
  A membrane is **nonlinear**: the results of the pressure and of the wind do not add up, and each combination of
  their values is an analysis of its own. Here they are quick, but with the mesh of a real hall each one takes minutes,
  too long to follow a slider: they are made once and saved.

  **How it works**

  1. A **study** says which variables there are and which of them change together, its **families**:

     ```js
     const study = { name: "hall", play: "p_int",
         parameters: [{ name: "p_int", units: "Pa", default: 300 }, { name: "w_front", units: "Pa" }, { name: "w_side", units: "Pa" }],
         families: [
             { name: "inflation", grid: { p_int: [250, 300, 350, 400, 450, 500] } },
             { name: "front", grid: { p_int: [250, 375, 500], w_front: [0, 75, 150] } },
             { name: "side", grid: { p_int: [250, 375, 500], w_side: [0, 75, 150] } } ] };
     ```

     The two winds are in different families: they never blow together, and that combination is not calculated.
  2. When the twin was built, `fem.Points(study)` gave the 19 points (those shared by two families, once), and
     `fem.ParametricModel(study, points)` solved the hall at each of them and saved every result **whole** in one file,
     the steps of a sequence whose axis is the variables.
  3. With each move of a slider the node only sends the values: `femResultsParameters: {p_int: 300, w_side: 75}` (what
     is not named takes its default, 0 for the winds). The viewer finds the family of that point and **interpolates**
     between the analyses around it. Nothing is solved.

  The bar of the 3D model plays `p_int`, the variable of `play`. Values beyond those calculated stay at the end, and the
  viewer says so.

  **Benchmark.** At its default, far from the ends, the cylinder carries the hoop force p·R. With p = 400 Pa and a side
  wind of 75 Pa, which is not among those calculated, the rise of the crown that the viewer interpolates between the analyses of
  375 and 500 Pa against the analysis of that point.

  **Try:** a side wind of 150 Pa with 250 Pa inside; then raise the pressure and see how the fabric stiffens.
---*/
const R = 10, Lc = 3 * R, NT = 16, NX = 12, NPHI = 5;

// the hall of slide 66: half a cylinder closed by two quarter spheres, the normals outwards
function hallMesh() {
    const nodes = [], elements = [], ring = [];
    for (let i = 0; i <= NX; i++) {
        ring.push([]);
        for (let k = 0; k <= NT; k++) { const th = (Math.PI * k) / NT; ring[i].push(nodes.length); nodes.push([(Lc * i) / NX, R * Math.cos(th), R * Math.sin(th)]); }
    }
    const quad = (a, b, c, d) => { elements.push([a, b, c], [a, c, d]); };
    for (let i = 0; i < NX; i++) for (let k = 0; k < NT; k++) quad(ring[i][k], ring[i + 1][k], ring[i + 1][k + 1], ring[i][k + 1]);
    const cap = (x0, dir, seam) => {
        let prev = seam;
        for (let j = 1; j <= NPHI; j++) {
            const phi = ((Math.PI / 2) * j) / (NPHI + 1), now = [];
            for (let k = 0; k <= NT; k++) { const th = (Math.PI * k) / NT; now.push(nodes.length); nodes.push([x0 + dir * R * Math.sin(phi), R * Math.cos(phi) * Math.cos(th), R * Math.cos(phi) * Math.sin(th)]); }
            for (let k = 0; k < NT; k++) quad(prev[k], now[k], now[k + 1], prev[k + 1]);
            prev = now;
        }
        const pole = nodes.length;
        nodes.push([x0 + dir * R, 0, 0]);
        for (let k = 0; k < NT; k++) elements.push([prev[k], pole, prev[k + 1]]);
    };
    cap(Lc, 1, ring[NX]);
    cap(0, -1, ring[0]);
    for (const e of elements) {
        const [a, b, c] = e.map((k) => nodes[k]), u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const m = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
        const o = [Math.min(Lc, Math.max(0, m[0])), 0, 0];
        if (nrm[0] * (m[0] - o[0]) + nrm[1] * (m[1] - o[1]) + nrm[2] * (m[2] - o[2]) < 0) { const t = e[1]; e[1] = e[2]; e[2] = t; }
    }
    const centre = (e) => e.reduce((s, k) => [s[0] + nodes[k][0] / 3, s[1] + nodes[k][1] / 3], [0, 0]);
    const ids = elements.map((e, i) => i);
    return {
        nodes: nodes, elements: elements, crown: ring[NX / 2][NT / 2],
        front: ids.filter((i) => centre(elements[i])[0] < 0), // the cap that faces the wind
        side: ids.filter((i) => centre(elements[i])[1] > 0), // the half that faces the wind
    };
}

// the model at a point of the study: the winds push inwards, on their part of the fabric
function hall(at, mesh) {
    const loads = [];
    if (at.w_front) loads.push({ elements: mesh.front, p: -at.w_front });
    if (at.w_side) loads.push({ elements: mesh.side, p: -at.w_side });
    return {
        problem: "structural", elemType: "MEMBRANE3", nodes: mesh.nodes, elements: mesh.elements,
        materials: { fabric: { E: 1e6, nu: 0.3 } }, sections: { fabric: { t: 1 } },
        supports: [{ nodes: { z: 0 }, fix: ["ux", "uy", "uz"] }],
        chambers: [{ name: "hall", elements: "all", p: at.p_int }],
        loads: loads,
        analysis: { type: "membrane" },
    };
}

const STUDY = {
    name: "hall", label: "Inner pressure and wind", play: "p_int",
    parameters: [
        { name: "p_int", label: "Inner pressure", units: "Pa", default: 300 },
        { name: "w_front", label: "Front wind", units: "Pa" },
        { name: "w_side", label: "Side wind", units: "Pa" },
    ],
    families: [
        { name: "inflation", label: "Without wind", grid: { p_int: [250, 300, 350, 400, 450, 500] } },
        { name: "front", label: "Front wind", grid: { p_int: [250, 375, 500], w_front: [0, 75, 150] }, order: ["p_int", "w_front"] },
        { name: "side", label: "Side wind", grid: { p_int: [250, 375, 500], w_side: [0, 75, 150] }, order: ["p_int", "w_side"] },
    ],
};

// the values that the sliders give, as the variables of the study
function pointOf(p) {
    return { p_int: p.p, w_front: p.dir === "front" ? p.w : 0, w_side: p.dir === "side" ? p.w : 0 };
}

function example(p, fem) {
    const mesh = hallMesh();
    const model = hall(pointOf(p), mesh);
    let x = null;
    return {
        model: model,
        export: () => x,
        report: (r) => {
            const points = fem.Points(STUDY);
            x = fem.ParametricModel(STUDY, points.map((at) => ({ parameters: at, model: hall(at, mesh) })));
            // the points of the file are the nodes, in the order of the elements
            const order = [];
            for (const e of mesh.elements) for (const n of e) if (!order.includes(n)) order.push(n);
            const field = x.results.meshResults[0].resultFields.Disp_Z.modalValues;
            const rise = (c) => (c.step === undefined ? null : field["Disp_Z__" + (c.step + 1)].array[order.indexOf(mesh.crown)]);
            const pointAt = (at) => x.points.find((c) => ["p_int", "w_front", "w_side"].every((k) => (c.parameters[k] || 0) === (at[k] || 0)));
            const left = x.points.filter((c) => c.step === undefined);
            // the hoop force at the crown, without wind
            const crownEls = [];
            mesh.elements.forEach((e, i) => { if (e.includes(mesh.crown) && i < 2 * NX * NT) crownEls.push(i); });
            const n1 = crownEls.reduce((s, i) => s + r.membranes.N1[i], 0) / crownEls.length;
            // a point between the analyses: what the viewer interpolates against its own analysis
            const a = rise(pointAt({ p_int: 375, w_side: 75 })), b = rise(pointAt({ p_int: 500, w_side: 75 }));
            const between = a + ((400 - 375) / (500 - 375)) * (b - a);
            const own = fem.Solve(hall({ p_int: 400, w_side: 75 }, mesh)).nodes.uz[mesh.crown];
            const still = pointOf(p).w_front === 0 && pointOf(p).w_side === 0;
            const by = (k, w) => x.points.filter((c) => c.step !== undefined && (c.parameters[k] || 0) === w);
            const riseOf = (list) => list.map((c) => Number((100 * rise(c)).toFixed(2)));
            const stillPoints = x.points.filter((c) => c.step !== undefined && !c.parameters.w_front && !c.parameters.w_side);
            return {
                rows: [
                    { q: "Hoop force at the crown (N1)", v: n1 / 1000, unit: "kN/m", target: still ? (p.p * R) / 1000 : undefined, ref: still ? "p·R" : "", tol: 0.03 },
                    { q: "Rise of the crown in the file, at the sliders", v: 100 * rise(pointAt(pointOf(p))), unit: "cm", target: 100 * r.nodes.uz[mesh.crown], ref: "its analysis", tol: 1e-6 },
                    { q: "Rise of the crown, p = 400 Pa and side wind 75 Pa, interpolated", v: 100 * between, unit: "cm", target: 100 * own, ref: "its analysis (not a point of the file)", tol: 0.05 },
                    { q: "Analyses in the file", v: x.points.length - left.length },
                    { q: "Analyses left out (they did not converge)", v: left.length },
                ],
                text: left.length ? "Left out: " + left.map((c) => JSON.stringify(c.parameters) + " (" + c.problem + ")").join(" · ") : "",
                data: {
                    pCases: stillPoints.map((c) => c.parameters.p_int), riseStill: riseOf(stillPoints),
                    pFront: by("w_front", 150).map((c) => c.parameters.p_int), riseFront: riseOf(by("w_front", 150)),
                    pSide: by("w_side", 150).map((c) => c.parameters.p_int), riseSide: riseOf(by("w_side", 150)),
                },
            };
        },
    };
}

// What the node does with each move of a slider: the values of the variables, and nothing is solved
function precomputedAt(pre, p) {
    const at = pointOf(p), sent = loose({ p_int: at.p_int });
    if (at.w_front) sent.w_front = at.w_front;
    if (at.w_side) sent.w_side = at.w_side;
    return {
        status: "Parametric model: the viewer interpolates between the analyses made when the twin was built (" + pre.ms + " ms). Sent: femResultsParameters " + JSON.stringify(sent),
        message: { femResultsParameters: sent },
        rows: pre.rows,
        data: {},
    };
}
