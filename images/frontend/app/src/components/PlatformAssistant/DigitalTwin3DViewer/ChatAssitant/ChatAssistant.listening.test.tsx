import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// recordings that the test ends: without audio (silence, or cancelled) or with it
const recordings: { finish: (audio: Blob | null) => void; cancel: ReturnType<typeof vi.fn> }[] = [];
vi.mock("../../../../contexts/authContext/authContext", () => ({ useLoggedUserLogin: () => "tester" }));
vi.mock("../../../../tools/audioRecorder", () => ({
    canRecordAudio: () => true,
    startRecording: vi.fn(async () => {
        let finish: (audio: Blob | null) => void = () => {};
        const finished = new Promise<Blob | null>((resolve) => (finish = resolve));
        const recording = { finish, cancel: vi.fn(() => finish(null)) };
        recordings.push(recording);
        return { finished, cancel: recording.cancel, stop: vi.fn(), snapshot: () => null };
    }),
}));
vi.mock("./voskListener", () => ({ voskSupported: () => true, startVoskListener: vi.fn() }));

import ChatAssistant, { ChatMessage } from "./ChatAssistant";
import { useBackgroundListeningStore } from "./backgroundListening";

const hello: ChatMessage = { userName: "Assistant", sender: "assistant", time: "10:00:00", mcpToolCalls: [], message: "Hi" };
let messages: ChatMessage[] = [];

const Chat = () => {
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
            voiceService={{ transcribe: vi.fn().mockResolvedValue(""), synthesize: vi.fn() }}
        />
    );
};

const micOn = () => screen.queryByTitle("Turn off voice mode") !== null;

describe("ChatAssistant: the listening mode with the pipeline's speech to text", () => {
    afterEach(() => {
        useBackgroundListeningStore.setState({ on: false, wakeTurn: null, wakeTurnTaken: 0, chatVoice: "off" });
        recordings.length = 0;
        localStorage.clear();
    });

    it("from the wake phrase, it is not turned off by its own message, by a silence or by a recording replaced", async () => {
        render(<Chat />);
        act(() => useBackgroundListeningStore.getState().requestWakeTurn(null, "es", true));
        await waitFor(() => expect(messages.at(-1)).toMatchObject({ message: "⚡ Listening mode" }));
        await waitFor(() => expect(recordings.length).toBeGreaterThan(0));
        // the answer of the shortcut does not start another listening (which would cancel this one)
        await act(() => new Promise((r) => setTimeout(r, 1000)));
        expect(recordings.length).toBe(1);
        expect(micOn()).toBe(true);
        // 15 s of silence: it goes on listening
        await act(async () => recordings[0].finish(null));
        await waitFor(() => expect(recordings.length).toBe(2));
        expect(micOn()).toBe(true);
        expect(useBackgroundListeningStore.getState().chatVoice).toBe("busy");
    });

    it("from the wake phrase with the chat closed: it opens listening", async () => {
        act(() => useBackgroundListeningStore.getState().requestWakeTurn(null, "es", true));
        render(<Chat />);
        await waitFor(() => expect(messages.at(-1)).toMatchObject({ message: "⚡ Listening mode" }));
        await act(() => new Promise((r) => setTimeout(r, 1500)));
        expect(recordings.length).toBe(1);
        expect(micOn()).toBe(true);
    });

    it("typed, and turned off by its shortcut", async () => {
        render(<Chat />);
        await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeTruthy());
        fireEvent.change(screen.getByPlaceholderText(/Type your question/i), { target: { value: "modo escucha" } });
        fireEvent.click(screen.getByRole("button", { name: "Send" }));
        await waitFor(() => expect(micOn()).toBe(true));
        await act(async () => recordings.at(-1)?.finish(null));
        await waitFor(() => expect(recordings.length).toBe(2));
        expect(micOn()).toBe(true);
        // the microphone turns it off
        act(() => screen.getByTitle("Turn off voice mode").click());
        await waitFor(() => expect(micOn()).toBe(false));
        expect(useBackgroundListeningStore.getState().chatVoice).toBe("off");
    });

    it("closing the chat ends it: nothing goes on recording", async () => {
        const { unmount } = render(<Chat />);
        act(() => useBackgroundListeningStore.getState().requestWakeTurn(null, "es", true));
        await waitFor(() => expect(recordings.length).toBe(1));
        unmount();
        await act(() => new Promise((r) => setTimeout(r, 50)));
        expect(recordings[0].cancel).toHaveBeenCalled();
        expect(recordings.length).toBe(1);
    });

    it("without the listening mode a silence turns the microphone off, as before", async () => {
        render(<Chat />);
        await waitFor(() => expect(screen.getByTitle(/Talk to the assistant/)).toBeTruthy());
        act(() => screen.getByTitle(/Talk to the assistant/).click());
        await waitFor(() => expect(recordings.length).toBe(1));
        await act(async () => recordings[0].finish(null));
        await waitFor(() => expect(micOn()).toBe(false));
        expect(recordings.length).toBe(1);
    });
});
