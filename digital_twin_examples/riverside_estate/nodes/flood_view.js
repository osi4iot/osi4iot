// ===== Riverside estate: the flood of the sliders (a View tab) =====
// Says what the simulator of the slide "site" has, to who moves it. Its button is of the Operate tab "Flood": this node
// calculates nothing, and a Viewer may move it too.
const SLIDE = "site";

function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== SLIDE || p.simulate === 1 || p.wind === 1) return null; // another slide, or a button
    const value = (name, usual) => Number(p[name] === undefined ? usual : p[name]);
    const out = { $slide: SLIDE };
    out[SLIDE] = { flood: "🌊 **Scenario:** a peak of " + value("peak", 400) + " m³/s in the ravine, " + value("duration", 6) + " h of flood and " +
        value("rain", 30) + " mm/h of rain over the estate. **Simulate the flood** calculates it (Editors)." };
    return { topic: msg.topic, payload: out };
}
