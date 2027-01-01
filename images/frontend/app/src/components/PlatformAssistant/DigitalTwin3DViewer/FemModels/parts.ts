// The parts that the panels of the tab FEM Models are made of.
import styled from "styled-components";
import { focusRing, panelColors as c } from "../AssistantPanel/controls";

export const Panel = styled.div`
    position: relative;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid ${c.border};
    border-radius: 12px;
    background: ${c.surfaceSolid};
    overflow: hidden;
`;

export const PanelTitle = styled.div`
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 4px 10px;
    box-sizing: border-box;
    border-bottom: 1px solid ${c.divider};
    font-size: 13px;
    font-weight: 500;

    > span:first-child {
        margin-right: auto;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
`;

export const Scroll = styled.div`
    flex: 1;
    min-height: 0;
    overflow: auto;
`;

export const Button = styled.button<{ $primary?: boolean; $danger?: boolean }>`
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 28px;
    padding: 4px 10px;
    border: 1px solid ${c.border};
    border-radius: 6px;
    background: ${({ $primary, $danger }) => ($danger ? "#a3323a" : $primary ? c.accentStrong : c.raised)};
    color: ${c.text};
    font-size: 12px;
    cursor: pointer;
    ${focusRing}

    &:disabled {
        opacity: 0.5;
        cursor: default;
    }
    svg {
        width: 14px;
        height: 14px;
    }
`;

export const Form = styled.form`
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 8px;
    padding: 10px;
    border: 1px solid ${c.border};
    border-radius: 8px;
    background: ${c.raised};
    font-size: 12px;

    label {
        display: flex;
        flex-direction: column;
        gap: 4px;
        color: ${c.textMuted};
    }
    input:not([type="checkbox"]),
    select,
    textarea {
        min-width: 0;
        padding: 6px 8px;
        border: 1px solid ${c.border};
        border-radius: 6px;
        background: ${c.field};
        color: ${c.text};
        font-size: 13px;
        ${focusRing}
    }
    p {
        margin: 0;
        overflow-wrap: anywhere;
    }
    .error {
        color: ${c.danger};
    }
    div {
        display: flex;
        justify-content: flex-end;
        gap: 6px;
    }
`;

// some fields of a form that are of one thing, with its name
export const Named = styled.fieldset`
    margin: 0;
    padding: 6px 8px 8px;
    border: 1px solid ${c.border};
    border-radius: 6px;
    display: flex;
    flex-direction: column;
    gap: 6px;

    legend {
        padding: 0 4px;
        color: ${c.text};
        overflow-wrap: anywhere;
    }
    small {
        color: ${c.textMuted};
        overflow-wrap: anywhere;
    }
`;
