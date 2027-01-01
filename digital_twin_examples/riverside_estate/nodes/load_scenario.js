// ===== Riverside estate: the warehouse under the wind of OpenFOAM =====
// The simulator of the slide "loads" sends here its values (sim2dtm): a wind at 10 m (speed, where it comes from and a
// gust factor) and two buttons. "Load the warehouse" takes the mean pressures; "Play the pressures" those along the time, around
// the strongest instant, which only the transient calculation has (payload.windLoad.evolution). This node sends to the FEM Runner node "the warehouse under
// OpenFOAM" (output 2) a model of the warehouse, a skin of shells of 20 × 42 m, 8 m to the eaves and 10 m to the ridge
// (x to the east, y to the north, its corner at the south-west; open to the ground) and the wind in payload.windLoad:
// the node places the skin among the
// pressures that OpenFOAM calculated on the walls and roof of the warehouse (the FEM Runner node of type cfd_wind keeps
// them, cfdLoadBuildings = Warehouse) and loads each of its elements with q · (Cp − Cp inside). What it calculates is kept in the
// tab FEM Models (warehouse_openfoam), with those loads. The texts go to dtm2sim (output 1).
const SLIDE = "loads";
const SPAN = 20, LENGTH = 42, EAVES = 8, RIDGE = 10; // m: as the GeoJSON of the warehouse in the node of type cfd_wind
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg) => COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8];

// the walls and the gabled roof as a skin of concrete 25 cm thick, fixed at the ground: a sketch to see where the wind
// pushes and pulls, not a design of the warehouse. Its triangles of about 1.5 m, the nodes shared along the edges.
function skin() {
    const nodes = [], elements = [], index = {}, groups = {};
    const roof = (x) => EAVES + (RIDGE - EAVES) * (1 - Math.abs(x - SPAN / 2) / (SPAN / 2));
    const at = (p) => {
        const key = p.map((c) => c.toFixed(3)).join(",");
        if (!(key in index)) {
            index[key] = nodes.length;
            nodes.push(p);
        }
        return index[key];
    };
    // a patch of nu × nv quads, each two triangles, through point(u, v) with u, v from 0 to 1, in a group
    const patch = (group, nu, nv, point) => {
        const first = elements.length;
        for (let i = 0; i < nu; i++) {
            for (let j = 0; j < nv; j++) {
                const a = at(point(i / nu, j / nv)), b = at(point((i + 1) / nu, j / nv));
                const c = at(point((i + 1) / nu, (j + 1) / nv)), d = at(point(i / nu, (j + 1) / nv));
                elements.push([a, b, c], [a, c, d]);
            }
        }
        const made = (groups[group] = groups[group] || { elements: [] }).elements;
        for (let e = first; e < elements.length; e++) made.push(e);
    };
    const nx = 14, ny = 28, nz = 6; // across, along, up the walls
    for (const y of [0, LENGTH]) patch("walls", nx, nz, (u, v) => [u * SPAN, y, v * roof(u * SPAN)]); // the gables
    for (const x of [0, SPAN]) patch("walls", ny, nz, (u, v) => [x, u * LENGTH, v * EAVES]); // the long walls
    patch("roof", nx, ny, (u, v) => [u * SPAN, v * LENGTH, roof(u * SPAN)]); // the two slopes (the ridge at u = ½)
    return {
        problem: "structural",
        elemType: "SHELL3D",
        nodes: nodes,
        elements: elements,
        groups: groups,
        materials: { concrete: { E: 3e10, nu: 0.2, rho: 2500 } },
        sections: { skin: { t: 0.25 } },
        properties: [{ elements: "all", material: "concrete", section: "skin" }],
        supports: [{ nodes: { z: 0 }, fix: "fixed" }],
        loads: [],
    };
}

function process(msg) {
    const p = msg.payload || {};
    const pressed = (action) => !!p.action && p.action.name === action; // each button launches an Action node
    const speed = Number(p.speed === undefined ? 25 : p.speed);
    const direction = Number(p.direction === undefined ? 270 : p.direction);
    const gust = Number(p.gust === undefined ? 1.5 : p.gust);
    const out = {};
    const panel = {};
    out[SLIDE] = panel;
    const wind = speed + " m/s at 10 m from the " + compass(direction) + " (" + direction + "°), gusts × " + gust;
    if (pressed("load_warehouse")) {
        panel.state = "🚀 **Sent:** " + wind + ".";
        return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: { model: skin(), windLoad: { speed: speed, direction: direction, gust: gust } } }];
    }
    if (pressed("play_pressures")) {
        // the speed is the mean one: the pressures have the gusts
        panel.state = "🚀 **Sent:** 10 s of the pressures with " + speed + " m/s at 10 m from the " + compass(direction) + " (" + direction + "°).";
        return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: { model: skin(),
            windLoad: { speed: speed, direction: direction, evolution: { seconds: 10, frames: 60 } } } }];
    }
    return null;
}
