// Shortcuts of the chat: short phrases, spoken or written, that the viewer does at once, without asking the AI agent
// ("siguiente", "pausa", "pantalla completa"…). Only the whole phrase is a shortcut (whatever its capitals, accents
// and punctuation): "pasa a la siguiente diapositiva, por favor" goes to the agent. They give the same commands as
// the agent's uiOpts (Utils/viewerCommands.ts), in Spanish or in English whatever the language of the chat.
import {
    sendAnimationCommand,
    sendViewerCommand,
    type AnimationCommand,
    type ViewerCommand,
} from "../Utils/viewerCommands";

export interface ChatShortcut {
    // what is done, as the chat says it
    label: string;
    viewer?: ViewerCommand;
    animation?: AnimationCommand;
    // the voice mode of the chat (its microphone): done by the chat, or by the background mode that opens it
    voice?: "on" | "off";
    // the window with the voice shortcuts (only in background mode, said after the wake word: wakeWord.ts; written in
    // the chat, "ayuda" is a question for the agent)
    help?: "open" | "close";
}

const plain = (text: string) =>
    text
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        // a courtesy before or after it
        .replace(/^(osi|por favor|please) /, "")
        .replace(/ (por favor|please)$/, "");

const NUMBER_WORDS: Record<string, number> = {
    uno: 1, una: 1, one: 1, dos: 2, two: 2, tres: 3, three: 3, cuatro: 4, four: 4, cinco: 5, five: 5, seis: 6,
    six: 6, siete: 7, seven: 7, ocho: 8, eight: 8, nueve: 9, nine: 9, diez: 10, ten: 10,
};
const NUMBER = `(\\d{1,3}|${Object.keys(NUMBER_WORDS).join("|")})`;
const numberOf = (word: string) => (/^\d+$/.test(word) ? Number(word) : NUMBER_WORDS[word]);

const SLIDE = "(diapositiva|transparencia|slide)";
const FRAME = "(paso|frame|step)";
const ANIMATION = "( (la|the) animacion| (the )?animation)?";
const SIMULATOR = "( (el|la|the))? (simulador|simulacion|simulator|simulation)";
const GO = "((ve|ir|vamos|pasa) (a|al)( la)? |go to( the)? )?";

const exact = (...words: string[]) => new RegExp(`^(${words.join("|")})$`);

const RULES: { pattern: RegExp; make: (m: RegExpExecArray) => ChatShortcut | null }[] = [
    // as the arrows of the viewer: the next frame of a canvas, past its last one the next slide
    { pattern: exact("siguiente", "adelante", "avanza", "next"), make: () => ({ label: "Next", viewer: { step: 1 } }) },
    { pattern: exact("anterior", "previo", "previa", "atras", "retrocede", "previous", "back"), make: () => ({ label: "Previous", viewer: { step: -1 } }) },
    {
        pattern: new RegExp(`^(${GO}(la )?(siguiente|proxima) ${SLIDE}|${GO}${SLIDE} siguiente|next slide)$`),
        make: () => ({ label: "Next slide", viewer: { goTo: { slide: "next" } } }),
    },
    {
        pattern: new RegExp(`^(${GO}(la )?${SLIDE} (anterior|previa)|previous slide)$`),
        make: () => ({ label: "Previous slide", viewer: { goTo: { slide: "previous" } } }),
    },
    {
        pattern: new RegExp(`^(${GO}(el )?(siguiente|proximo) ${FRAME}|${FRAME} siguiente|next (step|frame))$`),
        make: () => ({ label: "Next step", viewer: { goTo: { frame: "next" } } }),
    },
    {
        pattern: new RegExp(`^(${GO}(el )?${FRAME} (anterior|previo)|previous (step|frame))$`),
        make: () => ({ label: "Previous step", viewer: { goTo: { frame: "previous" } } }),
    },
    {
        pattern: new RegExp(`^${GO}(el )?(primer|first) ${FRAME}$`),
        make: () => ({ label: "First step", viewer: { goTo: { frame: "first" } } }),
    },
    {
        pattern: new RegExp(`^${GO}(el )?(ultimo|last) ${FRAME}$`),
        make: () => ({ label: "Last step", viewer: { goTo: { frame: "last" } } }),
    },
    {
        pattern: new RegExp(`^${GO}(la )?(primera|first)( ${SLIDE})?$`),
        make: () => ({ label: "First slide", viewer: { goTo: { slide: "first" } } }),
    },
    {
        pattern: new RegExp(`^${GO}(la )?(ultima|last)( ${SLIDE})?$`),
        make: () => ({ label: "Last slide", viewer: { goTo: { slide: "last" } } }),
    },
    {
        pattern: new RegExp(`^${GO}(la )?${SLIDE} (numero |number )?${NUMBER}$`),
        make: (m) => {
            const n = numberOf(m[m.length - 1]);
            return n ? { label: `Slide ${n}`, viewer: { goTo: { slide: n } } } : null;
        },
    },
    {
        pattern: new RegExp(`^${GO}(el )?${FRAME} (numero |number )?${NUMBER}$`),
        make: (m) => {
            const n = numberOf(m[m.length - 1]);
            return n ? { label: `Step ${n}`, viewer: { goTo: { frame: n } } } : null;
        },
    },
    {
        pattern: new RegExp(`^(reproduce|reproducir|reanuda|play|resume)${ANIMATION}$`),
        make: () => ({ label: "Play the animation", animation: { action: "play" } }),
    },
    {
        pattern: new RegExp(`^(pausa|pausar|pause)${ANIMATION}$`),
        make: () => ({ label: "Pause the animation", animation: { action: "pause" } }),
    },
    {
        pattern: new RegExp(`^(para|parar|deten|detener|stop)${ANIMATION}$`),
        make: () => ({ label: "Stop the animation", animation: { action: "stop" } }),
    },
    // full page (the panel fills the slide) is not full screen (it fills the screen)
    {
        pattern: exact("(en |a )?pagina completa", "(a )?toda la pagina", "maximiza", "maximizar", "full ?page", "maximi[sz]e"),
        make: () => ({ label: "Full page", viewer: { panel: { view: "maximized" } } }),
    },
    {
        pattern: exact("pantalla completa", "(en |a )?pantalla completa", "full ?screen"),
        make: () => ({ label: "Full screen", viewer: { panel: { view: "fullscreen" } } }),
    },
    {
        pattern: exact("vista normal", "normal view", "restaura", "restaurar", "restore", "sal de pantalla completa", "salir de pantalla completa", "exit full ?screen", "sal de pagina completa", "salir de pagina completa", "exit full ?page"),
        make: () => ({ label: "Normal view", viewer: { panel: { view: "normal" } } }),
    },
    // the voice mode of the chat: on, it listens after each answer until it is turned off
    {
        pattern: exact("(el )?modo (de )?escucha", "(activa|activar|enciende|encender) (el )?modo (de )?escucha", "(activa|activar) la escucha", "escuchame", "listening mode", "listen to me", "start listening"),
        make: () => ({ label: "Listening mode", voice: "on" }),
    },
    {
        pattern: exact("deja de escuchar", "(sal|salir) del modo (de )?escucha", "(desactiva|desactivar|apaga|apagar) (el )?modo (de )?escucha", "(desactiva|desactivar) la escucha", "stop listening", "exit listening mode"),
        make: () => ({ label: "Listening mode off", voice: "off" }),
    },
    {
        pattern: new RegExp(`^(inicia|iniciar|arranca|arrancar|empieza|start)${SIMULATOR}$`),
        make: () => ({ label: "Start the simulator", viewer: { simulatorRunning: true } }),
    },
    {
        pattern: new RegExp(`^(para|parar|deten|detener|stop)${SIMULATOR}$`),
        make: () => ({ label: "Stop the simulator", viewer: { simulatorRunning: false } }),
    },
];

// The shortcut a phrase is, or null (then it goes to the agent)
export const matchShortcut = (text: string): ChatShortcut | null => {
    const phrase = plain(text);
    if (!phrase || phrase.split(" ").length > 8) return null;
    for (const rule of RULES) {
        const m = rule.pattern.exec(phrase);
        if (m) return rule.make(m);
    }
    return null;
};

// Does it in the viewer
export const runShortcut = (shortcut: ChatShortcut) => {
    if (shortcut.viewer) sendViewerCommand(shortcut.viewer);
    if (shortcut.animation) sendAnimationCommand(shortcut.animation);
};

// The help of the settings of the chat: what each shortcut does and how it is said (a few ways of each; in Spanish or
// in English whatever the language of the chat). chatShortcuts.test.ts checks that every phrase is that shortcut.
export interface ShortcutHelp {
    // what it does, as the chat says it when it is done (the label of the shortcut)
    label: string;
    es: string[];
    en: string[];
}

export const SHORTCUT_HELP: ShortcutHelp[] = [
    { label: "Next", es: ["siguiente", "adelante", "avanza"], en: ["next"] },
    { label: "Previous", es: ["anterior", "previo", "atrás", "retrocede"], en: ["previous", "back"] },
    { label: "Next slide", es: ["siguiente diapositiva", "diapositiva siguiente"], en: ["next slide"] },
    { label: "Previous slide", es: ["diapositiva anterior", "diapositiva previa"], en: ["previous slide"] },
    { label: "Slide 3", es: ["diapositiva 3", "ve a la diapositiva tres"], en: ["slide 3", "go to slide three"] },
    { label: "First slide", es: ["primera", "primera diapositiva"], en: ["first slide"] },
    { label: "Last slide", es: ["última", "última diapositiva"], en: ["last slide"] },
    { label: "Next step", es: ["siguiente paso", "paso siguiente", "frame siguiente"], en: ["next step", "next frame"] },
    { label: "Previous step", es: ["paso anterior", "paso previo", "frame previo"], en: ["previous step", "previous frame"] },
    { label: "First step", es: ["primer paso", "primer frame"], en: ["first step", "first frame"] },
    { label: "Last step", es: ["último paso", "último frame"], en: ["last step", "last frame"] },
    { label: "Step 2", es: ["paso 2", "paso dos"], en: ["step 2", "frame two"] },
    { label: "Play the animation", es: ["reproduce", "reproduce la animación"], en: ["play", "play the animation"] },
    { label: "Pause the animation", es: ["pausa", "pausa la animación"], en: ["pause", "pause the animation"] },
    { label: "Stop the animation", es: ["para", "para la animación", "detén la animación"], en: ["stop", "stop the animation"] },
    { label: "Full page", es: ["página completa", "a toda la página", "maximiza"], en: ["full page", "maximize"] },
    { label: "Full screen", es: ["pantalla completa"], en: ["full screen"] },
    { label: "Normal view", es: ["vista normal", "restaura", "sal de pantalla completa"], en: ["normal view", "restore", "exit full screen"] },
    { label: "Listening mode", es: ["modo escucha", "activa el modo escucha", "escúchame"], en: ["listening mode", "listen to me"] },
    { label: "Listening mode off", es: ["deja de escuchar", "sal del modo escucha"], en: ["stop listening", "exit listening mode"] },
    { label: "Start the simulator", es: ["inicia el simulador", "arranca el simulador"], en: ["start the simulator"] },
    { label: "Stop the simulator", es: ["para el simulador", "detén el simulador"], en: ["stop the simulator"] },
];
