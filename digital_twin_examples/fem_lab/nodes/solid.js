// 3D SOLID · 4-node tetrahedra (TETRA4): the mesh by hand, face selectors (boundary), and the beam to compare
// In: the values of the simulator of the slide "solid". Out: what its panels draw (dtm2sim.solid.…).
// A cantilever of L × b × h fixed at x = 0, with the load F downwards spread over the face of the tip (x = L).
const NU = 0.3;

// THE MESH: a grid of nx × ny × nz cubes (prisms), each split into 6 tetrahedra that share its diagonal 0 → 7. All the
// cubes are split alike, so the faces of neighbouring cubes match (the same triangles).
// Each tetrahedron is the path 0 → a → b → 7 of one of the 6 ways of going through x, y, z.
const SIX = [[0, 1, 3, 7], [0, 1, 5, 7], [0, 2, 3, 7], [0, 2, 6, 7], [0, 4, 5, 7], [0, 4, 6, 7]];

function volume(a, b, c, d) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const w = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    return (u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0])) / 6;
}

function tetrahedronMesh(L, b, h, nx, ny, nz) {
    const nodes = [], elements = [];
    const id = (i, j, k) => (k * (ny + 1) + j) * (nx + 1) + i;
    for (let k = 0; k <= nz; k++)
        for (let j = 0; j <= ny; j++)
            for (let i = 0; i <= nx; i++) nodes.push([(L * i) / nx, (b * j) / ny, (h * k) / nz]);
    for (let k = 0; k < nz; k++)
        for (let j = 0; j < ny; j++)
            for (let i = 0; i < nx; i++) {
                // the 8 corners of the cube: bit 1 is x, bit 2 is y, bit 4 is z
                const v = [];
                for (let c = 0; c < 8; c++) v.push(id(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1)));
                for (const t of SIX) {
                    const e = t.map((c) => v[c]);
                    // go.fem asks for a positive volume: node 3 on the side from which 0 1 2 turn anticlockwise.
                    // Otherwise two nodes are swapped (reordering all four would not change the sign)
                    if (volume(nodes[e[0]], nodes[e[1]], nodes[e[2]], nodes[e[3]]) < 0) [e[2], e[3]] = [e[3], e[2]];
                    elements.push(e);
                }
            }
    return { elemType: "TETRA4", nodes: nodes, elements: elements };
}

// THE MODEL: the mesh + material (no section: a solid needs none), supports and loads with selectors
function modelOf(p, n) {
    const L = p.L, b = p.b / 100, h = p.h / 100, E = p.E * 1e9, F = p.F * 1000;
    // n cubes in the depth; in the width and along, those that leave them almost cubic, with a cap so that the mesh fits
    // in a message of the viewer (longer if the part is very slender)
    const nz = n;
    const ny = Math.min(2 * n, Math.max(1, Math.round((n * b) / h)));
    const nx = Math.min(40, Math.max(2, Math.round((n * L) / h)));
    return Object.assign(tetrahedronMesh(L, b, h, nx, ny, nz), {
        problem: "structural",
        materials: { steel: { E: E, nu: NU } },
        supports: [{ nodes: { x: 0 }, fix: "fixed" }], // the nodes of the plane x = 0 (a solid has no rotations)
        // boundary: the outer faces (of a single tetrahedron) with their three nodes at x = L. qz is force per m² of face.
        loads: [{ boundary: { x: L }, qz: -F / (b * h) }],
    });
}

// the mean deflection of the tip, from the nodes of the face x = L
function tipDeflection(model, r, L) {
    let sum = 0, count = 0;
    for (let i = 0; i < model.nodes.length; i++) {
        if (Math.abs(model.nodes[i][0] - L) < 1e-9) {
            sum += r.nodes.uz[i];
            count++;
        }
    }
    return sum / count;
}

// THE DEFLECTION OF THE BEAM at x: bending (Euler–Bernoulli) + shear (Timoshenko, κ = 5/6); SI units
function beamDeflection(x, L, b, h, E, F) {
    const I = (b * h * h * h) / 12, A = b * h, G = E / (2 * (1 + NU));
    return (F * x * x * (3 * L - x)) / (6 * E * I) + (F * x) / ((5 / 6) * G * A);
}

// THE CONVERGENCE, CACHED: the same cantilever with 1, 2… 6 elements in the depth, against the beam. The ratio does not
// depend on F nor on E (both deflections are proportional to F/E): it is calculated with F = 1 kN and E = 210 GPa and
// kept by L, b and h, so moving F, E or the elements does not repeat the six solutions. The variables outside
// calculate() last between messages (each Function node has several copies of the script, and each fills its own);
// the last 8 are kept.
const convergences = new Map();
function convergence(fem, p) {
    const key = JSON.stringify([p.L, p.b, p.h]);
    if (convergences.has(key)) {
        const value = convergences.get(key);
        convergences.delete(key); // the one used, at the end: the one that leaves is the one unused for longest
        convergences.set(key, value);
        return value;
    }
    const q = Object.assign({}, p, { E: 210, F: 1 });
    const beam = beamDeflection(q.L, q.L, q.b / 100, q.h / 100, 210e9, 1000);
    const value = { n: [], ratio: [] };
    for (let k = 1; k <= 6; k++) {
        const m = modelOf(q, k);
        value.n.push(k);
        value.ratio.push((100 * -tipDeflection(m, fem.Solve(m, { results: ["nodes.uz"] }), q.L)) / beam);
    }
    convergences.set(key, value);
    if (convergences.size > 8) convergences.delete(convergences.keys().next().value);
    return value;
}

function calculate(msg) {
    const p = msg.payload;
    // (each button of the slide launches an Action node: this one is of Save in 3D)
    const save = !!p.action && p.action.name === "save_solid";
    const { fem } = Go().All();
    const L = p.L, b = p.b / 100, h = p.h / 100, E = p.E * 1e9, F = p.F * 1000;
    const n = Math.round(p.n);
    const model = modelOf(p, n);
    const r = fem.Solve(model, { results: ["nodes.uz", "nodes.sxx", "summary"] }); // only what is read: it is faster

    // THE BEAM, to compare
    const I = (b * h * h * h) / 12;
    const beam = (x) => beamDeflection(x, L, b, h, E, F);
    const tip = -tipDeflection(model, r, L);

    // the deflection along the axis: the nodes of the centre line (the one closest to the centre of the section)
    const yc = model.nodes.reduce((m, q) => (Math.abs(q[1] - b / 2) < Math.abs(m - b / 2) ? q[1] : m), 0);
    const zc = model.nodes.reduce((m, q) => (Math.abs(q[2] - h / 2) < Math.abs(m - h / 2) ? q[2] : m), 0);
    const axis = [];
    for (let i = 0; i < model.nodes.length; i++) {
        const q = model.nodes[i];
        if (Math.abs(q[1] - yc) < 1e-9 && Math.abs(q[2] - zc) < 1e-9) axis.push([q[0], -r.nodes.uz[i] * 1000]);
    }
    axis.sort((u, v) => u[0] - v[0]);

    // σx in the middle section (far from the clamp, where the stresses of a solid shoot up): the largest of its nodes
    // against M·(h/2)/I
    const xm = model.nodes.reduce((m, q) => (Math.abs(q[0] - L / 2) < Math.abs(m - L / 2) ? q[0] : m), 0);
    let sx = 0;
    for (let i = 0; i < model.nodes.length; i++) {
        if (Math.abs(model.nodes[i][0] - xm) < 1e-9 && Math.abs(r.nodes.sxx[i]) > Math.abs(sx)) sx = r.nodes.sxx[i];
    }
    const sxBeam = (F * (L - xm) * (h / 2)) / I;

    const conv = convergence(fem, p);

    let saved = "Press *Save in 3D*";
    if (save) {
        try {
            const s = fem.SaveToSlide(fem.ToViewer(model), { slide: "solid" });
            saved = s.saved ? "✅ saved" : "⏳ " + s.reason;
        } catch (e) {
            saved = "❌ " + e.message;
        }
    }
    // THE LIVE 3D MODEL: only the outer faces of the tetrahedra, with their colours, change with each message
    let live = null;
    try {
        live = fem.ViewerUpdate(model);
    } catch (e) {
        saved = "⚠️ live 3D: " + e.message;
    }
    const xs = axis.map((v) => v[0]);
    return {
        topic: msg.topic,
        payload: {
            ...(live ? { femModelUpdate: live } : {}),
            solid: {
                x: xs,
                fem: axis.map((v) => v[1]),
                beam: xs.map((x) => beam(x) * 1000),
                deflection: tip * 1000,
                beamDeflection: beam(L) * 1000,
                bending: ((F * L * L * L) / (3 * E * I)) * 1000,
                error: beam(L) > 0 ? 100 * (tip / beam(L) - 1) : 0, // without load, nothing to compare
                sx: Math.abs(sx) / 1e6,
                sxBeam: sxBeam / 1e6,
                vonMises: r.summary.max.vonMises.value / 1e6,
                n: conv.n,
                ratio: conv.ratio,
                elements: model.elements.length,
                nodes: model.nodes.length,
                dof: 3 * model.nodes.length,
                ms: r.timeMs,
                equilibrium: r.summary.equilibriumError,
                saved: saved,
            },
        },
    };
}

function process(msg) {
    return calculate({ topic: msg.topic, payload: msg.payload });
}
