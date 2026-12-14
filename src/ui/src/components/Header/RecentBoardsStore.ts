import { useSyncExternalStore } from "react";

const MAX_RECENT_BOARDS = 24;
const STORAGE_PREFIX = "langboard:recent-visited-boards:";

interface IRecentBoardsState {
    initialized: boolean;
    uids: string[];
}

const EMPTY_STATE: IRecentBoardsState = { initialized: false, uids: [] };

const listeners = new Set<() => void>();
const snapshotCache = new Map<string, { raw: string | null; value: IRecentBoardsState }>();

function storageKey(userUID: string) {
    return `${STORAGE_PREFIX}${userUID}`;
}

function readRaw(userUID: string): string | null {
    try {
        return window.localStorage.getItem(storageKey(userUID));
    } catch {
        return null;
    }
}

function parseState(raw: string | null): IRecentBoardsState {
    if (!raw) return EMPTY_STATE;
    try {
        const parsed = JSON.parse(raw) as Partial<IRecentBoardsState>;
        const uids = Array.isArray(parsed.uids)
            ? [...new Set(parsed.uids.filter((item): item is string => typeof item === "string" && item.length > 0))].slice(0, MAX_RECENT_BOARDS)
            : [];
        return { initialized: parsed.initialized === true, uids };
    } catch {
        return EMPTY_STATE;
    }
}

function getState(userUID: string): IRecentBoardsState {
    if (!userUID || typeof window === "undefined") return EMPTY_STATE;
    const raw = readRaw(userUID);
    const cached = snapshotCache.get(userUID);
    if (cached && cached.raw === raw) return cached.value;
    const value = parseState(raw);
    snapshotCache.set(userUID, { raw, value });
    return value;
}

function writeState(userUID: string, next: IRecentBoardsState) {
    if (!userUID || typeof window === "undefined") return;
    const sanitized: IRecentBoardsState = {
        initialized: next.initialized,
        uids: [...new Set(next.uids.filter((item) => typeof item === "string" && item.length > 0))].slice(0, MAX_RECENT_BOARDS),
    };
    const raw = JSON.stringify(sanitized);
    try {
        window.localStorage.setItem(storageKey(userUID), raw);
    } catch {
        // Ignore storage quota / private mode failures.
    }
    snapshotCache.set(userUID, { raw, value: sanitized });
    listeners.forEach((listener) => listener());
}

export function recordBoardVisit(userUID: string, projectUID: string) {
    if (!userUID || !projectUID) return;
    const current = getState(userUID);
    if (current.initialized && current.uids[0] === projectUID) return;
    writeState(userUID, {
        initialized: true,
        uids: [projectUID, ...current.uids.filter((uid) => uid !== projectUID)],
    });
}

export function seedRecentBoards(userUID: string, candidateUIDs: readonly string[]) {
    if (!userUID || candidateUIDs.length === 0) return;
    const current = getState(userUID);
    if (current.initialized) return;
    writeState(userUID, {
        initialized: true,
        uids: [...candidateUIDs].slice(0, MAX_RECENT_BOARDS),
    });
}

export function removeRecentBoard(userUID: string, projectUID: string) {
    if (!userUID || !projectUID) return;
    const current = getState(userUID);
    writeState(userUID, {
        initialized: true,
        uids: current.uids.filter((uid) => uid !== projectUID),
    });
}

export function clearRecentBoards(userUID: string) {
    if (!userUID) return;
    writeState(userUID, { initialized: true, uids: [] });
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    const onStorage = (event: StorageEvent) => {
        if (event.key?.startsWith(STORAGE_PREFIX)) {
            snapshotCache.clear();
            listener();
        }
    };
    window.addEventListener("storage", onStorage);
    return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", onStorage);
    };
}

export function useRecentBoards(userUID?: string): IRecentBoardsState {
    return useSyncExternalStore(
        subscribe,
        () => (userUID ? getState(userUID) : EMPTY_STATE),
        () => EMPTY_STATE
    );
}
