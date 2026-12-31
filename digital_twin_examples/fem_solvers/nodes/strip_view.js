// ===== FEM solvers: the sliders of the reduced model (a View tab) =====
// With the reduced model of the server in the slide (strip.js keeps its rom in the twin's store), a slider only sends the
// coefficients of its fields, fem.ReducedCoefficients(rom, {k, T}), and the viewer adds them up, without solving. Each
// person moves its own, Viewers too. Without a rom it says so: the live analysis is of the Operate tab, for Editors.
const SLIDE = "strip";
const ROM_KEY = "strip_rom"; // the rom of the reduced model in the slide, "" if none

function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== SLIDE || p.calc === 1 || p.live === 1) return null; // another slide, or a button
    const { fem, kvStore } = Go().All();
    const kept = kvStore.GetStringValue(ROM_KEY);
    const panel = (view, more) => {
        const out = Object.assign({ $slide: SLIDE }, more);
        out[SLIDE] = { view: view };
        return { topic: msg.topic, payload: out };
    };
    if (!kept) {
        return panel("ℹ️ There is no reduced model in the slide yet: an Editor has to press **Calculate on the server**.", {});
    }
    const rom = JSON.parse(kept), begin = Date.now();
    const values = fem.ReducedCoefficients(rom, { k: Number(p.k === undefined ? 3.2 : p.k), T: Number(p.T === undefined ? 2.2 : p.T) });
    return panel("📦 **The reduced model of the server:** the coefficients of its " + rom.states.length + " fields in " + (Date.now() - begin) +
        " ms, without solving.", { femResultsModalValues: values });
}
