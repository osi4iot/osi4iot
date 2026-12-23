// ===== Riverside estate: the warehouse under the wind of OpenFOAM =====
// The simulator of the slide "loads" sends here its values (sim2dtm): a wind at 10 m (speed, where it comes from and a
// gust factor) and the button "Load the warehouse". This node sends to the FEM Runner node "the warehouse under
// OpenFOAM" (output 2) a model of the warehouse, a box of shells of 20 × 42 × 9 m (x to the east, y to the north, its
// corner at the south-west; open to the ground) and the wind in payload.windLoad: the node places the box among the
// pressures that OpenFOAM calculated on the walls and roof of the warehouse (the FEM Runner node of type cfd_wind keeps
// them, cfdLoadBuildings = Warehouse) and loads each of its elements with q · (Cp − Cp inside). The texts go to
// dtm2sim (output 1).
const SLIDE = "loads";
const SPAN = 20, LENGTH = 42, HEIGHT = 9; // m: as the GeoJSON of the warehouse in the node of type cfd_wind
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg) => COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8];

// the walls and roof as a skin of concrete 25 cm thick, fixed at the ground: a sketch to see where the wind pushes and
// pulls, not a design of the warehouse
function box() {
    return {
        problem: "structural",
        mesh: { box: { lx: SPAN, ly: LENGTH, lz: HEIGHT, cell: 1.5, faces: ["top", "front", "back", "left", "right"] } },
        materials: { concrete: { E: 3e10, nu: 0.2, rho: 2500 } },
        sections: { skin: { t: 0.25 } },
        properties: [{ elements: "all", material: "concrete", section: "skin" }],
        supports: [{ nodes: { z: 0 }, fix: "fixed" }],
        loads: [],
    };
}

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
    if (p.load === 1) {
        panel.state = "🚀 **Sent:** " + wind + ".";
        return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: { model: box(), windLoad: { speed: speed, direction: direction, gust: gust } } }];
    }
    panel.state = "💨 **Scenario:** " + wind + ". Press **Load the warehouse**.";
    return [{ topic: msg.topic, payload: out }, null];
}
