// ===== Riverside estate: the winds of the sliders (a View tab) =====
// Says what the simulators of the slides "buildings", "loads" and "yard" have, to who moves them. Their buttons are of the
// Operate tabs: this node calculates nothing, and a Viewer may move them too.
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg) => COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
// of each slide: the field of its text, its usual speed (m/s), its buttons and what they do
const SLIDES = {
    buildings: { field: "cfd", speed: 12, buttons: ["calculate", "transient", "forecast", "comfort"],
        next: "**Calculate this wind** calculates it, and **Calculate the forecast** the next hours (Editors)." },
    loads: { field: "state", speed: 25, gust: 1.5, buttons: ["load", "play"],
        next: "**Load the warehouse** applies it, and **Play the pressures** after a transient calculation (Editors)." },
    yard: { field: "state", speed: 25, gust: 1.5, buttons: ["load"], next: "**Load the yard** applies it (Editors)." },
};

function process(msg) {
    const p = msg.payload || {};
    const slide = SLIDES[p.$slide];
    if (!slide || slide.buttons.some((button) => p[button] === 1)) return null; // another slide, or a button
    const speed = Number(p.speed === undefined ? slide.speed : p.speed);
    const direction = Number(p.direction === undefined ? 270 : p.direction);
    const gust = slide.gust ? ", gusts × " + Number(p.gust === undefined ? slide.gust : p.gust) : "";
    const fields = {};
    fields[slide.field] = "💨 **Scenario:** " + speed + " m/s at 10 m from the " + compass(direction) + " (" + direction + "°)" + gust + ". " + slide.next;
    const out = { $slide: p.$slide };
    out[p.$slide] = fields;
    return { topic: msg.topic, payload: out };
}
