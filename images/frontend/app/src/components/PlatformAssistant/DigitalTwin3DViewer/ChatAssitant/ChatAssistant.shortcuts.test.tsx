import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../contexts/authContext/authContext", () => ({ useLoggedUserLogin: () => "tester" }));

import ChatAssistant, { ChatMessage } from "./ChatAssistant";
import { subscribeAnimationCommands, subscribeViewerCommands, setAnimationStatus, takePendingAnimationCommand } from "../Utils/viewerCommands";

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
            onStop={() => true}
        />
    );
};

const type = (text: string) => {
    fireEvent.change(screen.getByPlaceholderText("Type your question..."), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
};

describe("shortcuts typed in the chat", () => {
    afterEach(() => {
        setAnimationStatus(null);
        takePendingAnimationCommand();
        localStorage.clear();
    });

    it("are done by the viewer at once, said in the chat, and not asked to the AI agent", () => {
        const viewer = vi.fn();
        const stop = subscribeViewerCommands(viewer);
        render(<Chat />);
        type("Siguiente");
        expect(viewer).toHaveBeenCalledWith({ step: 1 });
        expect(messages.slice(1)).toMatchObject([
            { sender: "user", message: "Siguiente", shortcut: true },
            { sender: "system", message: "⚡ Next", shortcut: true },
        ]);
        // not waiting for an answer: Send, not Stop
        expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
        stop();
    });

    it("play the animation", () => {
        const animation = vi.fn();
        const stop = subscribeAnimationCommands(animation);
        setAnimationStatus({ kind: "mode", playing: false, instant: "", time: 0, start: 0, end: 1, speed: 1, loop: true });
        render(<Chat />);
        type("reproduce la animación");
        expect(animation).toHaveBeenCalledWith({ action: "play" });
        stop();
    });

    it("a question is asked to the agent; with the shortcuts off, the phrase too", () => {
        const viewer = vi.fn();
        const stop = subscribeViewerCommands(viewer);
        localStorage.setItem("osi4iot.chatVoiceTurn", JSON.stringify({ shortcuts: false }));
        render(<Chat />);
        type("siguiente");
        expect(viewer).not.toHaveBeenCalled();
        expect(messages.at(-1)).toMatchObject({ sender: "user", message: "siguiente" });
        expect(messages.at(-1)?.shortcut).toBeUndefined();
        expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
        stop();
    });
});

describe("help of the shortcuts", () => {
    it("lists them in the voice settings", () => {
        render(<Chat />);
        fireEvent.click(screen.getByTitle(/voice mode settings/i));
        fireEvent.click(screen.getByRole("button", { name: "Which shortcuts there are" }));
        const help = screen.getByRole("region", { name: "Voice shortcuts" });
        expect(help).toHaveTextContent("“página completa”");
        expect(help).toHaveTextContent("Full screen");
        // a Spanish chat: Spanish first
        expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Does", "Español", "English"]);
    });
});
