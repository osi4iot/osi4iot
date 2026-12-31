/*---
title: Calculate on the server (FEM Runner node)
category: Tools
shows: "A FEM Runner node: a study of 143 nonlinear analyses of a membrane, too long for a Function node, sent with a button to fem_runner; its results come back to this slide, and the node says how it goes"
benchmark: "the hoop force p·R at the crown; the server's study gives the same analysis at the points of the sliders"
modelFromPipeline: true
server: true
simulator:
  p: {label: Inner pressure, units: Pa, min: 250, max: 500, default: 300, step: 25}
  dir: {label: Wind, options: ["none", "front", "side"], default: "none"}
  w: {label: Wind pressure, units: Pa, min: 0, max: 150, default: 75, step: 25}
  calc: {label: Calculate on the server, button: true, effects: [costly, changes], time: "2 min", does: "Sends the study of 143 analyses of the hall to fem_runner and saves its results in the slide server_study."}
about: |
  The inflated hall of slide 90, now with a study of **143 analyses**: the inner pressure every 25 Pa and each wind every
  25 Pa, on a mesh **twice as fine** as that of the button *Calculate*. Each analysis takes about 0.4 s, the study about a minute of CPU,
  and a Function node has 10 s. So the Function does not solve them: it **prepares** the job and passes it to a
  **FEM Runner** node, which sends it to `fem_runner`, the service of the platform for long calculations. With the mesh
  of a real hall it would be hours, and it would work the same.

  ### Try it

  1. Choose the values and press **Calculate**: one analysis, for who presses the button, as in the other slides.
  2. Press **Calculate on the server** (only the Editors can). *Results* says that the job was accepted, then how many
     analyses are done and the CPU used. Nothing waits: you can go on.
  3. When it ends, the 143 analyses are saved in this slide and the open viewers load them. From then on press *Start
     simulation* and move the sliders: they only send `femResultsParameters` and the viewer interpolates, as in slide 90,
     without solving.

  The jobs of the twin are also listed in the **Files** tab of the 3D model settings, with a Cancel button, and their CPU
  in the **FEM usage** section of the organization.

  ### The pipeline

  ```
  Action (button) → Function ─┬─ output 1 → Publish dtm2sim            (one analysis)
                              └─ output 2 → FEM Runner ─┬─ accepted ─┐
                                                        ├─ progress ─┼→ Function "Server status" → Publish dtm2sim
                                                        └─ end ──────┘
  ```

  When the button is pressed, the Function returns two messages, the second one with the job:

  ```js
  const points = fem.Points(study); // 143 points
  return [answer, { topic: msg.topic, payload: {
      kind: "parametric", study: study,
      points: points.map((at) => ({ parameters: at, model: hall(at, fineMesh) })) } }];
  ```

  The FEM Runner node has *Kind* `parametric`, *Slide* `server_study` (where the results go) and *If a job of the node is
  running* **Cancel it** (press the button twice and only the last one goes on). Its three outputs: the job accepted or why
  it was refused, its progress, and its end (state, CPU, time, error). The node keeps its jobs in the twin's store: a
  restart of the pipelines does not lose them.

  ### Before using it in a slide of yours

  - The platform needs `fem_runner` (`osi4iot service fem_runner on`); without it the job is refused and output 1 says so.
  - The slide needs a 3D Model panel that *the pipeline can replace* (settings of the panel, **Files**).
  - The CPU counts against the quota of the organization; a job beyond it is refused.
---*/
const R = 10, Lc = 3 * R, NT = 16, NX = 12, NPHI = 5;

// the hall of slide 67: half a cylinder closed by two quarter spheres, the normals outwards
// fine: how many times finer (the server's study is made on a mesh twice as fine)
function hallMesh(fine = 1) {
    const nt = NT * fine, nx = NX * fine, nphi = NPHI * fine;
    const nodes = [], elements = [], ring = [];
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
        nodes: nodes, elements: elements, crown: ring[nx / 2][nt / 2],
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

// the values that the sliders give, as the variables of the study
function pointOf(p) {
    return { p_int: p.p, w_front: p.dir === "front" ? p.w : 0, w_side: p.dir === "side" ? p.w : 0 };
}

const FINE = 2; // the mesh of the server's study

// the study of the server: every 25 Pa of pressure and of each wind (fem.Points gives 143 points)
const STUDY = {
    name: "hall", label: "Inner pressure and wind", play: "p_int",
    parameters: [
        { name: "p_int", label: "Inner pressure", units: "Pa", default: 300 },
        { name: "w_front", label: "Front wind", units: "Pa" },
        { name: "w_side", label: "Side wind", units: "Pa" },
    ],
    families: [
        { name: "inflation", label: "Without wind", grid: { p_int: steps(250, 500, 25) } },
        { name: "front", label: "Front wind", grid: { p_int: steps(250, 500, 25), w_front: steps(0, 150, 25) }, order: ["p_int", "w_front"] },
        { name: "side", label: "Side wind", grid: { p_int: steps(250, 500, 25), w_side: steps(0, 150, 25) }, order: ["p_int", "w_side"] },
    ],
};

function steps(from, to, by) {
    const out = [];
    for (let v = from; v <= to + 1e-9; v += by) out.push(v);
    return out;
}

// the job of the last results of the server saved in this slide, "" if none (the Function "Server status" writes it)
const SERVER_KEY = "server_study_job";
function serverJob() {
    try {
        return Go().KvStore().GetStringValue(SERVER_KEY) || "";
    } catch (e) {
        return "";
    }
}

function example(p, fem) {
    const mesh = hallMesh();
    const at = pointOf(p);
    const model = hall(at, mesh);
    const job = serverJob();
    return {
        model: model,
        // with the results of the server in the slide, the viewer interpolates; without them, this analysis is drawn
        states: () => {
            if (!job) return { femModelUpdate: fem.ViewerUpdate(model) };
            const sent = loose({ p_int: at.p_int });
            if (at.w_front) sent.w_front = at.w_front;
            if (at.w_side) sent.w_side = at.w_side;
            return { femResultsParameters: sent };
        },
        // the button: the study, for the FEM Runner node (output 2)
        submit: () => {
            if (p.calc !== 1) return null;
            const fine = hallMesh(FINE);
            return { kind: "parametric", study: STUDY, points: fem.Points(STUDY).map((pt) => ({ parameters: pt, model: hall(pt, fine) })) };
        },
        report: (r) => {
            const still = at.w_front === 0 && at.w_side === 0;
            const crownEls = [];
            mesh.elements.forEach((e, i) => { if (e.includes(mesh.crown) && i < 2 * NX * NT) crownEls.push(i); });
            const n1 = crownEls.reduce((s, i) => s + r.membranes.N1[i], 0) / crownEls.length;
            return {
                rows: [
                    { q: "Hoop force at the crown (N1)", v: n1 / 1000, unit: "kN/m", target: still ? (at.p_int * R) / 1000 : undefined, ref: still ? "p·R" : "", tol: 0.03 },
                    { q: "Rise of the crown, this analysis", v: 100 * r.nodes.uz[mesh.crown], unit: "cm" },
                    { q: "Analyses of the study of the server", v: fem.Points(STUDY).length },
                ],
                text: p.calc === 1
                    ? "🚀 **Sent to the FEM Runner node:** " + fem.Points(STUDY).length + " analyses. Below, what the server says."
                    : job
                        ? "📦 The study of the server (job `" + job + "`) is in the slide: the viewer interpolates between its analyses."
                        : "👁️ **One analysis.** Press **Calculate on the server** for the whole study.",
            };
        },
    };
}

// what the node of the View tab does with each move of a slider: once the study of the server is in the slide, the values of
// its variables; nothing is solved
function viewOf(p) {
    if (!serverJob()) return { status: "👉 There is no study in this slide yet. Press **Calculate** for one analysis with these values, or **Calculate on the server** for the whole study: then the sliders move among its analyses." };
    const at = pointOf(p), sent = loose({ p_int: at.p_int });
    if (at.w_front) sent.w_front = at.w_front;
    if (at.w_side) sent.w_side = at.w_side;
    return { status: "✅ The study of the server, interpolated. Sent: `femResultsParameters: " + JSON.stringify(sent) + "`", message: { femModelUpdate: "saved", femResultsParameters: sent } };
}
