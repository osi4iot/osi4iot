// ===== FEM solvers: the sliders of the parametric study (a View tab) =====
// With the study of the server in the slide (hall.js keeps its job in the twin's store), a slider only sends the values of
// the variables, femResultsParameters: the viewer interpolates between the analyses, without solving. Each person moves its
// own, Viewers too. Without a study it says so: the live analysis is of the Operate tab, for Editors.
const SLIDE = "hall";
const SERVER_KEY = "hall_job"; // the job whose study is in the slide, "" if none

function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== SLIDE || p.calc === 1 || p.live === 1) return null; // another slide, or a button
    const job = Go().KvStore().GetStringValue(SERVER_KEY) || "";
    const panel = (view, more) => {
        const out = Object.assign({ $slide: SLIDE }, more);
        out[SLIDE] = { view: view };
        return { topic: msg.topic, payload: out };
    };
    if (!job) {
        return panel("ℹ️ There is no study in the slide yet: an Editor has to press **Calculate on the server**.", {});
    }
    const w = Number(p.w || 0);
    const wind = w && p.dir === "front" ? { w_front: w } : w && p.dir === "side" ? { w_side: w } : {};
    return panel("📦 The study of the server (job `" + job + "`) is in the slide: the viewer interpolates between its analyses.",
        { femResultsParameters: Object.assign({ p_int: Number(p.p || 300) }, wind) });
}
