// What the settings editors of the nodes are made of.
import styled from "styled-components";

export { FormGroup, Input, Label, Select } from "./types";

export const Hint = styled.span`
    color: #9ca3af;
    font-weight: 400;
`;

export const Note = styled.div`
    color: #9a9a9a;
    font-size: 12px;
    margin: -4px 0 12px;
    line-height: 1.45;
`;

export const Problems = styled.div`
    margin-bottom: 14px;
    padding: 8px 10px;
    border-radius: 6px;
    border: 1px solid #f2495c;
    color: #ffb3b3;
    font-size: 12px;
    line-height: 1.5;
`;
