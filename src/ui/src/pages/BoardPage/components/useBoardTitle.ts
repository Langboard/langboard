import { type KeyboardEvent, type PointerEvent, useCallback, useLayoutEffect, useRef, useState } from "react";
import useResizeEvent from "@/core/hooks/useResizeEvent";
import { measureTextAreaHeight } from "@/core/utils/ComponentUtils";

export default function useBoardTitle(title: string, canStartEditing: boolean) {
    const titleSpanRef = useRef<HTMLSpanElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const [height, setHeight] = useState(0);
    const [isOpened, setIsOpened] = useState(false);
    const [isTitleWrapping, setIsTitleWrapping] = useState(false);
    const [titleMaxHeight, setTitleMaxHeight] = useState(32);
    const [showCollapse, setShowCollapse] = useState(false);
    const [isEditing, setIsEditing] = useState(false);

    const updateShowCollapse = useCallback(() => {
        const titleSpan = titleSpanRef.current;
        if (!titleSpan) {
            setShowCollapse(false);
            return;
        }

        const isOverflowed = isTitleWrapping ? showCollapse : titleSpan.scrollWidth > titleSpan.clientWidth;
        setShowCollapse(isOverflowed);
        setTitleMaxHeight(isTitleWrapping ? titleSpan.scrollHeight : 32);
    }, [isTitleWrapping, showCollapse]);

    const openTitle = useCallback(() => {
        const titleSpan = titleSpanRef.current;
        setIsOpened(true);
        setIsTitleWrapping(true);
        setTitleMaxHeight(titleSpan?.clientHeight || 32);

        requestAnimationFrame(() => {
            const nextTitleSpan = titleSpanRef.current;
            if (!nextTitleSpan) {
                return;
            }

            setTitleMaxHeight(nextTitleSpan.scrollHeight);
        });
    }, []);

    const closeTitle = useCallback(() => {
        const titleSpan = titleSpanRef.current;
        setIsOpened(false);
        setTitleMaxHeight(titleSpan?.scrollHeight || 32);

        requestAnimationFrame(() => {
            setTitleMaxHeight(32);
        });

        window.setTimeout(() => {
            setIsTitleWrapping(false);
        }, 200);
    }, []);

    const syncHeight = useCallback(() => {
        if (!textareaRef.current) {
            return;
        }

        setHeight(measureTextAreaHeight(textareaRef.current));
    }, []);

    const handleStartEditing = useCallback(
        (e: PointerEvent<HTMLSpanElement>) => {
            if (!canStartEditing) {
                return;
            }

            e.preventDefault();
            e.stopPropagation();

            requestAnimationFrame(() => {
                setIsEditing(true);
            });
        },
        [canStartEditing]
    );

    const handleToggleOpened = useCallback(() => {
        if (isOpened) {
            closeTitle();
            return;
        }

        openTitle();
    }, [closeTitle, isOpened, openTitle]);

    const handleTitleKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key !== "Enter") {
            return;
        }

        e.preventDefault();
        e.stopPropagation();
    }, []);

    useLayoutEffect(() => {
        if (!isEditing) {
            return;
        }

        syncHeight();
        textareaRef.current?.focus();
    }, [isEditing, syncHeight]);

    useLayoutEffect(() => {
        requestAnimationFrame(updateShowCollapse);
    }, [title, updateShowCollapse]);

    useResizeEvent({ doneCallback: updateShowCollapse }, [updateShowCollapse]);

    return {
        titleSpanRef,
        textareaRef,
        height,
        isOpened,
        isTitleWrapping,
        titleMaxHeight,
        showCollapse,
        isEditing,
        setIsEditing,
        syncHeight,
        handleStartEditing,
        handleToggleOpened,
        handleTitleKeyDown,
    };
}
