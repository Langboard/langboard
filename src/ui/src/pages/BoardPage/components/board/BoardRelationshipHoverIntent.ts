export const RELATIONSHIP_HOVER_OPEN_DELAY_MS = 2_000;
export const RELATIONSHIP_HOVER_CLOSE_DELAY_MS = 250;

interface IRelationshipHoverIntentOptions<T> {
    onOpen: (target: T) => void;
    onClose: () => void;
    schedule?: (callback: () => void, delay: number) => unknown;
    cancel?: (timer: unknown) => void;
}

export const createRelationshipHoverIntent = <T>({
    onOpen,
    onClose,
    schedule = (callback, delay) => setTimeout(callback, delay),
    cancel = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
}: IRelationshipHoverIntentOptions<T>) => {
    let pendingOpen: unknown;
    let pendingClose: unknown;
    let activeTarget: T | undefined;

    const cancelOpen = () => {
        if (pendingOpen !== undefined) cancel(pendingOpen);
        pendingOpen = undefined;
    };
    const cancelClose = () => {
        if (pendingClose !== undefined) cancel(pendingClose);
        pendingClose = undefined;
    };
    const cancelPending = () => {
        cancelOpen();
        cancelClose();
    };
    const dismiss = () => {
        pendingClose = undefined;
        activeTarget = undefined;
        onClose();
    };

    const close = () => {
        cancelPending();
        dismiss();
    };

    return {
        pointerEnter(target: T) {
            if (activeTarget === target) return cancelPending();
            // Crossing another card en route to a preview must not extend the old session.
            cancelOpen();
            pendingOpen = schedule(() => {
                pendingOpen = undefined;
                activeTarget = target;
                onOpen(target);
            }, RELATIONSHIP_HOVER_OPEN_DELAY_MS);
        },
        pointerLeave() {
            cancelOpen();
            if (activeTarget === undefined || pendingClose !== undefined) return;
            pendingClose = schedule(dismiss, RELATIONSHIP_HOVER_CLOSE_DELAY_MS);
        },
        openImmediately(target: T) {
            cancelPending();
            activeTarget = target;
            onOpen(target);
        },
        keepOpen: cancelPending,
        close,
        dispose() {
            cancelPending();
            activeTarget = undefined;
        },
    };
};
