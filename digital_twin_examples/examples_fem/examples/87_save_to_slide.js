/*---
title: Save a model in a slide (fem.SaveToSlide)
category: Tools
shows: "fem.SaveToSlide: the design chosen with the sliders is saved in the slide with a button, for everyone and for later; beside fem.ViewerUpdate, which only shows it now"
benchmark: "equilibrium: the reactions balance the weight, the live load and the wind"
modelFromPipeline: true
simulator:
  storeys: {label: Storeys, units: "-", min: 1, max: 3, default: 2, step: 1}
  span: {label: Span, units: m, min: 4, max: 7, default: 5, step: 0.5}
  live: {label: Live load on the slabs, units: kN/m², min: 0, max: 10, default: 3, step: 0.5}
  wind: {label: Wind at each level, units: kN, min: 0, max: 100, default: 30, step: 5}
  save: {label: Save in the slide, button: true, effects: [changes], does: "Designs the building with the values given and saves it in the slide save_to_slide, for everyone."}
about: |
  The other slides only **show** what the sliders give. This one can also **save** it.

  ### Try it

  1. Change the storeys and the span and press **Calculate**. The building changes, but it is not saved.
  2. Reload the page (F5): the building of before is back.
  3. Choose a design and press **Save in the slide** (only the Editors can). *Results* says that it is saved.
  4. Reload the page: now your design is there, with its results, also for the other users.

  ### The code

  This is a whole Function node, after the Action nodes of the two buttons and before `Publish dtm2sim`:

  ```js
  function process(msg) {
      const p = msg.payload;
      const { fem } = Go().All();

      const model = { /* nodes, elements, loads… with the values of p */ };

      if (p.action.name === "save_my_slide") { // the button that saves
          const files = fem.ToViewer(model); // solves it: the 3D model and its results
          const r = fem.SaveToSlide(files, { slide: "my_slide" });
          // r = {saved: true, version} or {saved: false, reason, version}
      }

      // what is seen now, saved or not
      return { topic: msg.topic, payload: { $slide: "my_slide", femModelUpdate: fem.ViewerUpdate(model) } };
  }
  ```

  Each button of the simulator launches an **Action** node, with the values of the sliders. The one that saves asks for the
  role Editor, and `payload.action` has its name.

  ### Before using it in a slide of yours

  - The slide needs a **3D Model** panel where an Editor has marked *The pipeline can replace this 3D model* (settings of
    the panel, **Files**; the name of the slide is written there too). In this slide it is already marked.
  - Save when something is **decided** (a button, a new geometry), not with each message: a slide is saved up to 10 times in a
    row and then once a minute. Otherwise `saved` is false and `reason` is `"too soon"`, or `"unchanged"` if it is the same model.
  - Nobody has to load it: the viewers that show the slide do it by themselves.

  ### Which one to use

  | To… | Use | It stays |
  |---|---|---|
  | show a calculation to who asked for it | `fem.ViewerUpdate` in `femModelUpdate` | no |
  | keep a model for everyone, also a large one | `fem.SaveToSlide` | yes |
  | animate or combine results already saved, without solving | `femResultsModalValues` (slides 85 to 87) | no |

  The solution and the saving must fit in the time of a function, 5 s in all.
---*/
function example(p, fem) {
    const ns = p.storeys;
    const mesh = fem.Frame({ x: [p.span], y: [4], z: Array(ns).fill(3.2), slabs: { t: 0.2, cell: 3 } });
    const loads = loose([{ gravity: [0, 0, -9.81] }, { elements: "slabs", qz: -p.live * 1e3 }]);
    for (let s = 1; s <= ns; s++) loads.push({ nodes: "level" + s, fx: (p.wind * 1e3) / 4 });
    const model = {
        ...mesh,
        problem: "structural",
        materials: { concrete: "C30/37" },
        sections: { ...(mesh.sections || {}), column: { shape: { rect: [0.4, 0.4] } }, beam: { shape: { rect: [0.3, 0.5] } } },
        properties: [...(mesh.properties || []), { elements: "columns", section: "column" }, { elements: "beams", section: "beam" }],
        supports: [{ nodes: "base", fix: "fixed" }],
        loads: loads,
    };
    return {
        model: model,
        view: { diagrams: ["N", "My", "Mz"], fields: ["Axial_Force", "Bending_Moment_Y", "Bending_Moment_Z", "Shell_Mx'", "Shell_My'"] }, // (the results of a large model must fit in a message)
        report: (r) => ({
            rows: [
                { q: "Vertical reaction", v: r.summary.reactions.fz / 1000, unit: "kN", target: -r.summary.applied.fz / 1000, ref: "Σ loads (weight + live)", tol: 1e-6 },
                { q: "Horizontal reaction", v: -r.summary.reactions.fx / 1000, unit: "kN", target: p.wind * ns, ref: "Σ wind", tol: 1e-6 },
                { q: "Sway at the top", v: Math.max(...r.nodes.ux) * 1000, unit: "mm", ref: "h/500 = " + ((ns * 3.2) / 0.5).toFixed(1) + " mm" },
            ],
            text: p.save === 1 ? save(model, fem) : "👁️ **Only shown, not saved.** Reload the page and the last building saved comes back. To keep this one, press **Save in the slide**.",
        }),
    };
}

// what the button does: solves the model, saves it with its results in this slide, and says how it went
function save(model, fem) {
    const begin = Date.now();
    try {
        const files = fem.ToViewer(model); // {glb, results}: all the results
        const r = fem.SaveToSlide(files, { slide: SLIDE });
        if (r.saved) return "💾 **Saved in the slide** in " + (Date.now() - begin) + " ms (version `" + r.version + "`). Reload the page: it is still there.";
        if (r.reason === "unchanged") return "💾 **Already saved:** the slide has this same building (version `" + r.version + "`).";
        return "⏳ **Not saved, too soon:** after 10 times in a row, a slide is saved once a minute. Press the button again later.";
    } catch (e) { // without the permission of the panel, or without its storage
        return "❌ **Not saved:** " + (e.message || e);
    }
}
