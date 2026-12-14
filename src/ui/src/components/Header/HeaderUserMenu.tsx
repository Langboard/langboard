import { memo } from "react";
import { useTranslation } from "react-i18next";
import UserAvatar from "@/components/UserAvatar";
import { useUserAvatar } from "@/components/UserAvatar/Provider";
import IconComponent from "@/components/base/IconComponent";
import { ROUTES } from "@/core/routing/constants";
import { AuthUser } from "@/core/models";
import { useAuth } from "@/core/providers/AuthProvider";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import UserPreferenceLanguageSwitcher from "@/components/LanguageSwitcher/UserPreference";

interface IHeaderUserMenuProps {
    currentUser: AuthUser.TModel;
}

const HeaderUserMenu = memo(({ currentUser }: IHeaderUserMenuProps) => {
    return (
        <UserAvatar.Root
            userOrBot={currentUser}
            listAlign="end"
            openOnHover={false}
            avatarSize={{
                initial: "sm",
                md: "default",
            }}
            className="mx-1"
        >
            <HeaderUserMenuContent currentUser={currentUser} />
        </UserAvatar.Root>
    );
});

function HeaderUserMenuContent({ currentUser }: IHeaderUserMenuProps) {
    const { signOut } = useAuth();
    const { setIsOpened } = useUserAvatar();
    const navigate = usePageNavigateRef();
    const [t] = useTranslation();
    const openPage = (route: string) => {
        setIsOpened(false);
        navigate(route, { smooth: true });
    };

    return (
        <UserAvatar.List>
            <UserAvatar.ListItem onClick={() => openPage(ROUTES.ACCOUNT.PROFILE)}>
                <IconComponent icon="user-round" aria-hidden="true" />
                <span className="flex-1">{t("myAccount.My account")}</span>
                <IconComponent icon="chevron-right" aria-hidden="true" />
            </UserAvatar.ListItem>
            <UserAvatar.ListItem onClick={() => openPage(ROUTES.SETTINGS.ROUTE)}>
                <IconComponent icon="settings-2" aria-hidden="true" />
                <span className="flex-1">{t("settings.App settings")}</span>
                <IconComponent icon="chevron-right" aria-hidden="true" />
            </UserAvatar.ListItem>
            <UserAvatar.ListItem className="cursor-default hover:bg-transparent hover:text-inherit">
                <IconComponent icon="languages" aria-hidden="true" />
                <span className="min-w-0 flex-1">{t("myAccount.Language")}</span>
                <UserPreferenceLanguageSwitcher currentUser={currentUser} variant="outline" triggerType="text" size="sm" />
            </UserAvatar.ListItem>
            <UserAvatar.ListSeparator />
            <UserAvatar.ListItem
                className="text-destructive hover:bg-destructive/10 hover:text-destructive [&>svg]:text-destructive"
                onClick={async () => {
                    setIsOpened(false);
                    await signOut();
                }}
            >
                <IconComponent icon="log-out" aria-hidden="true" />
                {t("myAccount.Sign out")}
            </UserAvatar.ListItem>
        </UserAvatar.List>
    );
}

export default HeaderUserMenu;
