import { useEffect } from "react";
import { bindAll } from "bind-event-listener";
import { BLOCK_BOARD_PANNING_ATTR } from "./BoardConstants";

const INTERACTIVE_OR_DRAGGABLE_SELECTOR = [
    `[${BLOCK_BOARD_PANNING_ATTR}]`,
    '[draggable="true"]',
    "button",
    "a",
    "input",
    "textarea",
    "select",
    "[contenteditable]",
    '[role="button"]',
    '[role="menuitem"]',
    '[role="checkbox"]',
    "label",
].join(", ");

const PAN_DEADZONE_PX = 4;

function hasVerticallyScrollableAncestor(target: HTMLElement, boundary: HTMLElement, deltaY: number): boolean {
    let current: HTMLElement | null = target;
    while (current && current !== boundary) {
        if (current.scrollHeight > current.clientHeight + 1) {
            const overflowY = window.getComputedStyle(current).overflowY;
            if (overflowY === "auto" || overflowY === "scroll") {
                const canScrollDown = deltaY > 0 && current.scrollTop + current.clientHeight < current.scrollHeight - 1;
                const canScrollUp = deltaY < 0 && current.scrollTop > 1;
                if (canScrollDown || canScrollUp) {
                    return true;
                }
            }
        }
        current = current.parentElement;
    }
    return false;
}

/**
 * Trello-style PC board panning:
 * - Never conflicts with card/column drag-and-drop (`[draggable="true"]` / `BLOCK_BOARD_PANNING_ATTR`) or touch scrolling.
 * - Left-dragging any non-card empty board surface (gaps, background, empty space below cards in a column) pans horizontally.
 * - Vertical mouse wheel over non-scrolling areas (or Shift+Wheel anywhere) scrolls horizontally.
 * - Preserves deliberate outward pulls at viewport boundaries.
 */
export default function useBoardPanning(scrollableRef: React.RefObject<HTMLDivElement | null>, onPullLeft?: () => void, onPullRight?: () => void) {
    useEffect(() => {
        const scrollable = scrollableRef.current;
        if (!scrollable) return;
        let cleanupActive: (() => void) | undefined;

        const cleanupStart = bindAll(scrollable, [
            {
                type: "pointerdown",
                listener(start) {
                    if (!start.isPrimary || start.button !== 0 || start.pointerType !== "mouse") return;
                    if (!(start.target instanceof HTMLElement)) return;
                    if (start.target.closest(INTERACTIVE_OR_DRAGGABLE_SELECTOR)) return;

                    cleanupActive?.();
                    let lastX = start.clientX;
                    let isPanning = false;
                    const bounds = scrollable.getBoundingClientRect();
                    const canPull = window.matchMedia("(min-width: 768px) and (pointer: fine)").matches;
                    let pullLeft = canPull && !!onPullLeft && scrollable.scrollLeft <= 1 && start.clientX - bounds.left <= 32;
                    let pullRight =
                        canPull &&
                        !!onPullRight &&
                        scrollable.scrollWidth - scrollable.clientWidth - scrollable.scrollLeft <= 1 &&
                        bounds.right - start.clientX <= 32;

                    // A compose gesture must not submit an existing draft as an outside click.
                    if (pullLeft || pullRight) start.stopPropagation();
                    start.preventDefault();

                    const restoreCursor = () => {
                        if (!isPanning) return;
                        isPanning = false;
                        document.documentElement.style.cursor = "";
                        document.documentElement.style.userSelect = "";
                    };

                    const finish = () => {
                        restoreCursor();
                        cleanupEvents();
                        cleanupActive = undefined;
                    };

                    const cleanupEvents = bindAll(
                        window,
                        [
                            {
                                type: "pointermove",
                                listener(event) {
                                    if (event.pointerId !== start.pointerId) return;
                                    if ((event.buttons & 1) === 0) {
                                        finish();
                                        return;
                                    }
                                    if (Math.abs(event.clientY - start.clientY) > 32) pullLeft = pullRight = false;
                                    if (!isPanning) {
                                        if (Math.abs(event.clientX - start.clientX) < PAN_DEADZONE_PX) return;
                                        isPanning = true;
                                        document.documentElement.style.cursor = "grabbing";
                                        document.documentElement.style.userSelect = "none";
                                    }
                                    scrollable.scrollBy({ left: lastX - event.clientX });
                                    lastX = event.clientX;
                                },
                            },
                            {
                                type: "pointerup",
                                listener(event) {
                                    if (event.pointerId !== start.pointerId) return;
                                    const shouldPullLeft = pullLeft && Math.abs(event.clientY - start.clientY) <= 32 && event.clientX - start.clientX >= 96;
                                    const shouldPullRight = pullRight && Math.abs(event.clientY - start.clientY) <= 32 && start.clientX - event.clientX >= 96;
                                    finish();
                                    if (shouldPullLeft) onPullLeft?.();
                                    if (shouldPullRight) onPullRight?.();
                                },
                            },
                            ...(["dragstart", "pointercancel", "pointerdown", "keydown", "resize", "blur", "visibilitychange"] as const).map(
                                (type) => ({
                                    type,
                                    listener: finish,
                                })
                            ),
                        ],
                        { capture: true }
                    );
                    cleanupActive = finish;
                },
            },
            {
                type: "wheel",
                listener(event) {
                    if (event.ctrlKey || event.metaKey) return;
                    if (scrollable.scrollWidth <= scrollable.clientWidth + 1) return;
                    if (event.deltaX !== 0 || event.deltaY === 0) return;
                    if (!(event.target instanceof HTMLElement)) return;
                    if (event.target.closest("textarea, select, [contenteditable]")) return;

                    if (event.shiftKey || !hasVerticallyScrollableAncestor(event.target, scrollable, event.deltaY)) {
                        const prevLeft = scrollable.scrollLeft;
                        scrollable.scrollLeft += event.deltaY;
                        if (scrollable.scrollLeft !== prevLeft) {
                            event.preventDefault();
                        }
                    }
                },
                options: { passive: false },
            },
        ]);

        return () => {
            cleanupStart();
            cleanupActive?.();
        };
    }, [scrollableRef, onPullLeft, onPullRight]);
}
