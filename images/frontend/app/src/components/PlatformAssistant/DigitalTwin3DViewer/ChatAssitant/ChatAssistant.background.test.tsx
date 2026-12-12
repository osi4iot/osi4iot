import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../contexts/authContext/authContext", () => ({ useLoggedUserLogin: () => "tester" }));
// jsdom has no MediaRecorder: as if the browser could record
vi.mock("../../../../tools/audioRecorder", () => ({ canRecordAudio: () => true, startRecording: vi.fn(() => new Promise(() => {})) }));
// jsdom has neither microphone nor AudioContext: as if the browser could run Vosk
vi.mock("./voskListener", () => ({ voskSupported: () => true, startVoskListener: vi.fn() }));

import ChatAssistant, { ChatMessage } from "./ChatAssistant";
import { useBackgroundListeningStore } from "./backgroundListening";
import type { PipelineVoiceService } from "./voiceService";
import { subscribeViewerCommands } from "../Utils/viewerCommands";

const hello: ChatMessage = { userName: "Assistant", sender: "assistant", time: "10:00:00", mcpToolCalls: [], message: "Hi" };
let messages: ChatMessage[] = [];

const Chat = ({ voiceService }: { voiceService: PipelineVoiceService }) => {
    const [list, setList] = useState<ChatMessage[]>([hello]);
    messages = list;
    return (
        <ChatAssistant
            embedded
            visible
            chatMessages={list}
            setChatMessages={setList as any}
            chatAssistantLanguage="es-ES"
            handleRemoveChatAssistantHistory={() => {}}
            voiceService={voiceService}
        />
    );
};

describe("ChatAssistant: turns of the background mode", () => {
    afterEach(() => {
        useBackgroundListeningStore.setState({ on: false, wakeTurn: null, wakeTurnTaken: 0, chatVoice: "off" });
        localStorage.clear();
    });

    it("a question said with the wake phrase is transcribed by the pipeline and asked without it", async () => {
        const transcribe = vi.fn().mockResolvedValue("asistente, ¿cuál es la flecha máxima?");
        render(<Chat voiceService={{ transcribe, synthesize: vi.fn() }} />);
        const audio = new Blob(["wav"], { type: "audio/wav" });
        act(() => useBackgroundListeningStore.getState().requestWakeTurn(audio, "es"));
        await waitFor(() => expect(messages.at(-1)).toMatchObject({ sender: "user", message: "¿cuál es la flecha máxima?" }));
        expect(transcribe).toHaveBeenCalledWith(audio, "es-ES");
        // the chat is busy with it: Vosk pauses
        expect(useBackgroundListeningStore.getState().chatVoice).toBe("busy");
        // the turn is taken once (the chat may be mounted again)
        expect(useBackgroundListeningStore.getState().wakeTurnTaken).toBe(1);
    });

    it("a shortcut said with the wake phrase and heard by the pipeline is done, and the turn ends", async () => {
        const viewer = vi.fn();
        const stop = subscribeViewerCommands(viewer);
        const transcribe = vi.fn().mockResolvedValue("Siguiente.");
        render(<Chat voiceService={{ transcribe, synthesize: vi.fn() }} />);
        act(() => useBackgroundListeningStore.getState().requestWakeTurn(new Blob(["wav"]), "es"));
        await waitFor(() => expect(viewer).toHaveBeenCalledWith({ step: 1 }));
        await waitFor(() => expect(messages.at(-1)).toMatchObject({ sender: "system", message: "⚡ Next", shortcut: true }));
        await waitFor(() => expect(useBackgroundListeningStore.getState().chatVoice).toBe("off"));
        stop();
    });

    it("the wake phrase alone: the chat listens for the question, and a shortcut heard by Vosk ends that turn", async () => {
        render(<Chat voiceService={{ transcribe: vi.fn(), synthesize: vi.fn() }} />);
        act(() => useBackgroundListeningStore.getState().requestWakeTurn(null, "es"));
        // listening with the pipeline (jsdom has no speech recognition): Vosk keeps listening for shortcuts
        await waitFor(() => expect(useBackgroundListeningStore.getState().chatVoice).toBe("waiting"));
        act(() => useBackgroundListeningStore.getState().cancelWakeTurn());
        await waitFor(() => expect(useBackgroundListeningStore.getState().chatVoice).toBe("off"));
    });

    it("the wake phrase and the listening mode: the chat listens until it is told to stop", async () => {
        render(<Chat voiceService={{ transcribe: vi.fn(), synthesize: vi.fn() }} />);
        act(() => useBackgroundListeningStore.getState().requestWakeTurn(null, "es", true));
        // its voice mode, as if turned on by hand: not a wake turn, Vosk pauses
        await waitFor(() => expect(useBackgroundListeningStore.getState().chatVoice).toBe("busy"));
        expect(messages.at(-1)).toMatchObject({ sender: "system", message: "⚡ Listening mode" });
        fireEvent.change(screen.getByPlaceholderText(/Type your question|Listening/i), { target: { value: "Deja de escuchar" } });
        fireEvent.click(screen.getByRole("button", { name: "Send" }));
        await waitFor(() => expect(useBackgroundListeningStore.getState().chatVoice).toBe("off"));
        expect(messages.at(-1)).toMatchObject({ sender: "system", message: "⚡ Listening mode off" });
    });

    it("the listening mode said while a wake turn waits for its question keeps the chat listening", async () => {
        render(<Chat voiceService={{ transcribe: vi.fn(), synthesize: vi.fn() }} />);
        act(() => useBackgroundListeningStore.getState().requestWakeTurn(null, "es"));
        await waitFor(() => expect(useBackgroundListeningStore.getState().chatVoice).toBe("waiting"));
        act(() => useBackgroundListeningStore.getState().requestWakeTurn(null, "es", true));
        await waitFor(() => expect(useBackgroundListeningStore.getState().chatVoice).toBe("busy"));
    });

    it("is turned on from the voice settings", () => {
        render(<Chat voiceService={{ transcribe: vi.fn(), synthesize: vi.fn() }} />);
        act(() => screen.getByTitle(/voice mode settings/i).click());
        const checkbox = screen.getByLabelText(/Background mode: say “Asistente”/);
        act(() => (checkbox as HTMLInputElement).click());
        expect(useBackgroundListeningStore.getState().on).toBe(true);
    });
});
