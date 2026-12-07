// Background mode of the chat: Vosk (voskListener.ts) listens in the browser, with a closed grammar, for the wake
// word ("asistente", "assistant"; also "oye asistente", "hey assistant"…) at the start of what is said, and for the
// shortcuts of the chat (chatShortcuts.ts) said after it. Only these phrases are recognized: anything else is "[unk]".
// Here the pure part: the phrases, the grammar given to Vosk, what a result of Vosk is and the list of the shortcuts
// that "asistente, ayuda" shows.
import { chatLanguageBase } from "./chatLanguages";
import { matchShortcut, type ChatShortcut } from "./chatShortcuts";

export type WakeLanguage = "es" | "en";

// The models of Vosk in the frontend image (public/vosk/models, fetch_vosk_models.sh): one per language
export const VOSK_MODELS: Record<WakeLanguage, string> = {
    es: "vosk-model-small-es-0.42",
    en: "vosk-model-small-en-us-0.15",
};

// The language Vosk listens in: the chat's (its first language in a bilingual chat); null, no background mode
export const wakeLanguageOf = (chatLanguage: string | undefined | null): WakeLanguage | null => {
    const base = chatLanguageBase(chatLanguage);
    return base === "es" || base === "en" ? base : null;
};

// The first one is the one shown; the others are still heard
export const WAKE_PHRASES: Record<WakeLanguage, string[]> = {
    es: ["asistente", "oye asistente", "ey asistente", "hey asistente"],
    en: ["assistant", "hey assistant", "hi assistant", "ok assistant"],
};

// the wake phrase shown to the user ("Asistente")
export const wakePhraseOf = (chatLanguage: string | undefined | null): string => {
    const phrase = WAKE_PHRASES[wakeLanguageOf(chatLanguage) ?? "en"][0];
    return phrase.charAt(0).toUpperCase() + phrase.slice(1);
};

const NUMBERS: Record<WakeLanguage, string[]> = {
    es: ["uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez"],
    en: ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"],
};

// The shortcuts Vosk knows, as they are said (every one of them is a shortcut of chatShortcuts.ts: wakeWord.test.ts)
export const SHORTCUT_PHRASES: Record<WakeLanguage, string[]> = {
    es: [
        "siguiente",
        "adelante",
        "avanza",
        "anterior",
        "previo",
        "atrás",
        "retrocede",
        "siguiente diapositiva",
        "diapositiva siguiente",
        "diapositiva anterior",
        "diapositiva previa",
        "siguiente paso",
        "paso siguiente",
        "paso anterior",
        "paso previo",
        "frame siguiente",
        "frame previo",
        "primer paso",
        "último paso",
        "primer frame",
        "último frame",
        "primera diapositiva",
        "última diapositiva",
        "primera",
        "última",
        ...NUMBERS.es.map((n) => `diapositiva ${n}`),
        ...NUMBERS.es.map((n) => `paso ${n}`),
        "reproduce",
        "reproduce la animación",
        "pausa",
        "pausa la animación",
        "para",
        "para la animación",
        "detén la animación",
        // ("maximiza" is not in the vocabulary of the Spanish model)
        "página completa",
        "pantalla completa",
        "vista normal",
        "restaura",
        "sal de pantalla completa",
        "sal de página completa",
        "modo escucha",
        "activa el modo escucha",
        "escúchame",
        "deja de escuchar",
        "sal del modo escucha",
        "inicia el simulador",
        "arranca el simulador",
        "para el simulador",
        "detén el simulador",
    ],
    en: [
        "next",
        "previous",
        "back",
        "next slide",
        "previous slide",
        "next step",
        "previous step",
        "next frame",
        "previous frame",
        "first step",
        "last step",
        "first frame",
        "last frame",
        "first slide",
        "last slide",
        ...NUMBERS.en.map((n) => `slide ${n}`),
        ...NUMBERS.en.map((n) => `step ${n}`),
        "play",
        "play the animation",
        "pause",
        "pause the animation",
        "stop",
        "stop the animation",
        "full page",
        "maximize",
        "full screen",
        "normal view",
        "restore",
        "exit full screen",
        "exit full page",
        "listening mode",
        "listen to me",
        "stop listening",
        "exit listening mode",
        "start the simulator",
        "stop the simulator",
    ],
};

// The shortcuts of the background mode only: the window with the list of the voice shortcuts, in the language they
// were said in ("asistente, ayuda"; "asistente, cerrar" closes it). Written in the chat they are not shortcuts: a
// question that is only "ayuda" goes to the agent.
export const HELP_PHRASES: Record<WakeLanguage, Record<string, "open" | "close">> = {
    es: { ayuda: "open", cerrar: "close", cierra: "close" },
    en: { help: "open", close: "close" },
};

const helpShortcut = (phrase: string, lang: WakeLanguage): ChatShortcut | null => {
    const help = HELP_PHRASES[lang][phrase];
    if (!help) return null;
    return { label: help === "open" ? "Voice shortcuts" : "Voice shortcuts closed", help };
};

// The grammar of the recognizer (a JSON list of phrases): the wake phrases, the shortcuts and "[unk]" for the rest
export const grammarOf = (lang: WakeLanguage): string =>
    JSON.stringify([...WAKE_PHRASES[lang], ...SHORTCUT_PHRASES[lang], ...Object.keys(HELP_PHRASES[lang]), "[unk]"]);

const plain = (text: string) =>
    text
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();

// What Vosk heard in an utterance:
// - wake: it began with a wake phrase (the words before it are dropped, they are noise)
// - shortcut: what came after it (or the whole of it, with afterWake) is a shortcut
// - question: something it does not know ("[unk]") came after the wake phrase: a question said in the same breath
export interface WakeResult {
    wake: boolean;
    shortcut: ChatShortcut | null;
    question: boolean;
    // the index of the word of the result where what follows the wake phrase starts (to cut its audio)
    restFrom: number;
}

// The wake word counts only at the start of what is said (Vosk ends an utterance at a pause): "como dice el
// asistente…", with words before it, is not a call.
const WAKE_BY_LENGTH = (lang: WakeLanguage) =>
    WAKE_PHRASES[lang].map((p) => plain(p).split(" ")).sort((a, b) => b.length - a.length);

export const parseWakeResult = (text: string, lang: WakeLanguage, afterWake = false): WakeResult => {
    const words = plain(text).split(" ").filter(Boolean);
    let restFrom = afterWake ? 0 : -1;
    if (!afterWake) {
        const wake = WAKE_BY_LENGTH(lang).find((wakeWords) => wakeWords.every((w, k) => words[k] === w));
        if (wake) restFrom = wake.length;
    }
    if (restFrom === -1) return { wake: false, shortcut: null, question: false, restFrom: -1 };
    const rest = words.slice(restFrom);
    const question = rest.includes("[unk]");
    const phrase = rest.join(" ");
    const shortcut = !question && phrase ? (helpShortcut(phrase, lang) ?? matchShortcut(phrase)) : null;
    return { wake: !afterWake, shortcut, question: question || (phrase !== "" && !shortcut), restFrom };
};

// The question the chat's speech to text heard after the wake phrase, without the end of the wake phrase it may have
// caught ("asistente, ¿cuál es…")
export const withoutWakePhrase = (text: string, lang: WakeLanguage): string => {
    const words = text.trim().split(/\s+/);
    const tail = plain(WAKE_PHRASES[lang][0]).split(" ").slice(-1)[0];
    let skip = 0;
    while (skip < words.length && skip < 3) {
        const w = plain(words[skip]).replace(/[^\p{L}]/gu, "");
        const isWake = WAKE_PHRASES[lang].some((p) => plain(p).split(" ").includes(w)) || w === tail;
        if (!isWake) break;
        skip++;
    }
    const rest = words.slice(skip).join(" ").replace(/^[,.;:\s]+/, "");
    return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : "";
};

// The voice shortcuts of a language, as the window of "asistente, ayuda" lists them: what each does (its label) and
// the phrases Vosk knows for it, in the order of SHORTCUT_PHRASES. The numbered ones go in one entry ("Slide N":
// "diapositiva uno … diapositiva diez").
export interface VoiceShortcut {
    label: string;
    phrases: string[];
}

export const voiceShortcutsOf = (lang: WakeLanguage): VoiceShortcut[] => {
    const out: VoiceShortcut[] = [];
    const byLabel = new Map<string, VoiceShortcut>();
    for (const phrase of SHORTCUT_PHRASES[lang]) {
        const shortcut = matchShortcut(phrase);
        if (!shortcut) continue;
        const label = shortcut.label.replace(/ \d+$/, " N");
        let entry = byLabel.get(label);
        if (!entry) {
            entry = { label, phrases: [] };
            byLabel.set(label, entry);
            out.push(entry);
        }
        entry.phrases.push(phrase);
    }
    for (const entry of out) {
        if (entry.label.endsWith(" N") && entry.phrases.length > 2) {
            entry.phrases = [`${entry.phrases[0]} … ${entry.phrases[entry.phrases.length - 1]}`];
        }
    }
    const help = Object.entries(HELP_PHRASES[lang]);
    out.push({ label: "Voice shortcuts", phrases: help.filter(([, h]) => h === "open").map(([p]) => p) });
    out.push({ label: "Voice shortcuts closed", phrases: help.filter(([, h]) => h === "close").map(([p]) => p) });
    return out;
};
