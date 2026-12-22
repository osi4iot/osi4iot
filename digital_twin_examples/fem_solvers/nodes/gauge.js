// ===== FEM solvers: the FEM JSON in the node (FEM Runner, Model "FEM JSON in the node") =====
// A steel cantilever of an IPE profile with a load at its tip. In a real twin its values would come from a device
// (dev2pdb_1…): here this node plays the device. It turns the sliders into the message a load cell would send, with
// nested fields, an array and a key with a dot, and passes it on (output 2) to a FEM Runner node whose model is written
// in the node, in its FEM JSON tab:
//   "L": "{{sim2dtm/beam/span.m|3}}"          a JSON Pointer: the key "span.m" has a dot
//   "profile": "IPE {{sim2dtm.beam.profile|300}}"   inside a text: written in it
//   "fz": {{sim2dtm.loads.0.fz|-10000}}       the first item of the array loads
// The FEM Runner node sends the model with the last values at most every 2 s, and only when one of them changes: seq,
// which changes with every message, is not in the FEM JSON, so a message that only changes it sends nothing.
const SLIDE = "cantilever";
const SEQ_KEY = "cantilever_seq";

function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== SLIDE) return null; // a message of another slide
    const kv = Go().KvStore();
    const seq = Number(kv.GetStringValue(SEQ_KEY) || "0") + 1;
    kv.SetValue(SEQ_KEY, String(seq));
    const angle = (Number(p.angle || 0) * Math.PI) / 180;
    const F = Number(p.F === undefined ? 10 : p.F) * 1000;
    // the message of the device: as a load cell would send it
    const reading = {
        $slide: SLIDE,
        device: { id: "LC-01", seq: seq },
        beam: { "span.m": Number(p.span || 3), profile: String(p.profile || "IPE 300").replace("IPE ", "") },
        loads: [{ at: "tip", fy: Math.round(F * Math.sin(angle)), fz: -Math.round(F * Math.cos(angle)) }],
    };
    const out = { $slide: SLIDE };
    out[SLIDE] = {
        reading: "The message of the device, which the FEM Runner node reads:\n\n```json\n" + JSON.stringify(reading, null, 2) + "\n```",
    };
    return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: reading }];
}
