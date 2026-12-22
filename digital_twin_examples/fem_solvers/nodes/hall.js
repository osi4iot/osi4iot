// ===== FEM solvers: a parametric study (fem_runner_type "parametric") =====
// An inflated hall (half a cylinder closed by two quarter spheres, a membrane of fabric) under its inner pressure and
// the wind, a nonlinear analysis each. The sliders are solved live here, one analysis at a time; "Calculate on the
// server" sends the whole study, 143 analyses on a mesh twice as fine, to the FEM Runner node (output 2), which has
// fem_runner solve them and save them in the slide. From then on a slider only sends femResultsParameters and the viewer
// interpolates between the analyses, without solving.
// The outputs of the FEM Runner node come back here: accepted (payload.accepted), progress and end (payload.attempts).
const SLIDE = "hall";
const SERVER_KEY = "hall_job"; // the job whose study is in the slide, "" if none
const R = 10, Lc = 3 * R, NT = 16, NX = 12, NPHI = 5;
const FINE = 2; // the mesh of the server's study

const fmtSeconds = (s) => (s < 10 ? s.toFixed(2) + " s" : s < 90 ? s.toFixed(1) + " s" : (s / 60).toFixed(1) + " min");

// half a cylinder closed by two quarter spheres, the normals outwards; fine: how many times finer
function hallMesh(fine) {
    const nt = NT * fine, nx = NX * fine, nphi = NPHI * fine;
    const nodes = [], elements = [], ring = [];
    for (let i = 0; i <= nx; i++) {
        ring.push([]);
        for (let k = 0; k <= nt; k++) {
            const th = (Math.PI * k) / nt;
            ring[i].push(nodes.length);
            nodes.push([(Lc * i) / nx, R * Math.cos(th), R * Math.sin(th)]);
        }
    }
    const quad = (a, b, c, d) => elements.push([a, b, c], [a, c, d]);
    for (let i = 0; i < nx; i++) for (let k = 0; k < nt; k++) quad(ring[i][k], ring[i + 1][k], ring[i + 1][k + 1], ring[i][k + 1]);
    const cap = (x0, dir, seam) => {
        let prev = seam;
        for (let j = 1; j <= nphi; j++) {
            const phi = ((Math.PI / 2) * j) / (nphi + 1), now = [];
            for (let k = 0; k <= nt; k++) {
                const th = (Math.PI * k) / nt;
                now.push(nodes.length);
                nodes.push([x0 + dir * R * Math.sin(phi), R * Math.cos(phi) * Math.cos(th), R * Math.cos(phi) * Math.sin(th)]);
            }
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
        if (nrm[0] * (m[0] - o[0]) + nrm[1] * (m[1] - o[1]) + nrm[2] * (m[2] - o[2]) < 0) {
            const t = e[1];
            e[1] = e[2];
            e[2] = t;
        }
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

function steps(from, to, by) {
    const out = [];
    for (let v = from; v <= to + 1e-9; v += by) out.push(v);
    return out;
}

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

// the values of the sliders, as the variables of the study
function pointOf(p) {
    const w = Number(p.w || 0);
    return { p_int: Number(p.p || 300), w_front: p.dir === "front" ? w : 0, w_side: p.dir === "side" ? w : 0 };
}

// the message to dtm2sim: the fields of the panel of the slide (and the 3D results, added by process)
function panel(fields) {
    const out = {};
    out.$slide = SLIDE;
    out[SLIDE] = fields;
    return out;
}

function process(msg) {
    const p = msg.payload || {};
    const { fem } = Go().All();
    const kv = Go().KvStore();
    if ("accepted" in p) {
        return [{ topic: msg.topic, payload: panel({ server: p.accepted
            ? "🖥️ **Accepted by the server** (job `" + p.jobId + "`): " + fem.Points(STUDY).length + " analyses wait for a replica of fem_runner."
            : "❌ **Refused by the server:** " + p.error }) }, null];
    }
    if ("attempts" in p) {
        if (p.state === "done" && p.savedToSlide) kv.SetValue(SERVER_KEY, p.jobId);
        const text = p.state === "done"
            ? "✅ **The study is in the slide:** " + (p.done || 0) + " of " + (p.total || 0) + " analyses, CPU " + fmtSeconds(p.cpuSeconds || 0) + ", " +
                fmtSeconds(p.wallSeconds || 0) + (p.savedToSlide ? ". Move the sliders: the viewer interpolates." : ". ⚠️ Not saved in the slide" + (p.saveError ? ": " + p.saveError : "") + ".")
            : "❌ **The job " + p.state + "**" + (p.error ? ": " + p.error : "");
        return [{ topic: msg.topic, payload: panel({ server: text }) }, null];
    }
    if ("jobId" in p) {
        return [{ topic: msg.topic, payload: panel({ server: "⏳ **Calculating on the server:** " + p.state +
            (p.total ? ", " + (p.done || 0) + " of " + p.total + " analyses" : "") + ", CPU " + fmtSeconds(p.cpuSeconds || 0) }) }, null];
    }
    if (p.$slide !== SLIDE) return null; // a message of another slide
    const at = pointOf(p);
    if (p.live === 1) kv.SetValue(SERVER_KEY, ""); // back to the live analysis
    const job = kv.GetStringValue(SERVER_KEY) || "";
    const out = panel({});
    let send = null;
    try {
        if (p.calc === 1) {
            const fine = hallMesh(FINE);
            const points = fem.Points(STUDY);
            send = { topic: msg.topic, payload: { fem_runner_type: "parametric", study: STUDY, points: points.map((pt) => ({ parameters: pt, model: hall(pt, fine) })) } };
            out[SLIDE].server = "🚀 **Sent to the FEM Runner node:** " + points.length + " analyses, type `parametric`. Below, what the server says.";
        } else if (job) {
            // the study of the server is in the slide: the viewer interpolates between its analyses
            const sent = {};
            sent.p_int = at.p_int;
            if (at.w_front) sent.w_front = at.w_front;
            if (at.w_side) sent.w_side = at.w_side;
            out.femResultsParameters = sent;
            out[SLIDE].server = "📦 The study of the server (job `" + job + "`) is in the slide: the viewer interpolates between its analyses.";
        } else {
            const mesh = hallMesh(1);
            out.femModelUpdate = fem.ViewerUpdate(hall(at, mesh));
            out[SLIDE].server = "👁️ **Live analysis**, here in the pipeline. Press **Calculate on the server** for the whole study.";
        }
    } catch (err) {
        out[SLIDE].server = "❌ " + ((err && err.message) || String(err));
    }
    return [{ topic: msg.topic, payload: out }, send];
}
