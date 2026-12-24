// ===== Riverside estate: the yard under the wind of OpenFOAM =====
// The simulator of the slide "yard" sends here its values (sim2dtm): a wind at 10 m (speed, where it comes from and a
// gust factor) and the button "Load the yard". The 3D scene of the slide has two steel tanks and a canopy on four
// columns; the FEM Runner node of type cfd_wind places that scene east of the warehouse (cfdScenes) and keeps the
// pressures on the tanks and the canopy (cfdLoadBuildings = scene:yard). This node idealises the scene as a structure
// (fem.FromScene: the tanks shells on their skin, the canopy a shell, the columns bars; fixed where they stand on the
// ground, the node set "base") and sends it with the wind to the FEM Runner node
// "the yard under OpenFOAM" (output 2), placed as the scene (cfdLoadScene = yard): each tank takes the pressures of its
// own surface at its height, the canopy those of its two sides. The texts go to dtm2sim (output 1).
const SLIDE = "yard";
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg) => COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
// the scene draws the tanks by their skin (fem_role surface) and a deck 1.5 m deep (the canopy, fem_role shell): the
// thickness of their shells, concrete walls of 25 cm and a steel deck of 12 mm
const OPTIONS = {
    thicknesses: { "Tank A": 0.25, "Tank B": 0.25, Canopy: 0.012 },
    materials: { Steel: "S275", Concrete: "HA-30" },
    shellSize: 1,
};

function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== SLIDE) return null; // the simulator of another slide
    const speed = Number(p.speed === undefined ? 25 : p.speed);
    const direction = Number(p.direction === undefined ? 270 : p.direction);
    const gust = Number(p.gust === undefined ? 1.5 : p.gust);
    const out = {};
    const panel = {};
    out[SLIDE] = panel;
    const wind = speed + " m/s at 10 m from the " + compass(direction) + " (" + direction + "°), gusts × " + gust;
    if (p.load !== 1) {
        panel.state = "💨 **Scenario:** " + wind + ". Press **Load the yard**.";
        return [{ topic: msg.topic, payload: out }, null];
    }
    const { fem } = Go().All();
    let structure;
    try {
        structure = fem.FromScene({ slide: SLIDE }, OPTIONS);
    } catch (e) {
        panel.state = "❌ The scene of the yard is not a structure: " + e.message;
        return [{ topic: msg.topic, payload: out }, null];
    }
    const missing = (structure.report && structure.report.missing) || [];
    if (missing.length > 0) {
        panel.state = "❌ The structure of the yard misses " + missing.join(", ") + ".";
        return [{ topic: msg.topic, payload: out }, null];
    }
    const model = structure.model;
    model.supports = [{ nodes: "base", fix: "fixed" }];
    model.loads = [];
    panel.state = "🚀 **Sent:** " + wind + ".";
    return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: { model: model, windLoad: { speed: speed, direction: direction, gust: gust } } }];
}
