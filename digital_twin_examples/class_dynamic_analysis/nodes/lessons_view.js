// The simulators of the frames whose lesson is a formula or go.fem's response of one degree of freedom, which a View tab may
// use: each frame its lesson, and each person its own. build.py puts before it the functions of lessons_node.js that it uses.
// The other frames have a button (lessons_node.js, in the tab Calculate).
function compute(msg) {
    usePlatform();
    const p = msg.payload || {};
    const lesson = FRAMES[scopeFrame(p)];
    let out;
    if (lesson === "sdof") out = lessonSdof(p);
    else if (lesson === "free") out = lessonFree(p);
    else if (lesson === "damped") out = lessonDamped(p);
    else if (lesson === "harmonic") out = lessonHarmonic(p);
    else if (lesson === "newmark") out = lessonNewmark(p);
    else return null;
    msg.payload = out;
    return msg;
}

// The output is always a new message: the input message is shared with the other nodes wired to the
// same output, so it must not be changed (they would see this node's payload).
function process(msg) {
    return compute({ topic: msg.topic, payload: msg.payload });
}
