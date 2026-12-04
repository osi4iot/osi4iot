import { describe, expect, it } from "vitest";
import { matchShortcut, SHORTCUT_HELP } from "./chatShortcuts";

describe("shortcuts of the chat", () => {
    it("are the whole phrase, whatever its capitals, accents and punctuation, in Spanish or English", () => {
        expect(matchShortcut("Siguiente.")?.viewer).toEqual({ step: 1 });
        expect(matchShortcut("next, please")?.viewer).toEqual({ step: 1 });
        expect(matchShortcut("Atrás")?.viewer).toEqual({ step: -1 });
        expect(matchShortcut("siguiente diapositiva")?.viewer).toEqual({ goTo: { slide: "next" } });
        expect(matchShortcut("Ve a la diapositiva anterior")?.viewer).toEqual({ goTo: { slide: "previous" } });
        expect(matchShortcut("siguiente paso")?.viewer).toEqual({ goTo: { frame: "next" } });
        expect(matchShortcut("Última")?.viewer).toEqual({ goTo: { slide: "last" } });
        expect(matchShortcut("first slide")?.viewer).toEqual({ goTo: { slide: "first" } });
    });

    it("go to the first or last step, and back with previo / previa", () => {
        expect(matchShortcut("Primer paso")).toEqual({ label: "First step", viewer: { goTo: { frame: "first" } } });
        expect(matchShortcut("ve al último frame")?.viewer).toEqual({ goTo: { frame: "last" } });
        expect(matchShortcut("last step")?.viewer).toEqual({ goTo: { frame: "last" } });
        expect(matchShortcut("first frame")?.viewer).toEqual({ goTo: { frame: "first" } });
        // "primera" / "última" alone are still slides
        expect(matchShortcut("primera")?.viewer).toEqual({ goTo: { slide: "first" } });
        expect(matchShortcut("Diapositiva previa")?.viewer).toEqual({ goTo: { slide: "previous" } });
        expect(matchShortcut("ve a la diapositiva previa")?.viewer).toEqual({ goTo: { slide: "previous" } });
        expect(matchShortcut("frame previo")?.viewer).toEqual({ goTo: { frame: "previous" } });
        expect(matchShortcut("el paso previo")?.viewer).toEqual({ goTo: { frame: "previous" } });
        expect(matchShortcut("previo")?.viewer).toEqual({ step: -1 });
    });

    it("turn the voice mode of the chat on and off", () => {
        for (const on of ["modo escucha", "Activa el modo de escucha", "Escúchame", "listening mode", "listen to me"]) {
            expect(matchShortcut(on), on).toEqual({ label: "Listening mode", voice: "on" });
        }
        for (const off of ["Deja de escuchar", "sal del modo escucha", "apaga el modo escucha", "stop listening", "exit listening mode"]) {
            expect(matchShortcut(off), off).toEqual({ label: "Listening mode off", voice: "off" });
        }
    });

    it("go to a slide or a step by its number, in figures or words", () => {
        expect(matchShortcut("diapositiva 3")).toEqual({ label: "Slide 3", viewer: { goTo: { slide: 3 } } });
        expect(matchShortcut("Ve a la diapositiva tres")?.viewer).toEqual({ goTo: { slide: 3 } });
        expect(matchShortcut("go to slide 12")?.viewer).toEqual({ goTo: { slide: 12 } });
        expect(matchShortcut("paso dos")?.viewer).toEqual({ goTo: { frame: 2 } });
        expect(matchShortcut("step 4")?.viewer).toEqual({ goTo: { frame: 4 } });
    });

    it("play, pause or stop the animation, and start or stop the simulator", () => {
        expect(matchShortcut("Reproduce")?.animation).toEqual({ action: "play" });
        expect(matchShortcut("reproduce la animación")?.animation).toEqual({ action: "play" });
        expect(matchShortcut("Pausa")?.animation).toEqual({ action: "pause" });
        expect(matchShortcut("stop the animation")?.animation).toEqual({ action: "stop" });
        expect(matchShortcut("Para")?.animation).toEqual({ action: "stop" });
        expect(matchShortcut("Inicia el simulador")?.viewer).toEqual({ simulatorRunning: true });
        expect(matchShortcut("para la simulación")?.viewer).toEqual({ simulatorRunning: false });
        expect(matchShortcut("stop the simulator")?.viewer).toEqual({ simulatorRunning: false });
    });

    it("put the panel or the slide in full screen, or back to normal", () => {
        expect(matchShortcut("Pantalla completa")?.viewer).toEqual({ panel: { view: "fullscreen" } });
        expect(matchShortcut("full screen")?.viewer).toEqual({ panel: { view: "fullscreen" } });
        expect(matchShortcut("Vista normal")?.viewer).toEqual({ panel: { view: "normal" } });
        expect(matchShortcut("exit fullscreen")?.viewer).toEqual({ panel: { view: "normal" } });
    });

    it("full page (the panel fills the slide) is not full screen", () => {
        expect(matchShortcut("Página completa")).toEqual({ label: "Full page", viewer: { panel: { view: "maximized" } } });
        expect(matchShortcut("a toda la página")?.viewer).toEqual({ panel: { view: "maximized" } });
        expect(matchShortcut("Maximiza")?.viewer).toEqual({ panel: { view: "maximized" } });
        expect(matchShortcut("full page")?.viewer).toEqual({ panel: { view: "maximized" } });
        expect(matchShortcut("maximize")?.viewer).toEqual({ panel: { view: "maximized" } });
        expect(matchShortcut("en pantalla completa")?.viewer).toEqual({ panel: { view: "fullscreen" } });
        expect(matchShortcut("sal de página completa")?.viewer).toEqual({ panel: { view: "normal" } });
        expect(matchShortcut("exit full page")?.viewer).toEqual({ panel: { view: "normal" } });
    });

    it("are not questions, nor longer phrases: those go to the AI agent", () => {
        expect(matchShortcut("Pasa a la siguiente diapositiva y muéstrame el momento")).toBeNull();
        expect(matchShortcut("¿Qué es lo siguiente?")).toBeNull();
        expect(matchShortcut("siguiente paso del cálculo de la viga")).toBeNull();
        expect(matchShortcut("pausa larga")).toBeNull();
        expect(matchShortcut("diapositiva")).toBeNull();
        expect(matchShortcut("")).toBeNull();
    });

    it("the help of the settings says what each phrase does", () => {
        for (const entry of SHORTCUT_HELP) {
            for (const phrase of [...entry.es, ...entry.en]) expect(matchShortcut(phrase)?.label, phrase).toBe(entry.label);
        }
    });
});
