// ===== Examples_FEM: the node of the View tab of an example that says itself what its sliders do (viewOf) =====
// Nothing is solved: a View tab cannot. Each person moves its own sliders.
function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== SLIDE) return null; // a message of another slide
    const now = loose(viewOf(p));
    const out = {};
    out.$slide = SLIDE;
    out[SLIDE] = { status: now.status };
    Object.assign(out, now.message);
    return { topic: msg.topic, payload: out };
}
