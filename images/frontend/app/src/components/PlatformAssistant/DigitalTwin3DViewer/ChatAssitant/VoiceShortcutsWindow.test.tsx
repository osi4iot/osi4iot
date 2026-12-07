import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import VoiceShortcutsWindow from "./VoiceShortcutsWindow";
import { useBackgroundListeningStore } from "./backgroundListening";

describe("the window of the voice shortcuts", () => {
    afterEach(() => act(() => useBackgroundListeningStore.getState().setHelp(null)));

    it("closed until it is asked for", () => {
        render(<VoiceShortcutsWindow />);
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("in the language it was asked in, and closed with Escape or its button", () => {
        render(<VoiceShortcutsWindow />);
        act(() => useBackgroundListeningStore.getState().setHelp("es"));
        const dialog = screen.getByRole("dialog", { name: "Atajos de voz" });
        expect(dialog.textContent).toContain("«siguiente»");
        expect(dialog.textContent).toContain("«diapositiva uno … diapositiva diez»");
        expect(dialog.textContent).toContain("Di «Asistente»");
        expect(dialog.textContent).not.toContain("next slide");
        fireEvent.keyDown(window, { key: "Escape" });
        expect(screen.queryByRole("dialog")).toBeNull();

        act(() => useBackgroundListeningStore.getState().setHelp("en"));
        const english = screen.getByRole("dialog", { name: "Voice shortcuts" });
        expect(english.textContent).toContain("“next slide”");
        expect(english.textContent).toContain("“close”");
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(screen.queryByRole("dialog")).toBeNull();
    });
});
