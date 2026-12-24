// The copy of an asset template's viewer data to the twin of a new asset (stage G3c2; admin_api asset_twin_copy):
// Create asset follows it in a toast while the page is open. The copy goes on on the server if the page is closed.
import { Id, toast } from "react-toastify";

export interface TwinCopyProgress {
    digitalTwinId: number;
    template: string;
    total: number;
    copied: number;
    status: "copying" | "pipeline" | "done" | "error";
    error: string;
}

export const twinCopyText = (p: TwinCopyProgress | null): string => {
    if (!p) return "Copying the viewer data of the template to its digital twin…";
    if (p.status === "done") return `The digital twin has the viewer data of the template "${p.template}" (${p.total} files)`;
    if (p.status === "error") return `The viewer data of the template could not be copied to the digital twin: ${p.error}`;
    if (p.status === "pipeline") return "Starting the pipeline of the digital twin…";
    return `Copying the viewer data of the template to its digital twin (${p.copied}/${p.total})…`;
};

export const isTwinCopyOver = (p: TwinCopyProgress | null): boolean => p?.status === "done" || p?.status === "error";

// polls every 2 s, for at most 30 min
export const followTwinCopy = (read: () => Promise<TwinCopyProgress | null>, everyMs = 2000, maxMs = 30 * 60 * 1000): void => {
    const id: Id = toast.loading(twinCopyText(null));
    const started = Date.now();
    const tick = async () => {
        let p: TwinCopyProgress | null = null;
        try {
            p = await read();
        } catch {
            p = null;
        }
        if (isTwinCopyOver(p)) {
            const ok = p?.status === "done";
            toast.update(id, { render: twinCopyText(p), type: ok ? "success" : "error", isLoading: false, autoClose: ok ? 5000 : 10000 });
            return;
        }
        if (Date.now() - started > maxMs) {
            toast.update(id, { render: "The copy goes on on the server", type: "info", isLoading: false, autoClose: 5000 });
            return;
        }
        toast.update(id, { render: twinCopyText(p) });
        setTimeout(() => void tick(), everyMs);
    };
    setTimeout(() => void tick(), everyMs);
};
