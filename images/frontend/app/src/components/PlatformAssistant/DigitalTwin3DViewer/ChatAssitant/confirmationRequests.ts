// The answer to a card of the chat (ChatConfirmations.tsx), as a NATS request on the user's own copy of the sim2llm topic.
import { headers, type NatsConnection } from "@nats-io/nats-core";
import { natsUserChatSubject } from "../../../../tools/natsInbox";
import { StringCodec } from "../../../../tools/natsCodec";
import { type ActionClient, failureText } from "../Workspace/actionRequests";
import { type ChatConfirmation, type ConfirmationAnswer, type ConfirmationService, isDraft } from "./ChatConfirmations";

const sc = StringCodec();
// sending a large model to the calculation server takes its time
const ANSWER_TIMEOUT_MS = 60000;

export const createConfirmationService = (
    natsClient: Pick<NatsConnection, "request">,
    userName: string,
    subject: string,
    actions: ActionClient | null,
    // the window of who launches it, when only it sees the results (Workspace/ownSimulation.ts)
    prepare: () => string | undefined,
    slideTitle: (slide: string) => string,
    // what the agent proposes to change is opened here, with the permissions of the user: an error says why it is not
    drafts: { open: (card: ChatConfirmation) => Promise<void>; tabChanges: ConfirmationService["tabChanges"] } | null = null,
): ConfirmationService => ({
    actions,
    slideTitle,
    tabChanges: drafts?.tabChanges,
    answer: async (card, accept) => {
        if (isDraft(card)) {
            if (!accept) return { ok: true, rejected: true };
            if (!drafts) throw new Error("Only an Editor of the group can open it.");
            await drafts.open(card);
            return { ok: true, opened: true };
        }
        const h = headers();
        h.set("Content-Type", "application/json");
        h.set("Json-Structure", "object");
        const window = accept && card.kind === "action" ? prepare() : undefined;
        if (window) h.set("Sim-Window", window);
        try {
            const reply = await natsClient.request(natsUserChatSubject(userName, subject), sc.encode(JSON.stringify({ confirm: card.id, accept, message: "" })), {
                timeout: ANSWER_TIMEOUT_MS,
                headers: h,
            });
            return JSON.parse(sc.decode(reply.data)) as ConfirmationAnswer;
        } catch (error) {
            throw new Error(`There was no answer: ${failureText(error)}. Nothing is launched twice if you press again.`);
        }
    },
});
