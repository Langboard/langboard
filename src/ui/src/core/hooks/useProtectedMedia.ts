import { API_URL } from "@/constants";
import { api } from "@/core/helpers/Api";
import useAuthStore, { getAuthStore } from "@/core/stores/AuthStore";
import { useEffect, useState } from "react";

/** Only native attachment URLs may receive our authenticated API transport. */
export function protectedMediaPath(src: string | undefined): string | null {
    if (!src) return null;
    try {
        const root = new URL(API_URL, window.location.origin);
        const url = new URL(src, root);
        const prefix = root.pathname.replace(/\/$/, "");
        if (url.origin !== root.origin || url.username || url.password || url.search || url.hash) return null;
        const path = url.pathname;
        let relativePath: string | null = null;
        if (prefix && path.startsWith(`${prefix}/file/`)) {
            relativePath = path.slice(prefix.length);
        } else if (path.startsWith("/file/")) {
            relativePath = path;
        }
        if (!relativePath) return null;
        const segments = relativePath.split("/").map(decodeURIComponent);
        if (segments.length !== 5 || !["card_attachment", "project_attachment", "wiki"].includes(segments[3])) return null;
        return relativePath;
    } catch {
        return null;
    }
}

export default function useProtectedMedia(src: string | undefined, expectedType?: string) {
    const path = protectedMediaPath(src);
    const session = useAuthStore((store) => store.getSessionVersion());
    const [loaded, setLoaded] = useState<{ src: string; session: number; url: string } | null>(null);
    useEffect(() => {
        if (!path || !src) return;
        const controller = new AbortController();
        let objectUrl: string | undefined;
        let disposed = false;
        api.get<Blob>(path, { responseType: "blob", signal: controller.signal, env: { interceptToast: false } as never })
            .then(({ data }) => {
                if (disposed || session !== getAuthStore().getSessionVersion()) return;
                if (expectedType && data.type.split(";")[0] !== expectedType) return;
                objectUrl = URL.createObjectURL(data);
                setLoaded({ src, session, url: objectUrl });
            })
            .catch(() => {
                if (!disposed) setLoaded(null);
            });
        return () => {
            disposed = true;
            controller.abort();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [src, path, session, expectedType]);
    return { protected: path !== null, src: path ? (loaded && loaded.src === src && loaded.session === session ? loaded.url : undefined) : src };
}
