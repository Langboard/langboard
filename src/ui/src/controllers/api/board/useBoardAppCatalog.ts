import { useQuery } from "@tanstack/react-query";
import { api, requestEnv } from "@/core/helpers/Api";

export interface CatalogApp {
    installation?: import("@/components/AppPackageIcon").PackageInstallation | null;
    key: string;
    name: string;
    description?: string;
    version: string;
    app_revision: string | null;
    is_available?: boolean;
    inbound_connection_management?: boolean;
    app_kind?: "board" | "global";
    panel: {
        mode?: "native" | "iframe";
        url?: string;
        name: string;
        icon?: string | null;
        supports_drag_to_board?: boolean;
    } | null;
    capabilities: string[];
    signal_sources?: string[];
    card_lifecycle?: Record<string, { archive: { mode: "retain" | "external"; action?: string; description?: string; default_enabled?: false } }>;
    workflow_needs_attention?: boolean;
    workflow_requirements: { required: string[]; optional: string[] } | null;
    resources: {
        selected_count: number;
        access_counts: Record<string, number>;
        health_counts: Record<string, number>;
        connection_counts: Record<string, number>;
    };
    binding: {
        uid: string;
        revision: string;
        state: string;
        granted_capabilities: string[];
        stage_transitions_enabled: boolean;
        archive_sync_types?: string[];
        submission_scope?: "members" | "users";
    } | null;
}

export interface AppComposition {
    key: string;
    name: string;
    description: string;
    revision: string;
    module_keys: string[];
}

export function useBoardAppCompositions(projectUID: string, userUID: string | undefined) {
    return useQuery({
        queryKey: ["board-app-compositions", projectUID, userUID],
        queryFn: async ({ signal }) =>
            (
                await api.get<{ compositions: AppComposition[]; apps: CatalogApp[] }>(`/board/${projectUID}/settings/apps/compositions`, {
                    signal,
                    env: requestEnv(true),
                })
            ).data,
        enabled: !!userUID,
        retry: 0,
        staleTime: 30_000,
        refetchOnWindowFocus: false,
    });
}

export default function useBoardAppCatalog(projectUID: string, userUID: string | undefined, enabled = true) {
    return useQuery({
        queryKey: ["board-app-catalog", projectUID, userUID],
        queryFn: async ({ signal }) =>
            (await api.get<{ apps: CatalogApp[] }>(`/board/${projectUID}/settings/apps`, { signal, env: requestEnv(true) })).data
                .apps,
        enabled: !!userUID && enabled,
        retry: 0,
        staleTime: 30_000,
        refetchOnWindowFocus: false,
    });
}
