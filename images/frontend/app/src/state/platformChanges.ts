// What is changed in one layer is seen in the others. Each form reloads the tables that it knows it changes, but a
// change reaches further: a site renamed is in Home, in the forms of the organizations and in the assets. So any change that admin_api
// accepts of the entities of the platform leaves all the tables out of date: those on screen are read again now, and
// the others when their layer is opened. The other tabs of the browser are told too.
import { create } from "zustand";
import { queryClient } from "./queryClient";

// The routes whose writes change what the tables hold. Not the others: the saves of the Viewer (digital_twin_…,
// viewer_layout), the parts of a file, the measurements, the chat.
const ENTITIES =
    /\/admin_api\/(accounts?|organizations?|organization_users?|organization_buildings|application|auth\/user_profile|groups?|group_user_managed|group_members?|group_places|buildings?|building_floors?|building_spaces?|assets?|asset_graph|asset_file_done|asset_computed_topic|asset_s3_folders?|control_room|topics?|sensors?|digital_twins?|ml_models?)(?=[/?]|$)/;
// those that change the organizations of the user, or what they are called
const ORGANIZATIONS = /\/admin_api\/(accounts?|organizations?|organization_users?|application)(?=[/?]|$)/;
const READS = new Set(["get", "head", "options"]);

// how many changes there have been, for what is not in the tables (the graphs of Home, the organization of the session)
export const useChangesStore = create<{ all: number; orgs: number }>()(() => ({ all: 0, orgs: 0 }));

const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("osi4iot_changes");

const WAIT = 300; // ms: the changes made together (several assets deleted) are read once
let timer: ReturnType<typeof setTimeout> | null = null;
let orgsToo = false;

const outOfDate = (orgs: boolean) => {
    orgsToo = orgsToo || orgs;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
        const withOrgs = orgsToo;
        timer = null;
        orgsToo = false;
        useChangesStore.setState((s) => ({ all: s.all + 1, orgs: s.orgs + (withOrgs ? 1 : 0) }));
        void queryClient.invalidateQueries({ queryKey: ["table"] });
    }, WAIT);
};

if (channel) channel.onmessage = (e: MessageEvent) => outOfDate(!!(e.data as { orgs?: boolean })?.orgs);

// (tools/axiosIntance.ts: each answer of admin_api without error)
export const noteChange = (method: string | undefined, url: string | undefined) => {
    if (!method || !url || READS.has(method.toLowerCase()) || !ENTITIES.test(url)) return;
    const orgs = ORGANIZATIONS.test(url);
    outOfDate(orgs);
    channel?.postMessage({ orgs });
};
