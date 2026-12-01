import useHoverEffect from "@/core/hooks/useHoverEffect";
import { TUserLikeModel } from "@/core/models/ModelRegistry";
import { createContext, useContext, useId, useState } from "react";

export interface IUserAvatarContext {
    userOrBot: TUserLikeModel;
    hoverProps?: Record<string, string>;
    isOpened: bool;
    setIsOpened: React.Dispatch<React.SetStateAction<bool>>;
    setIsHoverLocked: React.Dispatch<React.SetStateAction<bool>>;
    onPointerEnter?: () => void;
    onPointerLeave?: () => void;
    getAvatarHoverCardAttrs: () => Record<string, string>;
}

interface IUserAvatarProps {
    userOrBot: TUserLikeModel;
    hoverProps?: Record<string, string>;
    openOnHover?: boolean;
    children: React.ReactNode;
}

const initialContext = {
    userOrBot: {} as TUserLikeModel,
    isOpened: false,
    setIsOpened: () => {},
    setIsHoverLocked: () => {},
    onPointerEnter: () => {},
    onPointerLeave: () => {},
    getAvatarHoverCardAttrs: () => ({}),
};

const UserAvatarContext = createContext<IUserAvatarContext>(initialContext);

export const HOVER_DELAY = 500;
export const HOVER_USER_UID_ATTR = "data-avatar-user";
export const AVATAR_POPOVER_SCOPE_ATTR = "data-avatar-popover";
export const UserAvatarProvider = ({ userOrBot, hoverProps, openOnHover = true, children }: IUserAvatarProps): React.ReactNode => {
    const scope = useId();
    const [isOpened, setIsOpened] = useState(false);
    const [isHoverLocked, setIsHoverLocked] = useState(false);
    const { onPointerEnter, onPointerLeave } = useHoverEffect({
        isOpened: openOnHover && isOpened && !isHoverLocked,
        setIsOpened,
        scopeAttr: AVATAR_POPOVER_SCOPE_ATTR,
        expectedScopeValue: scope,
        delay: HOVER_DELAY,
    });
    const getAvatarHoverCardAttrs = (): Record<string, string> => {
        return {
            [HOVER_USER_UID_ATTR]: userOrBot.uid,
            [AVATAR_POPOVER_SCOPE_ATTR]: scope,
        };
    };

    return (
        <UserAvatarContext.Provider
            value={{
                userOrBot,
                hoverProps,
                isOpened,
                setIsOpened,
                setIsHoverLocked,
                onPointerEnter: openOnHover ? onPointerEnter : undefined,
                onPointerLeave: openOnHover ? onPointerLeave : undefined,
                getAvatarHoverCardAttrs,
            }}
        >
            {children}
        </UserAvatarContext.Provider>
    );
};

export const useUserAvatar = () => {
    const context = useContext(UserAvatarContext);
    if (!context) {
        throw new Error("useUserAvatar must be used within an UserAvatarProvider");
    }
    return context;
};
