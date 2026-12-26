import { FC } from "react";
import styled from "styled-components";
import { FormikProps } from "formik";
import FormikControl from "../../Tools/FormikControl";
import { FormSection } from "../../Tools/FormTools";
import {
    CHAT_PRIMARY_LANGUAGE_OPTIONS,
    CHAT_SECOND_LANGUAGE_OPTIONS,
    CHAT_VOICE_LANGUAGE_OPTIONS,
    isBilingualChat,
} from "../DigitalTwin3DViewer/ChatAssitant/chatLanguages";

const Container = styled.div`
    border: 2px solid #2c3235;
    border-radius: 10px;
    padding: 10px;
    width: 100%;
    margin-bottom: 20px;
`;

export const pipelineRequiresGpuOptions = [
    { label: "Required", value: true },
    { label: "Not Required", value: false },
];

const chatAssistantEnabledOptions = [
    { label: "Yes", value: true },
    { label: "No", value: false },
];

// canales del chat: notas de voz del móvil
const chatChannelYesNoOptions = [
    { label: "Yes: they go to the chat of the user who records them", value: true },
    { label: "No", value: false },
];

// The chat assistant of a twin (its settings form)
export const ChatAssistantSection: FC<{
    formik: FormikProps<any>;
    enabled: boolean;
    onEnabled: (enabled: boolean) => void;
}> = ({ formik, enabled, onEnabled }) => (
    <FormSection title="Chat assistant">
        <Container>
            <FormikControl
                control="select"
                label="Use chat assistant"
                name="chatAssistantEnabled"
                options={chatAssistantEnabledOptions}
                type="text"
                onChange={(e: { value: boolean }) => {
                    formik.setFieldValue("chatAssistantEnabled", e.value);
                    onEnabled(e.value);
                }}
            />
            {enabled && (
                <>
                    <FormikControl
                        control="select"
                        label="Select chat assistant language"
                        name="chatAssistantLanguage"
                        options={CHAT_PRIMARY_LANGUAGE_OPTIONS}
                        type="text"
                        onChange={(e: { value: string }) => formik.setFieldValue("chatAssistantLanguage", e.value)}
                    />
                    <FormikControl
                        control="select"
                        label="Second language (bilingual chat)"
                        name="chatAssistantSecondLanguage"
                        options={CHAT_SECOND_LANGUAGE_OPTIONS}
                        type="text"
                        onChange={(e: { value: string }) => formik.setFieldValue("chatAssistantSecondLanguage", e.value)}
                    />
                    {isBilingualChat(formik.values.chatAssistantLanguage, formik.values.chatAssistantSecondLanguage) && (
                        <FormikControl
                            control="select"
                            label="Read the answers aloud in"
                            name="chatAssistantVoiceLanguage"
                            options={CHAT_VOICE_LANGUAGE_OPTIONS}
                            type="text"
                            onChange={(e: { value: string }) => formik.setFieldValue("chatAssistantVoiceLanguage", e.value)}
                        />
                    )}
                    <FormikControl
                        control="select"
                        label="Voice messages from the phone (Mobile audio)"
                        name="chatMobileVoiceEnabled"
                        options={chatChannelYesNoOptions}
                        type="text"
                        onChange={(e: { value: boolean }) => formik.setFieldValue("chatMobileVoiceEnabled", e.value)}
                    />
                    <FormikControl control="input" label="Telegram chat ID (empty: none)" name="chatTelegramChatId" type="text" />
                </>
            )}
        </Container>
    </FormSection>
);
