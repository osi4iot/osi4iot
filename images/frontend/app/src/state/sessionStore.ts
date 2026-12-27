// Datos de la sesión del usuario (Zustand): rol y número de elementos que gestiona.
import { create } from "zustand";

export interface UserRoleData {
    userRole: string;
    numAccountsManaged: number;
    numOrganizationsManaged: number;
    numGroupsManaged: number;
    numAssetTypesManaged: number;
    numAssetsManaged: number;
    numSensorsManaged: number;
    numDigitalTwinsManaged: number;
    numMLModelsManaged: number;
}

interface SessionState extends UserRoleData {
    setUserRole: (data: Partial<UserRoleData>) => void;
    reset: () => void;
}

const initialSession: UserRoleData = {
    userRole: "unknown",
    numAccountsManaged: 0,
    numOrganizationsManaged: 0,
    numGroupsManaged: 0,
    numAssetTypesManaged: 0,
    numAssetsManaged: 0,
    numSensorsManaged: 0,
    numDigitalTwinsManaged: 0,
    numMLModelsManaged: 0,
};

export const useSessionStore = create<SessionState>()((set) => ({
    ...initialSession,
    setUserRole: (data) => set({ ...data }),
    reset: () => set({ ...initialSession }),
}));

export const useUserRole = () => useSessionStore((s) => s.userRole);
export const useIsPlatformAdmin = () => useSessionStore((s) => s.userRole === "PlatformAdmin");
export const useIsAccountAdmin = () => useSessionStore((s) => s.userRole === "AccountAdmin");
export const useIsOrgAdmin = () => useSessionStore((s) => s.userRole === "OrgAdmin");
export const useIsGroupAdmin = () => useSessionStore((s) => s.userRole === "GroupAdmin");
