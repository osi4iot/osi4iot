// ===== Motion of the simulator (four times a second, for 10 minutes after the last change) =====
// Moves the scene with the weather of the simulator, for who moves it: the scenario is in the memory of the tab, which is of
// each person. eventTriggerTopicType sim2dtm: the viewers with the simulator on follow only these messages, the others only
// those of "Motion". Output 2 stops the node "Again and again".
function process(msg) {
    const now = Date.now() / 1000;
    const scenario = readJson(Go().TabStore(), SCENARIO_KEY);
    if (!scenario || now - scenario.at > 600) {
        return [{ topic: msg.topic, payload: { $slide: "turbine", turbine: { simulated: "" } } }, { topic: msg.topic, payload: { reset: true } }];
    }
    const q = stateAt(scenario.r, now);
    const out = Object.assign(scene(scenario.r, q), {
        turbine: { simulated: table("Simulated", column(scenario.r, q)) }, eventTriggerTopicType: "sim2dtm",
    });
    return [{ topic: msg.topic, payload: out }, null];
}
