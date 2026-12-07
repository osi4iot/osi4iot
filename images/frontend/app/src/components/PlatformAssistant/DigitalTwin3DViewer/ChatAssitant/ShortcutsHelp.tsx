// The help of the shortcuts of the chat (chatShortcuts.ts), in its voice settings: what each one does and how it is
// said, in Spanish and in English (the language of the chat first)
import { FC } from "react";
import styled from "styled-components";
import { SHORTCUT_HELP } from "./chatShortcuts";
import { chatLanguageBase } from "./chatLanguages";

const Help = styled.div`
    border: 1px solid #3a3a3a;
    border-radius: 6px;
    background: #262626;
    padding: 8px 10px;
    max-height: 260px;
    overflow-y: auto;
    font-size: 0.74rem;
    line-height: 1.35;

    p {
        margin: 0 0 6px;
        color: #bbb;
    }

    table {
        width: 100%;
        border-collapse: collapse;
    }

    th {
        text-align: left;
        font-weight: 600;
        color: #999;
        padding: 3px 6px 3px 0;
        border-bottom: 1px solid #3a3a3a;
        position: sticky;
        top: -8px;
        background: #262626;
    }

    td {
        padding: 3px 6px 3px 0;
        vertical-align: top;
        border-bottom: 1px solid #2f2f2f;
    }

    td:first-child {
        color: #9ec3ff;
        white-space: nowrap;
    }
`;

const quoted = (phrases: string[]) => phrases.map((p) => `“${p}”`).join(", ");

interface ShortcutsHelpProps {
    chatLanguage: string;
    // the wake phrase of the background mode, when the chat has it ("Asistente")
    wakePhrase?: string | null;
}

const ShortcutsHelp: FC<ShortcutsHelpProps> = ({ chatLanguage, wakePhrase }) => {
    const english = chatLanguageBase(chatLanguage) === "en";
    const columns: ("es" | "en")[] = english ? ["en", "es"] : ["es", "en"];
    const title = { es: "Español", en: "English" };
    return (
        <Help id="chat-shortcuts-help" role="region" aria-label="Voice shortcuts">
            <p>
                Say or type the whole phrase, in Spanish or in English (“por favor” or “please” may go before or after
                it): the viewer does it at once, without asking the assistant. A longer phrase goes to the assistant.
                “Next” and “previous” go to the next or previous step of a slide with a canvas and, past its last
                one, to the next or previous slide.
            </p>
            {wakePhrase && (
                <p>
                    In background mode, say it after “{wakePhrase}”: “{wakePhrase}, {english ? "next" : "siguiente"}”. “
                    {wakePhrase}, {english ? "listening mode" : "modo escucha"}” keeps the chat listening after each answer, without
                    the wake phrase, until you say “{english ? "stop listening" : "deja de escuchar"}”. “{wakePhrase},{" "}
                    {english ? "help" : "ayuda"}” shows the voice shortcuts, and “{wakePhrase}, {english ? "close" : "cerrar"}” closes
                    them.
                </p>
            )}
            <table>
                <thead>
                    <tr>
                        <th scope="col">Does</th>
                        {columns.map((lang) => (
                            <th key={lang} scope="col">
                                {title[lang]}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {SHORTCUT_HELP.map((entry) => (
                        <tr key={entry.label}>
                            <td>{entry.label}</td>
                            {columns.map((lang) => (
                                <td key={lang}>{quoted(entry[lang])}</td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </Help>
    );
};

export default ShortcutsHelp;
