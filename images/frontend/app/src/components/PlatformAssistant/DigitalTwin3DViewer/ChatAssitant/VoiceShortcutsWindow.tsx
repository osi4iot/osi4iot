// The window of "asistente, ayuda" / "assistant, help" (background mode): the voice shortcuts, in the language they
// were asked in, as Vosk knows them (voiceShortcutsOf). It closes with "asistente, cerrar", Escape or its button. In
// full screen it goes into the element shown, else the browser would not show it.
import { FC, useEffect } from "react";
import { createPortal } from "react-dom";
import styled from "styled-components";
import { X } from "lucide-react";
import { useBackgroundListeningStore } from "./backgroundListening";
import { voiceShortcutsOf, wakePhraseOf, type WakeLanguage } from "./wakeWord";

// what each shortcut does, and the groups of the window (the labels of chatShortcuts.ts, "N" for the numbered ones)
const GROUPS: { title: Record<WakeLanguage, string>; labels: Record<string, Record<WakeLanguage, string>> }[] = [
    {
        title: { es: "Navegación", en: "Navigation" },
        labels: {
            Next: { es: "Siguiente paso o diapositiva", en: "Next step or slide" },
            Previous: { es: "Paso o diapositiva anterior", en: "Previous step or slide" },
            "Next slide": { es: "Diapositiva siguiente", en: "Next slide" },
            "Previous slide": { es: "Diapositiva anterior", en: "Previous slide" },
            "Next step": { es: "Paso siguiente del canvas", en: "Next step of the canvas" },
            "Previous step": { es: "Paso anterior del canvas", en: "Previous step of the canvas" },
            "First step": { es: "Primer paso", en: "First step" },
            "Last step": { es: "Último paso", en: "Last step" },
            "First slide": { es: "Primera diapositiva", en: "First slide" },
            "Last slide": { es: "Última diapositiva", en: "Last slide" },
            "Slide N": { es: "Ir a una diapositiva", en: "Go to a slide" },
            "Step N": { es: "Ir a un paso", en: "Go to a step" },
        },
    },
    {
        title: { es: "Animación", en: "Animation" },
        labels: {
            "Play the animation": { es: "Reproducir", en: "Play" },
            "Pause the animation": { es: "Pausar", en: "Pause" },
            "Stop the animation": { es: "Parar", en: "Stop" },
        },
    },
    {
        title: { es: "Vista", en: "View" },
        labels: {
            "Full page": { es: "Página completa", en: "Full page" },
            "Full screen": { es: "Pantalla completa", en: "Full screen" },
            "Normal view": { es: "Vista normal", en: "Normal view" },
        },
    },
    {
        title: { es: "Simulador", en: "Simulator" },
        labels: {
            "Start the simulator": { es: "Iniciar el simulador", en: "Start the simulator" },
            "Stop the simulator": { es: "Parar el simulador", en: "Stop the simulator" },
        },
    },
    {
        title: { es: "Chat", en: "Chat" },
        labels: {
            "Listening mode": { es: "Modo escucha: el chat escucha tras cada respuesta", en: "Listening mode: the chat listens after each answer" },
            "Listening mode off": { es: "Salir del modo escucha (sin decir «asistente»)", en: "Leave the listening mode (without “assistant”)" },
            "Voice shortcuts": { es: "Esta lista", en: "This list" },
            "Voice shortcuts closed": { es: "Cerrar esta lista", en: "Close this list" },
        },
    },
];

const TEXT: Record<WakeLanguage, { title: string; intro: (wake: string) => string; close: string }> = {
    es: {
        title: "Atajos de voz",
        intro: (wake) =>
            `Di «${wake}» y, sin pausa, uno de estos atajos: «${wake}, siguiente». «${wake}» solo abre el chat para una pregunta; una frase más larga también va al asistente.`,
        close: "Cerrar",
    },
    en: {
        title: "Voice shortcuts",
        intro: (wake) =>
            `Say “${wake}” and, without a pause, one of these shortcuts: “${wake}, next”. “${wake}” alone opens the chat for a question; a longer phrase also goes to the assistant.`,
        close: "Close",
    },
};

const Backdrop = styled.div`
    position: fixed;
    inset: 0;
    z-index: 3000;
    background: rgba(0, 0, 0, 0.55);
    display: flex;
    align-items: center;
    justify-content: center;
`;

const Dialog = styled.div`
    background: #1f1f1f;
    color: #e6e6e6;
    border: 1px solid #3a3a3a;
    border-radius: 10px;
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.6);
    width: min(760px, 92vw);
    max-height: 86vh;
    display: flex;
    flex-direction: column;
    font-size: 0.9rem;

    header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 16px;
        border-bottom: 1px solid #333;
    }

    h2 {
        margin: 0;
        font-size: 1.05rem;
        font-weight: 600;
    }

    header button {
        background: none;
        border: none;
        color: #bbb;
        cursor: pointer;
        padding: 4px;
        display: flex;
    }

    .body {
        padding: 12px 16px 16px;
        overflow-y: auto;
    }

    .intro {
        margin: 0 0 10px;
        color: #bbb;
    }

    h3 {
        margin: 12px 0 4px;
        font-size: 0.8rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: #8fb3ff;
    }

    table {
        width: 100%;
        border-collapse: collapse;
    }

    td {
        padding: 4px 8px 4px 0;
        vertical-align: top;
        border-bottom: 1px solid #2c2c2c;
    }

    td:first-child {
        width: 42%;
        color: #ccc;
    }

    td:last-child {
        color: #9ec3ff;
    }
`;

const quoted = (lang: WakeLanguage, phrases: string[]) =>
    phrases.map((p) => (lang === "es" ? `«${p}»` : `“${p}”`)).join(", ");

export const VoiceShortcutsList: FC<{ lang: WakeLanguage }> = ({ lang }) => {
    const shortcuts = voiceShortcutsOf(lang);
    const wake = wakePhraseOf(lang);
    return (
        <>
            <p className="intro">{TEXT[lang].intro(wake)}</p>
            {GROUPS.map((group) => {
                const rows = shortcuts.filter((s) => group.labels[s.label]);
                if (rows.length === 0) return null;
                return (
                    <section key={group.title.en}>
                        <h3>{group.title[lang]}</h3>
                        <table>
                            <tbody>
                                {rows.map((s) => (
                                    <tr key={s.label}>
                                        <td>{group.labels[s.label][lang]}</td>
                                        <td>{quoted(lang, s.phrases)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </section>
                );
            })}
        </>
    );
};

const VoiceShortcutsWindow: FC = () => {
    const lang = useBackgroundListeningStore((s) => s.help);
    const setHelp = useBackgroundListeningStore((s) => s.setHelp);
    useEffect(() => {
        if (!lang) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setHelp(null);
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [lang, setHelp]);
    if (!lang) return null;
    const text = TEXT[lang];
    return createPortal(
        <Backdrop onClick={() => setHelp(null)}>
            <Dialog role="dialog" aria-modal="true" aria-label={text.title} onClick={(e) => e.stopPropagation()}>
                <header>
                    <h2>{text.title}</h2>
                    <button type="button" aria-label={text.close} title={text.close} onClick={() => setHelp(null)}>
                        <X size={18} aria-hidden="true" />
                    </button>
                </header>
                <div className="body">
                    <VoiceShortcutsList lang={lang} />
                </div>
            </Dialog>
        </Backdrop>,
        document.fullscreenElement ?? document.body,
    );
};

export default VoiceShortcutsWindow;
