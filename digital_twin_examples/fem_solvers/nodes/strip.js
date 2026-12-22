// ===== FEM solvers: a reduced order model (fem_runner_type "reduced") =====
// An aluminium strip of 500 × 50 × 2 mm held at one end, with a load and a torque at the other: it bends by up to 70 %
// of its length and twists, a nonlinear analysis. The sliders are solved live here, one analysis at a time;
// "Calculate on the server" sends 25 analyses (5 loads × 5 torques) to the FEM Runner node (output 2), which has
// fem_runner make of them a reduced model: the few fields that, added up, give all of them, saved in the slide. Its end
// message brings the rom (payload.result), kept in the twin's store; from then on a slider only sends the coefficients
// of those fields, fem.ReducedCoefficients(rom, {k, T}), and the viewer adds them up, without solving.
// The outputs of the FEM Runner node come back here: accepted (payload.accepted), progress and end (payload.attempts).
const SLIDE = "strip";
const ROM_KEY = "strip_rom"; // the rom of the reduced model in the slide, "" if none
const L = 0.5, B = 0.05, T_ = 0.002, E = 70e9, NX = 24, NY = 4;
const KS = [0, 1.25, 2.5, 3.75, 5], TS = [0, 1.5, 3, 4.5, 6]; // the cases of the server

const fmtSeconds = (s) => (s < 10 ? s.toFixed(2) + " s" : s < 90 ? s.toFixed(1) + " s" : (s / 60).toFixed(1) + " min");

// the strip with the load k = P·L²/EI and the torque T (N·m) at its free end
function strip(k, T) {
    const P = (k * E * B * T_ * T_ * T_) / 12 / (L * L);
    const loads = [];
    for (let j = 0; j <= NY; j++) {
        const part = j === 0 || j === NY ? 0.5 / NY : 1 / NY; // of the end
        loads.push({ nodes: [j * (NX + 1) + NX], fz: -P * part, mx: T * part });
    }
    return {
        problem: "structural",
        mesh: { rect: { lx: L, ly: B, nx: NX, ny: NY, elemType: "SHELL3D" } },
        materials: { aluminium: { E: E, nu: 0 } }, // without Poisson effect: the elastica of a beam
        sections: { s: { t: T_ } },
        properties: [{ elements: "all", material: "aluminium", section: "s" }],
        supports: [{ nodes: "left", fix: "fixed" }],
        loads: loads,
        analysis: { type: "static", geometry: "nonlinear" },
    };
}

function cases() {
    const out = [];
    for (const k of KS) for (const T of TS) out.push({ parameters: { k: k, T: T }, model: strip(k, T) });
    return out;
}

function readRom(kv) {
    try {
        const v = kv.GetStringValue(ROM_KEY);
        return v ? JSON.parse(v) : null;
    } catch (e) {
        return null;
    }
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
            ? "🖥️ **Accepted by the server** (job `" + p.jobId + "`): " + KS.length * TS.length + " nonlinear analyses wait for a replica of fem_runner."
            : "❌ **Refused by the server:** " + p.error }) }, null];
    }
    if ("attempts" in p) {
        if (p.state !== "done") return [{ topic: msg.topic, payload: panel({ server: "❌ **The job " + p.state + "**" + (p.error ? ": " + p.error : "") }) }, null];
        const rom = p.result;
        if (!rom || !rom.states) return [{ topic: msg.topic, payload: panel({ server: "⚠️ **Done, but the message has no rom** (larger than 8 MB?)." }) }, null];
        if (p.savedToSlide) kv.SetValue(ROM_KEY, JSON.stringify(rom));
        return [{ topic: msg.topic, payload: panel({
            server: "✅ **The reduced model is in the slide:** CPU " + fmtSeconds(p.cpuSeconds || 0) + ", " + fmtSeconds(p.wallSeconds || 0) +
                (p.savedToSlide ? ". Move the sliders: only the coefficients of its fields are sent." : ". ⚠️ Not saved in the slide" + (p.saveError ? ": " + p.saveError : "") + "."),
            rom: romText(rom),
        }) }, null];
    }
    if ("jobId" in p) {
        return [{ topic: msg.topic, payload: panel({ server: "⏳ **Calculating on the server:** " + p.state +
            (p.total ? ", " + (p.done || 0) + " of " + p.total + " analyses" : "") + ", CPU " + fmtSeconds(p.cpuSeconds || 0) }) }, null];
    }
    if (p.$slide !== SLIDE) return null; // a message of another slide
    if (p.live === 1) kv.SetValue(ROM_KEY, ""); // back to the live analysis
    const k = Number(p.k === undefined ? 3.2 : p.k), T = Number(p.T === undefined ? 2.2 : p.T);
    const rom = readRom(kv);
    const out = panel({});
    let send = null;
    try {
        if (p.calc === 1) {
            send = { topic: msg.topic, payload: { fem_runner_type: "reduced", cases: cases() } };
            out[SLIDE].server = "🚀 **Sent to the FEM Runner node:** " + KS.length * TS.length + " cases, type `reduced`. Below, what the server says.";
        } else if (rom) {
            const begin = Date.now();
            out.femResultsModalValues = fem.ReducedCoefficients(rom, { k: k, T: T });
            out[SLIDE].server = "📦 **The reduced model of the server:** the coefficients of its " + rom.states.length + " fields in " +
                (Date.now() - begin) + " ms, without solving.";
            out[SLIDE].rom = romText(rom);
        } else {
            const begin = Date.now();
            const model = strip(k, T);
            out.femModelUpdate = fem.ViewerUpdate(model);
            out[SLIDE].server = "👁️ **Live analysis**, here in the pipeline (" + (Date.now() - begin) + " ms). Press **Calculate on the server** for the reduced model.";
            out[SLIDE].rom = "_No reduced model yet._";
        }
    } catch (err) {
        out[SLIDE].server = "❌ " + ((err && err.message) || String(err));
    }
    return [{ topic: msg.topic, payload: out }, send];
}

function romText(rom) {
    return "| | |\n|---|---|\n" +
        "| Fields kept | **" + rom.states.length + "** of " + KS.length * TS.length + " analyses |\n" +
        "| Error of the fields kept, worst case | " + (100 * rom.error).toFixed(3) + " % |\n" +
        "| Error of the interpolation, leaving out each case | " + (100 * rom.leaveOneOut).toFixed(2) + " % |";
}
