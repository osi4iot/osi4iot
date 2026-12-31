// Some data of a FEM model as JSON: what the forms do not reach is written here.
import { FC, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { json } from "@codemirror/lang-json";
import { oneDark } from "@codemirror/theme-one-dark";
import type { Json } from "./modelData";
import { Button, Form } from "./parts";

interface JsonFormProps {
    label: string;
    value: Json;
    // only an object is taken
    object?: boolean;
    onSave: (value: Json) => void;
    onCancel: () => void;
}

const JsonForm: FC<JsonFormProps> = ({ label, value, object, onSave, onCancel }) => {
    const [text, setText] = useState(() => JSON.stringify(value, null, 2));
    const [error, setError] = useState("");
    return (
        <Form
            aria-label={`${label} as JSON`}
            onSubmit={(e) => {
                e.preventDefault();
                try {
                    const next = JSON.parse(text) as Json;
                    if (object && (typeof next !== "object" || next === null || Array.isArray(next))) return setError("Write an object: { … }");
                    onSave(next);
                } catch (reason) {
                    setError(reason instanceof Error ? reason.message : String(reason));
                }
            }}
        >
            <p>
                <b>{label}</b>
            </p>
            <CodeMirror value={text} maxHeight="420px" theme={oneDark} extensions={[json()]} onChange={setText} />
            {error && (
                <p className="error" role="alert">
                    {error}
                </p>
            )}
            <div>
                <Button type="button" onClick={onCancel}>
                    Cancel
                </Button>
                <Button type="submit" $primary>
                    Apply
                </Button>
            </div>
        </Form>
    );
};

export default JsonForm;
