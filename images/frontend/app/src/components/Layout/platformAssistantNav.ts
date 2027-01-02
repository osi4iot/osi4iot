// Menú lateral del asistente de la plataforma: capas (Home, User, Group admin, Organization admin,
// Account admin, Platform admin) con sus secciones. La sección abierta de cada capa vive en el almacén de la interfaz
// ("<capa>.optionToShow"), el mismo valor que lee cada capa; así el menú y la capa siempre coinciden.
import {
    BellRing,
    BookOpen,
    BookOpenText,
    Box,
    BrainCircuit,
    Briefcase,
    Building,
    ClipboardCheck,
    ServerCog,
    Gauge,
    Globe,
    HardDrive,
    House,
    IdCard,
    KeyRound,
    Landmark,
    ListChecks,
    LucideIcon,
    Map as MapIcon,
    MapPin,
    Network,
    Shapes,
    ShieldCheck,
    Sparkles,
    Tags,
    UserPlus,
    UserRound,
    Users,
    UsersRound,
    Wrench,
} from "lucide-react";
import {
    ACCOUNT_ADMIN_OPTIONS,
    GROUP_ADMIN_OPTIONS,
    ORG_ADMIN_OPTIONS,
    PLATFORM_ADMIN_OPTIONS,
    PLATFORM_ASSISTANT_HOME_OPTIONS,
    PLATFORM_ASSISTANT_ROUTES,
    USER_OPTIONS,
} from "../PlatformAssistant/Utils/platformAssistantOptions";

export type LayerKey = "home" | "user" | "group" | "org" | "account" | "admin";

export interface NavSection {
    option: string;
    label: string;
    icon: LucideIcon;
    // only for the administrators of a group, not for its editors (README, "Permissions")
    adminOnly?: boolean;
}

export interface NavLayer {
    key: LayerKey;
    label: string;
    icon: LucideIcon;
    route: string;
    defaultOption: string;
    sections: NavSection[];
    // roles que pueden ver la capa (vacío: todos)
    roles: string[];
}

export const optionKey = (layer: LayerKey) => `${layer}.optionToShow`;

export const NAV_LAYERS: NavLayer[] = [
    {
        key: "home",
        label: "Home",
        icon: House,
        route: PLATFORM_ASSISTANT_ROUTES.HOME,
        defaultOption: PLATFORM_ASSISTANT_HOME_OPTIONS.GEOLOCATION,
        roles: [],
        sections: [
            // (with the name of the one chosen: PlatformAssistantLayout)
            { option: PLATFORM_ASSISTANT_HOME_OPTIONS.SELECT_GROUP, label: "Select group", icon: UsersRound },
            { option: PLATFORM_ASSISTANT_HOME_OPTIONS.GEOLOCATION, label: "Geolocation", icon: MapPin },
            { option: PLATFORM_ASSISTANT_HOME_OPTIONS.ASSETS_GRAPH, label: "Assets graph", icon: Network },
            // first the asset is found, on the map or in the graph, and then its digital twin is seen: "Digital twin" is
            // here while there is one open (PlatformAssistantLayout)
            { option: PLATFORM_ASSISTANT_HOME_OPTIONS.TUTORIAL, label: "Tutorial", icon: BookOpen },
        ],
    },
    {
        key: "user",
        label: "User",
        icon: UserRound,
        route: PLATFORM_ASSISTANT_ROUTES.USER,
        defaultOption: USER_OPTIONS.USER_PROFILE,
        roles: [],
        sections: [
            { option: USER_OPTIONS.USER_PROFILE, label: "User profile", icon: IdCard },
            { option: USER_OPTIONS.MEMBERSHIP_IN_ORGS, label: "Membership in orgs", icon: Landmark },
            { option: USER_OPTIONS.MEMBERSHIP_IN_GROUPS, label: "Membership in groups", icon: Users },
        ],
    },
    {
        key: "group",
        label: "Group admin",
        icon: Users,
        route: PLATFORM_ASSISTANT_ROUTES.GROUP_ADMIN,
        defaultOption: GROUP_ADMIN_OPTIONS.GROUPS_MANAGED,
        roles: ["GroupAdmin", "OrgAdmin", "AccountAdmin", "PlatformAdmin"],
        sections: [
            { option: GROUP_ADMIN_OPTIONS.GROUPS_MANAGED, label: "Groups managed", icon: UsersRound },
            { option: GROUP_ADMIN_OPTIONS.GROUP_MEMBERS, label: "Group members", icon: UserPlus , adminOnly: true },
            { option: GROUP_ADMIN_OPTIONS.ROLES, label: "Roles", icon: ShieldCheck, adminOnly: true },
            // assets, devices, topics, sensors, their measurements and the digital twins are made and changed in the asset
            // graph (G4d: the pages Assets, Sensors, Topics, Measurements, Digital twins and Dashboards are gone)
            { option: GROUP_ADMIN_OPTIONS.ASSET_GRAPH, label: "Assets management", icon: Network },
            { option: GROUP_ADMIN_OPTIONS.S3_STORAGE, label: "S3 storage", icon: HardDrive , adminOnly: true },
            { option: GROUP_ADMIN_OPTIONS.KNOWLEDGE, label: "Knowledge", icon: BookOpenText , adminOnly: true },
            { option: GROUP_ADMIN_OPTIONS.SKILLS, label: "Skills", icon: Sparkles },
            { option: GROUP_ADMIN_OPTIONS.ML_MODELS, label: "ML models", icon: BrainCircuit , adminOnly: true },
            // the calculations of the groups on the server, whatever panels their digital twins have
            { option: GROUP_ADMIN_OPTIONS.TASKS, label: "Tasks", icon: ListChecks },
            { option: GROUP_ADMIN_OPTIONS.ALARM_HISTORY, label: "Alarm history", icon: BellRing },
            { option: GROUP_ADMIN_OPTIONS.APPROVAL_HISTORY, label: "Approval history", icon: ClipboardCheck },
            { option: GROUP_ADMIN_OPTIONS.AI_USAGE, label: "AI usage", icon: Gauge, adminOnly: true },
        ],
    },
    {
        key: "org",
        label: "Organization admin",
        icon: Landmark,
        route: PLATFORM_ASSISTANT_ROUTES.ORG_ADMIN,
        defaultOption: ORG_ADMIN_OPTIONS.ORGS_MANAGED,
        roles: ["OrgAdmin", "AccountAdmin", "PlatformAdmin"],
        sections: [
            { option: ORG_ADMIN_OPTIONS.ORGS_MANAGED, label: "Orgs managed", icon: Landmark },
            { option: ORG_ADMIN_OPTIONS.ORG_USERS, label: "Org users", icon: Users },
            { option: ORG_ADMIN_OPTIONS.GROUPS, label: "Groups", icon: UsersRound },
            { option: ORG_ADMIN_OPTIONS.AI_USAGE, label: "AI usage", icon: Gauge },
            { option: ORG_ADMIN_OPTIONS.FEM_USAGE, label: "FEM usage", icon: ServerCog },
            { option: ORG_ADMIN_OPTIONS.MODELS_AND_DATA, label: "Models and data", icon: KeyRound },
        ],
    },
    {
        key: "account",
        label: "Account admin",
        icon: Briefcase,
        route: PLATFORM_ASSISTANT_ROUTES.ACCOUNT_ADMIN,
        defaultOption: ACCOUNT_ADMIN_OPTIONS.ACCOUNTS_MANAGED,
        roles: ["AccountAdmin", "PlatformAdmin"],
        sections: [
            { option: ACCOUNT_ADMIN_OPTIONS.ACCOUNTS_MANAGED, label: "Accounts managed", icon: Briefcase },
            { option: ACCOUNT_ADMIN_OPTIONS.USERS, label: "Account users", icon: Users },
            { option: ACCOUNT_ADMIN_OPTIONS.SITES, label: "Sites", icon: Building },
            { option: ACCOUNT_ADMIN_OPTIONS.MAPS, label: "Maps", icon: MapIcon },
            { option: ACCOUNT_ADMIN_OPTIONS.PROVIDERS, label: "Providers", icon: KeyRound },
            { option: ACCOUNT_ADMIN_OPTIONS.ORGS, label: "Organizations", icon: Landmark },
        ],
    },
    {
        key: "admin",
        label: "Platform admin",
        icon: ShieldCheck,
        route: PLATFORM_ASSISTANT_ROUTES.PLATFORM_ADMIN,
        defaultOption: PLATFORM_ADMIN_OPTIONS.ACCOUNTS,
        roles: ["PlatformAdmin"],
        sections: [
            { option: PLATFORM_ADMIN_OPTIONS.ACCOUNTS, label: "Accounts", icon: Briefcase },
            { option: PLATFORM_ADMIN_OPTIONS.GLOBAL_USERS, label: "Global users", icon: Globe },
            { option: PLATFORM_ADMIN_OPTIONS.REFRESH_TOKENS, label: "Refresh tokens", icon: KeyRound },
            { option: PLATFORM_ADMIN_OPTIONS.SKILLS, label: "Skills", icon: Sparkles },
            { option: PLATFORM_ADMIN_OPTIONS.TOOLS, label: "Tools", icon: Wrench },
        ],
    },
];

export const DIGITAL_TWIN_SECTION: NavSection = {
    option: PLATFORM_ASSISTANT_HOME_OPTIONS.DIGITAL_TWINS,
    label: "Digital twin",
    icon: Box,
};

export const layerByKey = (key: LayerKey) => NAV_LAYERS.find((layer) => layer.key === key)!;

export const isLayerVisible = (layer: NavLayer, userRole: string) =>
    layer.roles.length === 0 || layer.roles.includes(userRole);
