// The copy of an asset template's viewer data to this twin (stage G3e; admin_api digital_twin_template_copy): while
// the server copies it, the Viewer data menu says how far it went; when it ends, a toast says so (the twin opened
// before its files were there is opened again to see them).
import { useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";
import { axiosAuth } from "../../../../tools/tools";
import { getAxiosInstance } from "../../../../tools/axiosIntance";
import { DOMAIN_NAME, PROTOCOL } from "../Utils/constants";
import { ApiAuth } from "./viewerLayoutApi";
import { TwinCopyProgress, isTwinCopyOver, twinCopyText } from "../../GroupAdminOptions/twinCopyProgress";

export const useTemplateCopy = (
    twin: { groupId: number; digitalTwinId: number } | null,
    auth: ApiAuth,
    everyMs = 3000,
): string | null => {
    const [text, setText] = useState<string | null>(null);
    const copying = useRef(false);
    const groupId = twin?.groupId;
    const digitalTwinId = twin?.digitalTwinId;
    useEffect(() => {
        setText(null);
        copying.current = false;
        if (!groupId || !digitalTwinId) return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const tick = async () => {
            let p: TwinCopyProgress | null = null;
            try {
                const url = `${PROTOCOL}://${DOMAIN_NAME}/admin_api/digital_twin_template_copy/${groupId}/${digitalTwinId}`;
                p = (await getAxiosInstance(auth.refreshToken, auth.authDispatch).get(url, axiosAuth(auth.accessToken) as object)).data;
            } catch {
                p = null;
            }
            if (stopped) return;
            // nothing copied (not from a template) or already over when the twin was opened: nothing to say
            if (!p || isTwinCopyOver(p)) {
                if (p && copying.current) {
                    const ok = p.status === "done";
                    toast[ok ? "success" : "error"](
                        ok ? `${twinCopyText(p)}: open the digital twin again to see all of it` : twinCopyText(p),
                    );
                }
                copying.current = false;
                setText(null);
                return;
            }
            copying.current = true;
            setText(twinCopyText(p));
            timer = setTimeout(() => void tick(), everyMs);
        };
        void tick();
        return () => {
            stopped = true;
            if (timer) clearTimeout(timer);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [groupId, digitalTwinId]);
    return text;
};
