import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../contexts/authContext/authContext", () => ({ useLoggedUserLogin: () => "tester" }));

import ChatAssistant, { ChatMessage } from "./ChatAssistant";

const hello: ChatMessage = { userName: "Assistant", sender: "assistant", time: "10:00:00", mcpToolCalls: [], message: "Hi" };
let replace: (list: ChatMessage[]) => void = () => {};
let add: (m: ChatMessage) => void = () => {};

const Chat = () => {
    const [list, setList] = useState<ChatMessage[]>([hello]);
    replace = setList;
    add = (m) => setList((prev) => [...prev, m]);
    return (
        <ChatAssistant
            embedded
            visible
            chatMessages={list}
            setChatMessages={setList as any}
            chatAssistantLanguage="en-US"
            handleRemoveChatAssistantHistory={() => {}}
        />
    );
};

describe("la espera de una respuesta", () => {
    it("acaba con la respuesta aunque la conversación guardada haya sustituido a la mostrada", () => {
        render(<Chat />);
        fireEvent.change(screen.getByPlaceholderText("Type your question..."), { target: { value: "How much?" } });
        fireEvent.click(screen.getByRole("button", { name: "Send" }));
        expect(screen.getByText("Thinking...")).toBeTruthy();
        // the stored conversation, without the question being answered
        act(() => replace([hello]));
        expect(screen.getByText("Thinking...")).toBeTruthy();
        act(() => add({ ...hello, message: "Ten." }));
        expect(screen.queryByText("Thinking...")).toBeNull();
    });
});
