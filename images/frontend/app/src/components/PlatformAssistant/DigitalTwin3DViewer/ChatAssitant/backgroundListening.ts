// Background mode of the chat: while it is on, Vosk listens (voskListener.ts) for "asistente" / "assistant"
// (wakeWord.ts). It lives in the viewer, not in the chat, which is only mounted with its panel open:
// - the wake phrase and a shortcut in the same breath ("asistente, siguiente"): the viewer does it at once ("asistente,
//   ayuda" opens the window with the voice shortcuts: VoiceShortcutsWindow.tsx);
// - the wake phrase alone: a tone, the chat opens and listens for the question with the speech to text of its
//   settings (browser or pipeline); a shortcut Vosk hears meanwhile is done at once and ends that turn;
// - the wake phrase and a question in the same breath: its audio (kept by the listener) goes to the pipeline's speech
//   to text when the twin has it; else the chat listens for the question to be said again.
// After the answer (read aloud), the chat leaves voice mode and Vosk listens again. Not saved: it is turned on in each
// visit (the browser lets the audio start only after a click, and an open microphone should not surprise anybody).
import { useCallback, useEffect, useRef } from "react";
import { create } from "zustand";
import { runShortcut, type ChatShortcut } from "./chatShortcuts";
import { parseWakeResult, wakeLanguageOf, type WakeLanguage } from "./wakeWord";
import { startVoskListener, voskSupported, type VoskListener, type VoskWord } from "./voskListener";

export type BackgroundStatus = "off" | "loading" | "listening" | "awake" | "error";
// the chat's voice: off, waiting for the question of a wake turn (Vosk keeps listening for shortcuts), or busy (a
// question being heard, answered or read; or the microphone of the chat turned on by hand): Vosk pauses
export type ChatVoiceState = "off" | "waiting" | "busy";

export interface WakeTurn {
    key: number;
    // the question said in the same breath as the wake phrase (WAV), for the pipeline's speech to text
    audio: Blob | null;
    lang: WakeLanguage;
    // "modo escucha": the chat turns on its voice mode, which goes on after the answers until it is turned off
    listen?: boolean;
}

interface BackgroundState {
    on: boolean;
    status: BackgroundStatus;
    error: string;
    chatVoice: ChatVoiceState;
    wakeTurn: WakeTurn | null;
    // the last wake turn the chat took (it may be mounted after it was asked)
    wakeTurnTaken: number;
    // a shortcut heard by Vosk ended the wake turn: the chat drops what it was listening
    cancelTurnKey: number;
    // the window with the voice shortcuts ("asistente, ayuda"), in the language they were asked in; null: closed
    help: WakeLanguage | null;
    setHelp: (help: WakeLanguage | null) => void;
    setOn: (on: boolean) => void;
    setStatus: (status: BackgroundStatus, error?: string) => void;
    setChatVoice: (state: ChatVoiceState) => void;
    requestWakeTurn: (audio: Blob | null, lang: WakeLanguage, listen?: boolean) => void;
    takeWakeTurn: (key: number) => void;
    cancelWakeTurn: () => void;
}

export const useBackgroundListeningStore = create<BackgroundState>()((set) => ({
    on: false,
    status: "off",
    error: "",
    chatVoice: "off",
    wakeTurn: null,
    wakeTurnTaken: 0,
    cancelTurnKey: 0,
    help: null,
    setHelp: (help) => set((s) => (s.help === help ? s : { help })),
    setOn: (on) => set(on ? { on, error: "" } : { on, status: "off", wakeTurn: null }),
    setStatus: (status, error = "") => set({ status, error }),
    setChatVoice: (chatVoice) => set((s) => (s.chatVoice === chatVoice ? s : { chatVoice })),
    requestWakeTurn: (audio, lang, listen) =>
        set((s) => ({ wakeTurn: { key: (s.wakeTurn?.key ?? 0) + 1, audio, lang, ...(listen ? { listen } : {}) } })),
    takeWakeTurn: (key) => set({ wakeTurnTaken: key }),
    cancelWakeTurn: () => set((s) => ({ cancelTurnKey: s.cancelTurnKey + 1 })),
}));

// the microphone of the listener, for the chat's recordings to start without opening another
let sharedStream: MediaStream | null = null;
export const backgroundMicrophone = () => (sharedStream?.active ? sharedStream : null);

// A short tone: the assistant heard its name and listens
export const playWakeTone = () => {
    try {
        const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const context = new AudioCtx();
        const gain = context.createGain();
        gain.connect(context.destination);
        const t = context.currentTime;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
        [660, 880].forEach((frequency, i) => {
            const osc = context.createOscillator();
            osc.type = "sine";
            osc.frequency.value = frequency;
            osc.connect(gain);
            osc.start(t + i * 0.1);
            osc.stop(t + 0.3);
        });
        setTimeout(() => void context.close().catch(() => undefined), 600);
    } catch {
        // without audio there is no tone: the icon says it anyway
    }
};

export const backgroundModeAvailable = (chatLanguage: string | undefined | null) =>
    voskSupported() && wakeLanguageOf(chatLanguage) !== null;

// seconds of silence that end a question said in the same breath as the wake phrase
const QUESTION_PAUSE_S = 1.2;
// seconds without the end of the question: the audio kept so far is sent
const QUESTION_MAX_S = 25;

interface BackgroundListeningOptions {
    // the twin has a chat
    enabled: boolean;
    chatLanguage: string | undefined | null;
    // the pipeline can transcribe a question said in the same breath (the twin has a voice service)
    canTranscribeAudio: boolean;
    // opens the chat panel
    openChat: () => void;
    // writes in the chat what was said and done (a shortcut heard by Vosk; not sent to the agent)
    onShortcut: (said: string, shortcut: ChatShortcut) => void;
    onError: (message: string) => void;
}

// In the viewer: runs Vosk while the background mode is on
export const useBackgroundListening = ({
    enabled,
    chatLanguage,
    canTranscribeAudio,
    openChat,
    onShortcut,
    onError,
}: BackgroundListeningOptions) => {
    const on = useBackgroundListeningStore((s) => s.on);
    const chatVoice = useBackgroundListeningStore((s) => s.chatVoice);
    const lang = wakeLanguageOf(chatLanguage);
    const active = on && enabled && lang !== null && voskSupported();
    const listenerRef = useRef<VoskListener | null>(null);
    // the question being said in the same breath as the wake phrase: since when, and the last word heard
    const captureRef = useRef<{ from: number; lastWordEnd: number; lastActivity: number; partial: string } | null>(null);
    const optionsRef = useRef({ canTranscribeAudio, openChat, onShortcut, onError });
    optionsRef.current = { canTranscribeAudio, openChat, onShortcut, onError };

    const doShortcut = useCallback((words: string[], shortcut: ChatShortcut, shortcutLang: WakeLanguage) => {
        if (shortcut.help) useBackgroundListeningStore.getState().setHelp(shortcut.help === "open" ? shortcutLang : null);
        runShortcut(shortcut);
        const said = words.filter((w) => w !== "[unk]").join(" ");
        optionsRef.current.onShortcut(said.charAt(0).toUpperCase() + said.slice(1), shortcut);
    }, []);

    // the end of a question said in the same breath: its audio to the chat
    const finishCapture = useCallback(
        (wakeLang: WakeLanguage) => {
            const capture = captureRef.current;
            const listener = listenerRef.current;
            captureRef.current = null;
            if (!capture || !listener) return;
            const audio = listener.audioBetween(capture.from, Math.max(capture.lastWordEnd, capture.from) + 0.3);
            useBackgroundListeningStore.getState().requestWakeTurn(audio, wakeLang);
        },
        [],
    );

    useEffect(() => {
        if (!active || !lang) {
            if (!on) useBackgroundListeningStore.getState().setStatus("off");
            return;
        }
        let stopped = false;
        const store = useBackgroundListeningStore.getState();
        store.setStatus("loading");

        const onResult = (text: string, words: VoskWord[]) => {
            const listener = listenerRef.current;
            if (!listener) return;
            const state = useBackgroundListeningStore.getState();
            const said = words.map((w) => w.word);
            const capture = captureRef.current;
            if (capture) {
                capture.lastActivity = listener.now();
                capture.partial = "";
                if (words.length) capture.lastWordEnd = words[words.length - 1].end;
                return;
            }
            if (state.chatVoice === "waiting") {
                // the chat is waiting for the question of a wake turn: a shortcut is done here, at once ("modo
                // escucha" keeps the chat listening)
                const result = parseWakeResult(text, lang, true);
                if (result.shortcut?.voice === "on") {
                    state.requestWakeTurn(null, lang, true);
                } else if (result.shortcut) {
                    state.cancelWakeTurn();
                    doShortcut(said, result.shortcut, lang);
                }
                return;
            }
            if (state.chatVoice === "busy") return;
            const result = parseWakeResult(text, lang);
            if (!result.wake) return;
            if (result.shortcut?.voice === "on") {
                // "asistente, modo escucha": the chat opens and listens until it is told to stop
                playWakeTone();
                optionsRef.current.openChat();
                state.requestWakeTurn(null, lang, true);
                return;
            }
            if (result.shortcut) {
                // ("deja de escuchar" with the chat not listening: nothing to turn off, it is only said)
                doShortcut(said.slice(result.restFrom), result.shortcut, lang);
                return;
            }
            playWakeTone();
            state.setStatus("awake");
            if (result.question && optionsRef.current.canTranscribeAudio) {
                // the question goes on: its audio is kept from the end of the wake phrase until a pause
                const wakeEnd = words[result.restFrom - 1]?.end ?? listener.now();
                captureRef.current = {
                    from: wakeEnd,
                    lastWordEnd: words[words.length - 1]?.end ?? wakeEnd,
                    lastActivity: listener.now(),
                    partial: "",
                };
                return;
            }
            optionsRef.current.openChat();
            state.requestWakeTurn(null, lang);
        };
        const onPartial = (text: string) => {
            const capture = captureRef.current;
            if (capture && text !== capture.partial && listenerRef.current) {
                capture.partial = text;
                capture.lastActivity = listenerRef.current.now();
            }
        };

        startVoskListener({ lang, onResult, onPartial })
            .then((listener) => {
                if (stopped) {
                    listener.stop();
                    return;
                }
                listenerRef.current = listener;
                sharedStream = listener.stream;
                listener.setPaused(useBackgroundListeningStore.getState().chatVoice === "busy");
                useBackgroundListeningStore.getState().setStatus("listening");
            })
            .catch((error) => {
                if (stopped) return;
                console.error("Background mode: Vosk could not start", error);
                const denied = error instanceof DOMException && error.name === "NotAllowedError";
                const message = denied
                    ? "The background mode needs the microphone: allow access to it in the browser."
                    : "The background mode could not start: the speech recognition of the browser (Vosk) could not be loaded.";
                useBackgroundListeningStore.getState().setStatus("error", message);
                useBackgroundListeningStore.getState().setOn(false);
                optionsRef.current.onError(message);
            });

        // a question said in the same breath ends with a pause
        const timer = setInterval(() => {
            const capture = captureRef.current;
            const listener = listenerRef.current;
            if (!capture || !listener) return;
            const now = listener.now();
            if ((capture.partial === "" && now - capture.lastActivity >= QUESTION_PAUSE_S) || now - capture.from >= QUESTION_MAX_S) {
                optionsRef.current.openChat();
                finishCapture(lang);
            }
        }, 150);

        return () => {
            stopped = true;
            clearInterval(timer);
            captureRef.current = null;
            listenerRef.current?.stop();
            listenerRef.current = null;
            sharedStream = null;
            useBackgroundListeningStore.getState().setStatus("off");
        };
    }, [active, lang, on, doShortcut, finishCapture]);

    // Vosk pauses while the chat hears, answers or reads a question (it would hear the answer read aloud)
    useEffect(() => {
        const listener = listenerRef.current;
        if (!listener) return;
        listener.setPaused(chatVoice === "busy");
        const store = useBackgroundListeningStore.getState();
        if (chatVoice === "off" && store.status === "awake") store.setStatus("listening");
        if (chatVoice !== "off" && store.status === "listening") store.setStatus("awake");
    }, [chatVoice]);
};
