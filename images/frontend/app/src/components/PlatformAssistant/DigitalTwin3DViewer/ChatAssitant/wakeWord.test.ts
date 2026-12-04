import { describe, expect, it } from "vitest";
import { matchShortcut } from "./chatShortcuts";
import { grammarOf, parseWakeResult, SHORTCUT_PHRASES, WAKE_PHRASES, wakeLanguageOf, wakePhraseOf, withoutWakePhrase } from "./wakeWord";

describe("background mode: what Vosk hears", () => {
    it("every phrase of its grammar is a shortcut of the chat", () => {
        for (const lang of ["es", "en"] as const) {
            for (const phrase of SHORTCUT_PHRASES[lang]) expect(matchShortcut(phrase), `${lang}: ${phrase}`).not.toBeNull();
        }
    });

    it("the grammar has the wake phrases, the shortcuts and [unk]", () => {
        const grammar = JSON.parse(grammarOf("es")) as string[];
        expect(grammar).toEqual(expect.arrayContaining(["oye asistente", "ey asistente", "siguiente", "diapositiva tres", "[unk]"]));
        expect(JSON.parse(grammarOf("en"))).toEqual(expect.arrayContaining(["hey assistant", "next slide", "[unk]"]));
    });

    it("the wake phrase and a shortcut in the same breath: the shortcut", () => {
        const r = parseWakeResult("oye asistente siguiente", "es");
        expect(r).toMatchObject({ wake: true, question: false, restFrom: 2 });
        expect(r.shortcut?.viewer).toEqual({ step: 1 });
        expect(parseWakeResult("hey assistant slide three", "en").shortcut?.viewer).toEqual({ goTo: { slide: 3 } });
        expect(parseWakeResult("[unk] ey asistente pantalla completa", "es")).toMatchObject({ wake: true, restFrom: 3 });
    });

    it("the wake phrase alone, or followed by a question", () => {
        expect(parseWakeResult("oye asistente", "es")).toEqual({ wake: true, shortcut: null, question: false, restFrom: 2 });
        expect(parseWakeResult("oye asistente [unk] [unk]", "es")).toMatchObject({ wake: true, shortcut: null, question: true });
        // a shortcut and then something else is a question
        expect(parseWakeResult("oye asistente siguiente [unk]", "es")).toMatchObject({ shortcut: null, question: true });
    });

    it("the wake phrase and the listening mode, or a first or last step", () => {
        expect(parseWakeResult("oye asistente modo escucha", "es").shortcut?.voice).toBe("on");
        expect(parseWakeResult("hey assistant listening mode", "en").shortcut?.voice).toBe("on");
        expect(parseWakeResult("deja de escuchar", "es", true).shortcut?.voice).toBe("off");
        expect(parseWakeResult("oye asistente último paso", "es").shortcut?.viewer).toEqual({ goTo: { frame: "last" } });
        expect(JSON.parse(grammarOf("es"))).toEqual(expect.arrayContaining(["modo escucha", "deja de escuchar", "primer paso", "diapositiva previa"]));
    });

    it("without the wake phrase nothing is done", () => {
        expect(parseWakeResult("siguiente", "es").wake).toBe(false);
        expect(parseWakeResult("[unk] asistente", "es").wake).toBe(false);
        expect(parseWakeResult("hey assistant", "es").wake).toBe(false);
    });

    it("after the wake phrase (the chat waiting for the question) a shortcut alone", () => {
        expect(parseWakeResult("pausa", "es", true).shortcut?.animation).toEqual({ action: "pause" });
        expect(parseWakeResult("[unk]", "es", true)).toMatchObject({ wake: false, shortcut: null, question: true });
    });

    it("the question heard by the chat loses the end of the wake phrase", () => {
        expect(withoutWakePhrase("asistente, ¿cuál es la flecha?", "es")).toBe("¿cuál es la flecha?");
        expect(withoutWakePhrase("Oye asistente cuál es la flecha", "es")).toBe("Cuál es la flecha");
        expect(withoutWakePhrase("Assistant what is the load", "en")).toBe("What is the load");
        expect(withoutWakePhrase("Asistente", "es")).toBe("");
        expect(withoutWakePhrase("¿Para qué sirve?", "es")).toBe("¿Para qué sirve?");
    });

    it("listens in Spanish or English, the chat's language", () => {
        expect(wakeLanguageOf("es-ES")).toBe("es");
        expect(wakeLanguageOf("en-US")).toBe("en");
        expect(wakeLanguageOf("fr-FR")).toBeNull();
        expect(wakePhraseOf("es-ES")).toBe("Oye asistente");
        expect(wakePhraseOf("en-GB")).toBe("Hey assistant");
        expect(WAKE_PHRASES.es).toContain("ey asistente");
    });
});
