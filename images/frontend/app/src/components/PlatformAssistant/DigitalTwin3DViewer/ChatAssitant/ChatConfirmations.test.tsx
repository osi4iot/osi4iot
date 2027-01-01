import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ActionClient, ActionState } from "../Workspace/actionRequests";
import ChatConfirmations, { type ChatConfirmation, type ConfirmationAnswer, sanitizeConfirmations } from "./ChatConfirmations";
import { createConfirmationService } from "./confirmationRequests";

let n = 0;
const card = (change: Partial<ChatConfirmation> = {}): ChatConfirmation => ({
    id: `p1_${n++}`,
    kind: "action",
    action: "wind",
    title: "wind",
    description: "The wind around the buildings",
    effects: ["costly"],
    estimatedTime: "2 h",
    values: [{ name: "direction", value: "270", unit: "°" }],
    slide: "s1",
    expires: Date.now() + 600_000,
    ...change,
});

const service = (answer: (c: ChatConfirmation, accept: boolean) => Promise<ConfirmationAnswer>, actions: ActionClient | null = null) => ({
    answer: vi.fn(answer),
    actions,
    slideTitle: (s: string) => (s === "s1" ? "The wind" : ""),
});

describe("the cards of what the agent wants to launch", () => {
    it("says what it is and launches it only when it is pressed", async () => {
        let state: ActionState = { running: false };
        let changed = () => {};
        const actions = { get: () => state, watch: (_: string, f: () => void) => ((changed = f), () => {}) } as unknown as ActionClient;
        const s = service(async () => ({ ok: true }), actions);
        const c = card();
        const { unmount } = render(<ChatConfirmations cards={[c]} service={s} />);
        for (const text of ["The wind around the buildings", "270 °", "The wind", "It is costly. It takes 2 h."]) expect(screen.getByText(text)).toBeTruthy();
        expect(s.answer).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Launch" }));
        fireEvent.click(screen.getByRole("button", { name: "Launch" }));
        await screen.findByText("Launched");
        expect(s.answer).toHaveBeenCalledTimes(1);
        expect(s.answer).toHaveBeenCalledWith(c, true);
        expect(screen.queryByRole("button")).toBeNull();
        state = { running: false, ended: { ok: false, error: "no mesh", at: Date.now() + 1 } };
        act(() => changed());
        expect(screen.getByText("no mesh")).toBeTruthy();
        // drawn again, it is still answered
        unmount();
        render(<ChatConfirmations cards={[c]} service={s} />);
        expect(screen.queryByRole("button")).toBeNull();
    });

    it("cancels, and says why it was not launched", async () => {
        const { rerender } = render(<ChatConfirmations cards={[card()]} service={service(async () => ({ ok: true, rejected: true }))} />);
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await screen.findByText("Cancelled: nothing was launched.");
        rerender(<ChatConfirmations cards={[card()]} service={service(async () => ({ ok: false, error: "only an Editor" }))} />);
        fireEvent.click(screen.getByRole("button", { name: "Launch" }));
        await screen.findByText("Not launched: only an Editor");
        // pressed again after an answer that was lost
        rerender(<ChatConfirmations cards={[card({ kind: "fem_job", action: undefined })]} service={service(async () => ({ ok: false, used: true, error: "it was already answered" }))} />);
        fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
        await screen.findByText("It was already answered.");
    });

    it("can be pressed again without an answer, and not once it expires", async () => {
        let fail = true;
        const s = service(async () => {
            if (fail) throw new Error("There was no answer");
            return { ok: true, jobId: "fj_1" };
        });
        render(<ChatConfirmations cards={[card({ kind: "fem_job", action: undefined }), card({ title: "old", expires: Date.now() - 1 })]} service={s} />);
        expect(screen.getByText("It expired: ask for it again.")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
        await screen.findByText("There was no answer");
        fail = false;
        fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
        await screen.findByText("Sent. Its results will appear in the slide.");
    });

    it("takes only the cards that are well formed", () => {
        expect(sanitizeConfirmations(undefined)).toBeUndefined();
        expect(sanitizeConfirmations([null, { id: "x" }, { id: "x", title: "y" }])).toBeUndefined();
        const [c] = sanitizeConfirmations([{ id: "p", title: "t", expires: 1, kind: "other", values: [{ name: "a", value: 3 }, null], effects: [1, "costly"] }])!;
        expect(c).toMatchObject({ kind: "fem_job", effects: ["costly"], values: [{ name: "a", value: "", unit: "" }] });
    });

    it("answers on the user's own copy of the topic of the chat", async () => {
        const request = vi.fn(async () => ({ data: new TextEncoder().encode('{"ok": true}') }) as any);
        const prepare = vi.fn(() => "w1");
        const s = createConfirmationService({ request } as any, "ana", "sim2llm.Group_g.Topic_t", null, prepare, () => "");
        await expect(s.answer(card({ id: "p9" }), true)).resolves.toEqual({ ok: true });
        const [subject, data, opts] = request.mock.calls[0] as any;
        expect(subject).toBe("user.ana.sim2llm.Group_g.Topic_t");
        expect(JSON.parse(new TextDecoder().decode(data))).toMatchObject({ confirm: "p9", accept: true });
        expect(opts.headers.get("Sim-Window")).toBe("w1");
        await s.answer(card({ kind: "fem_job" }), true);
        await s.answer(card(), false);
        await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    });

    it("opens what the agent proposes to change as a draft, and sends nothing", async () => {
        const request = vi.fn();
        const open = vi.fn(async () => {});
        const tab = { tabUid: "t1", revision: 0, name: "New", class: "View" as const, nodes: [], removed: [] };
        const draft = () => card({ kind: "pipeline_tab", action: undefined, title: 'New View tab "New"', effects: [], estimatedTime: "", values: [], slide: "", note: "It filters", tab });
        const change = { kind: "new" as const, name: "Limit", type: "Switch", fields: [{ name: "property", before: "", after: "payload.value" }] };
        const editor = createConfirmationService({ request } as any, "ana", "s", null, () => undefined, () => "", { open, tabChanges: () => [change] });
        const { rerender } = render(<ChatConfirmations cards={[draft()]} service={editor} />);
        for (const text of ["The assistant says: It filters", "Limit", "+ payload.value"]) expect(screen.getByText(text)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Open as a draft" }));
        await screen.findByText("It is open in the pipeline editor, and not deployed.");
        expect(open).toHaveBeenCalledTimes(1);
        // one who is not an Editor
        rerender(<ChatConfirmations cards={[draft()]} service={createConfirmationService({ request } as any, "vic", "s", null, () => undefined, () => "")} />);
        fireEvent.click(screen.getByRole("button", { name: "Open as a draft" }));
        await screen.findByText("Only an Editor of the group can open it.");
        // it does not fit what there is
        rerender(<ChatConfirmations cards={[draft()]} service={createConfirmationService({ request } as any, "ana", "s", null, () => undefined, () => "", { open, tabChanges: () => "It was deployed again" })} />);
        expect(screen.getByText("It was deployed again")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Open as a draft" })).toHaveProperty("disabled", true);
        fireEvent.click(screen.getByRole("button", { name: "Leave out" }));
        await screen.findByText("Left out: nothing was changed.");
        expect(open).toHaveBeenCalledTimes(1);
        expect(request).not.toHaveBeenCalled();
        expect(sanitizeConfirmations([{ id: "p", title: "t", expires: 1, kind: "pipeline_tab" }])).toBeUndefined();
    });
});
