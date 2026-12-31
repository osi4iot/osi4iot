// ===== FEM solvers: only the numbers (fem_runner_type "solve") =====
// A steel beam of an IPE profile, simply supported, with a uniform load. The simulator chooses the span, the profile and
// the load; "Calculate on the server" sends the model to the FEM Runner node (output 2) with fem_runner_type "solve":
// fem_runner solves it and sends back only the numbers, the whole result of fem.Solve, in payload.result of its end
// message (output 2 of the FEM Runner node, which comes back to this node). Nothing goes to the 3D viewer: this is what
// an agent, a report or a check wants. The node reads the deflection, the moments and the reactions from that result and
// checks them against the beam theory.
// The outputs of the FEM Runner node come back here: accepted (payload.accepted), progress and end (payload.attempts).
const SLIDE = "beam";
const NEXT_KEY = "beam_next"; // the beam just sent, until the FEM Runner node accepts it
const JOB_KEY = "beam_job_"; // + the id of a job: its beam, until it ends
const LAST_KEY = "beam_last"; // the last result, to draw it again
const N = 12; // elements along the span: the middle is node N / 2
const E = 2.1e11; // S275
// the strong axis inertia of the profiles of the simulator (cm⁴, those of the catalogue of go.fem), for the beam theory
const IZ = { "IPE 200": 1943, "IPE 240": 3892, "IPE 300": 8356, "IPE 360": 16270, "IPE 400": 23130, "IPE 450": 33740, "IPE 500": 48200 };

const fmtSeconds = (s) => (s < 10 ? s.toFixed(2) + " s" : s < 90 ? s.toFixed(1) + " s" : (s / 60).toFixed(1) + " min");

function beamModel(L, profile, q) {
    return {
        problem: "structural",
        mesh: { beam: { L: L, n: N, elemType: "FRAME3D" } },
        materials: { steel: "S275" },
        sections: { beam: { shape: { profile: profile } } },
        properties: [{ elements: "all", material: "steel", section: "beam" }],
        supports: [
            { nodes: "start", fix: ["ux", "uy", "uz", "rx"] },
            { nodes: "end", fix: ["uy", "uz"] },
        ],
        loads: [{ elements: "all", qz: -q * 1000 }],
        analysis: { type: "static" },
    };
}

function read(kv, key) {
    try {
        const v = kv.GetStringValue(key);
        return v ? JSON.parse(v) : null;
    } catch (e) {
        return null;
    }
}

// what the result of fem.Solve says of the beam, against the beam theory
function report(beam, result) {
    const L = beam.L, q = beam.q * 1000;
    const uz = result.nodes.uz;
    const xs = uz.map((_, i) => (L * i) / N);
    const mid = -uz[N / 2];
    let mMax = 0;
    const mx = [], m = [];
    (result.elements.Mz || []).forEach((stations, e) => {
        stations.forEach((v, s) => {
            mx.push((L * (e + s / (stations.length - 1))) / N);
            m.push(Math.abs(v) / 1000);
            mMax = Math.max(mMax, Math.abs(v));
        });
    });
    const rz = Object.values(result.reactions.fz || {}).map((v) => Number(v) / 1000);
    const theory = IZ[beam.profile] ? (5 * q * Math.pow(L, 4)) / (384 * E * IZ[beam.profile] * 1e-8) : NaN;
    const rows = [
        "| | FEM (fem_runner) | Beam theory |",
        "|---|---|---|",
        "| Deflection at mid-span | **" + (1000 * mid).toFixed(2) + " mm** (L/" + Math.round(L / mid) + ") | 5·q·L⁴/(384·E·I) = " + (1000 * theory).toFixed(2) + " mm |",
        "| Largest moment | **" + (mMax / 1000).toFixed(1) + " kN·m** | q·L²/8 = " + ((q * L * L) / 8 / 1000).toFixed(1) + " kN·m |",
        "| Reactions | **" + rz.map((v) => v.toFixed(1)).join(" and ") + " kN** | q·L/2 = " + ((q * L) / 2 / 1000).toFixed(1) + " kN each |",
    ];
    return {
        mid: mid,
        theory: theory,
        mMax: mMax,
        table: rows.join("\n") + "\n\n" + (L / mid >= 250 ? "✅ Within L/250." : "⚠️ Beyond L/250: a deeper profile, or a shorter span."),
        x: xs,
        w: uz.map((v) => -1000 * v),
        mx: mx,
        m: m,
    };
}

function process(msg) {
    const p = msg.payload || {};
    const kv = Go().KvStore();
    const out = { $slide: SLIDE };
    const panel = {};
    out[SLIDE] = panel;
    if ("accepted" in p) {
        if (p.accepted) {
            const beam = read(kv, NEXT_KEY);
            if (beam) kv.SetValue(JOB_KEY + p.jobId, JSON.stringify(beam));
            panel.server = "🖥️ **Accepted by the server** (job `" + p.jobId + "`): it waits for a replica of fem_runner.";
        } else {
            panel.server = "❌ **Refused by the server:** " + p.error;
        }
        return [{ topic: msg.topic, payload: out }, null];
    }
    if ("attempts" in p) {
        const beam = read(kv, JOB_KEY + p.jobId);
        kv.DeleteEntry(JOB_KEY + p.jobId);
        if (p.state !== "done" || !p.result || !beam) {
            panel.server = "❌ **The job " + p.state + "**" + (p.error ? ": " + p.error : p.result ? "" : ": no result in the message (larger than 8 MB?)");
            return [{ topic: msg.topic, payload: out }, null];
        }
        const r = report(beam, p.result);
        kv.SetValue(LAST_KEY, JSON.stringify({ beam: beam, r: r }));
        panel.server = "✅ **Solved on the server:** " + beam.profile + ", L = " + beam.L + " m, q = " + beam.q + " kN/m. CPU " + fmtSeconds(p.cpuSeconds || 0) +
            "; the result of fem.Solve came in the message (" + p.result.freeDofs + " equations, solver " + p.result.solver + ").";
        Object.assign(panel, { result: r.table, x: r.x, w: r.w, mx: r.mx, m: r.m });
        return [{ topic: msg.topic, payload: out }, null];
    }
    if ("jobId" in p) {
        panel.server = "⏳ **Calculating on the server:** " + p.state + ", CPU " + fmtSeconds(p.cpuSeconds || 0);
        return [{ topic: msg.topic, payload: out }, null];
    }
    const pressed = (action) => !!p.action && p.action.name === action; // each button launches an Action node
    if (p.$slide !== SLIDE && !p.action) return null; // the sliders of another slide
    const beam = { L: Number(p.L || 8), profile: p.profile || "IPE 300", q: Number(p.q === undefined ? 10 : p.q) };
    if (pressed("solve_beam")) {
        kv.SetValue(NEXT_KEY, JSON.stringify(beam));
        panel.server = "🚀 **Sent to the FEM Runner node:** " + beam.profile + ", L = " + beam.L + " m, q = " + beam.q + " kN/m, type `solve`.";
        return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: { fem_runner_type: "solve", model: beamModel(beam.L, beam.profile, beam.q) } }];
    }
    const last = read(kv, LAST_KEY);
    panel.server = "📐 **" + beam.profile + ", L = " + beam.L + " m, q = " + beam.q + " kN/m.** Press **Calculate on the server**." +
        (last ? " The table is that of the last beam solved: " + last.beam.profile + ", L = " + last.beam.L + " m, q = " + last.beam.q + " kN/m." : "");
    if (last) Object.assign(panel, { result: last.r.table, x: last.r.x, w: last.r.w, mx: last.r.mx, m: last.r.m });
    else panel.result = "_No beam solved yet._";
    return [{ topic: msg.topic, payload: out }, null];
}
