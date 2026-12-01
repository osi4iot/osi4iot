import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../contexts/authContext/authContext", () => ({ useLoggedUserLogin: () => "tester" }));

import ChatAssistant, { ChatMessage, STOP_WAIT_MS } from "./ChatAssistant";

const hello: ChatMessage = { userName: "Assistant", sender: "assistant", time: "10:00:00", mcpToolCalls: [], message: "Hi" };
let messages: ChatMessage[] = [];
let add: (m: ChatMessage) => void = () => {};

const Chat = ({ onStop }: { onStop?: () => boolean }) => {
    const [list, setList] = useState<ChatMessage[]>([hello]);
    messages = list;
    add = (m) => setList((prev) => [...prev, m]);
    return (
        <ChatAssistant
            embedded
            visible
            chatMessages={list}
            setChatMessages={setList as any}
            chatAssistantLanguage="en-US"
            handleRemoveChatAssistantHistory={() => {}}
            onStop={onStop}
        />
    );
};

const ask = () => {
    fireEvent.change(screen.getByPlaceholderText("Type your question..."), { target: { value: "How much?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
};

describe("botón Stop del chat", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("sustituye a Send mientras se responde, y vuelve Send cuando el pipeline lo confirma", () => {
        const onStop = vi.fn(() => true);
        render(<Chat onStop={onStop} />);
        expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
        ask();
        expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Stop" }));
        const stopping = screen.getByRole("button", { name: "Stopping..." });
        expect((stopping as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(stopping);
        expect(onStop).toHaveBeenCalledTimes(1);
        act(() => add({ ...hello, message: "Stopped.", stopped: true }));
        expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
        // confirmada: no hay aviso después
        act(() => void vi.advanceTimersByTime(2 * STOP_WAIT_MS));
        expect(messages.map((m) => m.sender)).toEqual(["assistant", "user", "assistant"]);
        // y la siguiente pregunta se puede volver a parar
        ask();
        expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    });

    it("no se queda esperando si nadie lo confirma", () => {
        render(<Chat onStop={() => true} />);
        ask();
        fireEvent.click(screen.getByRole("button", { name: "Stop" }));
        act(() => void vi.advanceTimersByTime(STOP_WAIT_MS - 100));
        expect(screen.getByRole("button", { name: "Stopping..." })).toBeTruthy();
        act(() => void vi.advanceTimersByTime(200));
        expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
        expect(messages.at(-1)).toMatchObject({ sender: "system" });
        expect(messages.at(-1)?.message).toContain("has not confirmed");
    });

    it("avisa si no hay conexión, y sin onStop no hay botón", () => {
        const { unmount } = render(<Chat onStop={() => false} />);
        ask();
        fireEvent.click(screen.getByRole("button", { name: "Stop" }));
        expect(messages.at(-1)?.message).toContain("no connection");
        unmount();
        render(<Chat />);
        ask();
        expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    });
});
