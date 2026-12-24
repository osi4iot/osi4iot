// The forms of the side panel of the asset graph page (stage G4a, docs/grafo_assets.md §22): a name to give (a new
// folder or device, a rename, a template), a change to confirm that says what it takes with it, and the menu of what
// can be made in a node (the + button of a row and the menu of the right button).
import { FC, FormEvent, useEffect, useRef, useState } from "react";
import styled from "styled-components";
import { Folder, Package, Radio, Rss, Thermometer } from "lucide-react";
import { focusRing, panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { AddKind, AddOption } from "./assetGraphModel";

const Form = styled.form`
    display: flex;
    flex-direction: column;
    gap: 10px;

    h2 {
        font-size: 15px;
        margin: 0;
    }
    p {
        margin: 0;
        color: ${c.textMuted};
    }
    ul {
        margin: 0;
        padding-left: 18px;
        max-height: 220px;
        overflow: auto;
    }
    label {
        display: flex;
        flex-direction: column;
        gap: 4px;
        color: ${c.textMuted};
    }
    .buttons {
        display: flex;
        gap: 8px;
        justify-content: flex-end;
    }
    .danger {
        border-color: ${c.danger};
        color: ${c.danger};
    }
    .error {
        color: ${c.danger};
    }
`;

export const NameForm: FC<{
    title: string;
    label: string;
    initial?: string;
    help?: string;
    submit: string;
    maxLength?: number;
    // the name it starts with may be sent as it is (a template named as its asset)
    allowInitial?: boolean;
    onSubmit: (name: string) => Promise<string | null>;
    onCancel: () => void;
}> = ({ title, label, initial = "", help, submit, maxLength = 190, allowInitial = false, onSubmit, onCancel }) => {
    const [name, setName] = useState(initial);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
        input.current?.focus();
        input.current?.select();
    }, []);
    const send = async (e: FormEvent) => {
        e.preventDefault();
        const value = name.trim();
        if (!value) return setError("Write a name");
        setBusy(true);
        setError(await onSubmit(value));
        setBusy(false);
    };
    return (
        <Form onSubmit={(e) => void send(e)} aria-label={title} onKeyDown={(e) => e.key === "Escape" && onCancel()}>
            <h2>{title}</h2>
            {help && <p>{help}</p>}
            <label>
                {label}
                <input ref={input} value={name} maxLength={maxLength} onChange={(e) => setName(e.target.value)} />
            </label>
            {error && (
                <span className="error" role="alert">
                    {error}
                </span>
            )}
            <div className="buttons">
                <button type="button" onClick={onCancel}>
                    Cancel
                </button>
                <button type="submit" disabled={busy || !name.trim() || (!allowInitial && name.trim() === initial.trim())}>
                    {submit}
                </button>
            </div>
        </Form>
    );
};

export interface NameFormProps {
    title: string;
    label: string;
    initial?: string;
    help?: string;
    submit: string;
    maxLength?: number;
    allowInitial?: boolean;
    onSubmit: (name: string) => Promise<string | null>;
}

export interface Confirmation {
    title: string;
    text: string;
    // what goes with it, one line each
    takes?: string[];
    action: string;
    danger?: boolean;
    run: () => Promise<string | null>;
}

export const ConfirmPanel: FC<{ confirmation: Confirmation; onDone: () => void; onCancel: () => void }> = ({
    confirmation,
    onDone,
    onCancel,
}) => {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const go = async (e: FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const problem = await confirmation.run();
        setBusy(false);
        if (problem) setError(problem);
        else onDone();
    };
    return (
        <Form onSubmit={(e) => void go(e)} aria-label={confirmation.title} onKeyDown={(e) => e.key === "Escape" && onCancel()}>
            <h2>{confirmation.title}</h2>
            <p>{confirmation.text}</p>
            {confirmation.takes && confirmation.takes.length > 0 && (
                <ul>
                    {confirmation.takes.map((line) => (
                        <li key={line}>{line}</li>
                    ))}
                </ul>
            )}
            {error && (
                <span className="error" role="alert">
                    {error}
                </span>
            )}
            <div className="buttons">
                <button type="button" onClick={onCancel}>
                    Cancel
                </button>
                <button type="submit" className={confirmation.danger ? "danger" : undefined} disabled={busy} autoFocus>
                    {confirmation.action}
                </button>
            </div>
        </Form>
    );
};

const ADD_ICONS: Record<AddKind, FC<{ size?: number }>> = {
    folder: Folder,
    asset: Package,
    subasset: Package,
    device: Radio,
    topic: Rss,
    sensor: Thermometer,
};

const Menu = styled.div`
    position: fixed;
    z-index: 50;
    min-width: 170px;
    background: ${c.raised};
    border: 1px solid ${c.border};
    border-radius: 6px;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
    padding: 4px;
    display: flex;
    flex-direction: column;

    .title {
        padding: 4px 8px;
        color: ${c.textMuted};
        font-size: 11px;
    }
    button {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        border: none;
        background: transparent;
        border-radius: 4px;
        padding: 6px 8px;
        text-align: left;
        cursor: pointer;
        ${focusRing}
    }
    button:hover:not(:disabled),
    button:focus-visible {
        background: ${c.hover};
    }
    button:disabled {
        color: ${c.textDisabled};
        cursor: default;
    }
    hr {
        border: none;
        border-top: 1px solid ${c.divider};
        margin: 4px 0;
    }
`;

export interface MenuAction {
    label: string;
    run: () => void;
    disabled?: string;
}

// the menu of a node at a point of the screen: what can be made in it, then what can be done with it
export const NodeMenu: FC<{
    x: number;
    y: number;
    title: string;
    options: AddOption[];
    // the kinds this stage makes; the others are shown, not offered
    canMake: (kind: AddKind) => boolean;
    onAdd: (kind: AddKind) => void;
    actions?: MenuAction[];
    onClose: () => void;
}> = ({ x, y, title, options, canMake, onAdd, actions = [], onClose }) => {
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        box.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
        const away = (e: MouseEvent) => {
            if (!box.current?.contains(e.target as globalThis.Node)) onClose();
        };
        const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        document.addEventListener("mousedown", away);
        document.addEventListener("keydown", key);
        return () => {
            document.removeEventListener("mousedown", away);
            document.removeEventListener("keydown", key);
        };
    }, [onClose]);
    // inside the window
    const left = Math.max(4, Math.min(x, (typeof window !== "undefined" ? window.innerWidth : 1200) - 190));
    const top = Math.max(4, Math.min(y, (typeof window !== "undefined" ? window.innerHeight : 800) - 40 - 34 * (options.length + actions.length)));
    return (
        <Menu ref={box} role="menu" aria-label={title} style={{ left, top }}>
            <span className="title">{title}</span>
            {options.map((o) => {
                const Icon = ADD_ICONS[o.kind];
                const ok = canMake(o.kind);
                return (
                    <button
                        key={o.kind}
                        type="button"
                        role="menuitem"
                        disabled={!ok}
                        title={ok ? undefined : "Soon: in the next stage of the asset graph"}
                        onClick={() => {
                            onClose();
                            onAdd(o.kind);
                        }}
                    >
                        <Icon size={14} /> New {o.label.toLowerCase()}
                    </button>
                );
            })}
            {options.length > 0 && actions.length > 0 && <hr />}
            {actions.map((a) => (
                <button
                    key={a.label}
                    type="button"
                    role="menuitem"
                    disabled={!!a.disabled}
                    title={a.disabled}
                    onClick={() => {
                        onClose();
                        a.run();
                    }}
                >
                    {a.label}
                </button>
            ))}
        </Menu>
    );
};
