/* eslint-disable @/max-len */
import * as SeparatorPrimitive from "@radix-ui/react-separator";
import React, { forwardRef, memo } from "react";
import Avatar from "@/components/base/Avatar";
import Box from "@/components/base/Box";
import Card from "@/components/base/Card";
import Flex from "@/components/base/Flex";
import IconComponent from "@/components/base/IconComponent";
import Popover from "@/components/base/Popover";
import Separator from "@/components/base/Separator";
import { BotModel, User } from "@/core/models";
import { cn } from "@/core/utils/ComponentUtils";
import { Utils } from "@langboard/core/utils";
import { AVATAR_POPOVER_SCOPE_ATTR, UserAvatarProvider, useUserAvatar } from "@/components/UserAvatar/Provider";
import UserAvatarTrigger, { TriggerVariants } from "@/components/UserAvatar/Trigger";
import { IUserAvatarProps } from "@/components/UserAvatar/types";
import UserLikeComponent from "@/components/UserLikeComponent";

const Root = memo(({ userOrBot, customTrigger, ...props }: IUserAvatarProps): React.JSX.Element => {
    let trigger;
    if (customTrigger) {
        trigger = customTrigger;
    } else {
        trigger = <UserAvatarTrigger {...props} userOrBot={userOrBot} />;
    }

    return (
        <UserAvatarProvider userOrBot={userOrBot} {...props}>
            <UserLikeComponent
                userOrBot={userOrBot}
                userComp={UserRoot}
                botComp={BotRoot}
                props={{ ...props, trigger, isCustomTrigger: !!customTrigger }}
            />
        </UserAvatarProvider>
    );
});

interface IUserAvatarRootProps extends Omit<IUserAvatarProps, "userOrBot" | "customTrigger"> {
    isCustomTrigger: boolean;
    trigger: React.ReactNode;
}

function UserRoot(props: IUserAvatarRootProps & { user: User.TModel }) {
    const { user, children, listAlign, trigger, onlyAvatar } = props;
    const userType = user.useField("type");
    const firstname = user.useField("firstname");
    const lastname = user.useField("lastname");
    const username = user.useField("username");
    const email = user.useField("email");
    const affiliation = user.useField("affiliation");
    const position = user.useField("position");
    const contact = user.useField("contact");
    const bio = user.useField("bio");
    const workingHours = user.useField("working_hours");
    const userAvatar = user.useField("avatar");
    const initials = Utils.String.getInitials(firstname, lastname);
    const isDeletedUser = user.isDeletedUser(userType);
    const isPresentableUnknownUser = user.isPresentableUnknownUser(userType);

    if (onlyAvatar || !children || isDeletedUser) {
        return <>{trigger}</>;
    }

    const orgSummary = [affiliation?.trim(), position?.trim()].filter(Boolean).join(" · ");
    const trimmedEmail = email?.trim();
    const trimmedContact = contact?.trim();
    const trimmedBio = bio?.trim();
    const trimmedWorkingHours = workingHours?.trim();
    const hasProfileDetails = !isPresentableUnknownUser && Boolean(trimmedEmail || trimmedContact || trimmedBio || trimmedWorkingHours);

    const profileDetails = hasProfileDetails ? (
        <div className="space-y-2 border-b border-border/60 px-3 py-2.5 text-xs" data-user-profile-details="true">
            {trimmedBio && (
                <p className="break-words rounded-md bg-muted/40 px-2.5 py-1.5 leading-relaxed text-foreground/90">{trimmedBio}</p>
            )}
            <div className="space-y-1.5 text-muted-foreground">
                {trimmedEmail && (
                    <a
                        href={`mailto:${trimmedEmail}`}
                        className="flex items-center gap-2 truncate transition-colors hover:text-foreground"
                        title={trimmedEmail}
                    >
                        <IconComponent icon="mail" className="size-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">{trimmedEmail}</span>
                    </a>
                )}
                {trimmedContact && (
                    <div className="flex items-center gap-2 truncate" title={trimmedContact}>
                        <IconComponent icon="phone" className="size-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">{trimmedContact}</span>
                    </div>
                )}
                {trimmedWorkingHours && (
                    <div className="flex items-center gap-2 truncate" title={trimmedWorkingHours}>
                        <IconComponent icon="clock" className="size-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">{trimmedWorkingHours}</span>
                    </div>
                )}
            </div>
        </div>
    ) : null;

    return (
        <HoverableRoot
            isCustomTrigger={props.isCustomTrigger}
            triggerLabel={`${firstname} ${lastname}`}
            trigger={trigger}
            initials={initials}
            listAlign={listAlign}
            avatarUrl={userAvatar}
            avatarFallback={isPresentableUnknownUser ? <IconComponent icon="user" className="size-[80%]" /> : initials}
            profileDetails={profileDetails}
            cardTitle={
                <Card.Title className="min-w-0 flex-1 break-words text-sm font-semibold leading-5">
                    {firstname} {lastname}
                    {!isPresentableUnknownUser ? (
                        <Card.Description className="mt-0.5 truncate text-xs font-normal text-muted-foreground" title={`@${username}`}>
                            @{username}
                            {orgSummary ? ` · ${orgSummary}` : ""}
                        </Card.Description>
                    ) : null}
                </Card.Title>
            }
        >
            {!isPresentableUnknownUser && children}
        </HoverableRoot>
    );
}

function BotRoot(props: IUserAvatarRootProps & { bot: BotModel.TModel }) {
    const { bot, children, listAlign, trigger, onlyAvatar } = props;
    const botName = bot.useField("name");
    const botUName = bot.useField("bot_uname");
    const botAvatar = bot.useField("avatar");
    const initials = Utils.String.getInitials(botName);

    if (onlyAvatar || !children) {
        return <>{trigger}</>;
    }

    return (
        <HoverableRoot
            isCustomTrigger={props.isCustomTrigger}
            triggerLabel={botName}
            trigger={trigger}
            initials={initials}
            listAlign={listAlign}
            avatarUrl={botAvatar}
            avatarFallback={<IconComponent icon="bot" className="size-[80%]" />}
            cardTitle={
                <Card.Title className="min-w-0 flex-1 break-words text-sm font-semibold leading-5">
                    {botName}
                    <Card.Description className="mt-0.5 truncate text-xs font-normal text-muted-foreground" title={`@${botUName}`}>
                        @{botUName}
                    </Card.Description>
                </Card.Title>
            }
        >
            {children}
        </HoverableRoot>
    );
}

interface IHoverableRootProps {
    isCustomTrigger: boolean;
    triggerLabel: string;
    trigger: React.ReactNode;
    initials: string;
    listAlign?: "center" | "start" | "end";
    avatarUrl?: string;
    avatarFallback: React.ReactNode;
    profileDetails?: React.ReactNode;
    cardTitle: React.ReactNode;
    children: React.ReactNode;
}

function HoverableRoot({
    isCustomTrigger,
    triggerLabel,
    trigger,
    initials,
    listAlign,
    avatarUrl,
    avatarFallback,
    profileDetails,
    cardTitle,
    children,
}: IHoverableRootProps) {
    const { isOpened, hoverProps, setIsOpened, onPointerEnter, onPointerLeave, getAvatarHoverCardAttrs } = useUserAvatar();
    const [bgColor, textColor] = new Utils.Color.Generator(initials).generateAvatarColor();

    const hoverAttrs = {
        ...getAvatarHoverCardAttrs(),
        ...hoverProps,
    };

    const styles: Record<string, string> = {
        "--avatar-bg": bgColor,
        "--avatar-text-color": textColor,
    };

    return (
        <Popover.Root open={isOpened} onOpenChange={setIsOpened} {...hoverAttrs}>
            <Popover.Trigger onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave} asChild>
                <span
                    {...getAvatarHoverCardAttrs()}
                    role={isCustomTrigger ? undefined : "button"}
                    tabIndex={isCustomTrigger ? undefined : 0}
                    aria-label={isCustomTrigger ? undefined : triggerLabel}
                    className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onKeyDown={(event) => {
                        if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
                        event.preventDefault();
                        event.currentTarget.click();
                    }}
                >
                    {trigger}
                </span>
            </Popover.Trigger>
            <Popover.Content
                className="w-72 max-w-[calc(100vw-1rem)] rounded-xl border-none bg-transparent p-0 shadow-none"
                sideOffset={8}
                align={listAlign}
                aria-label={triggerLabel}
                onInteractOutside={(event) => {
                    const target = event.target;
                    if (
                        target instanceof Element &&
                        target.closest(`[${AVATAR_POPOVER_SCOPE_ATTR}]`)?.getAttribute(AVATAR_POPOVER_SCOPE_ATTR) ===
                            hoverAttrs[AVATAR_POPOVER_SCOPE_ATTR]
                    ) {
                        event.preventDefault();
                    }
                }}
                {...hoverAttrs}
            >
                <Card.Root className="overflow-hidden rounded-xl border-border bg-popover text-popover-foreground shadow-lg shadow-black/15">
                    <Card.Header className="flex-row items-center gap-3 space-y-0 border-b border-border/60 p-3">
                        <Avatar.Root className="border border-border/60" size="default">
                            <Avatar.Image src={avatarUrl} />
                            <Avatar.Fallback className="bg-[--avatar-bg] font-semibold text-[--avatar-text-color]" style={styles}>
                                {avatarFallback}
                            </Avatar.Fallback>
                        </Avatar.Root>
                        {cardTitle}
                    </Card.Header>
                    {profileDetails}
                    <Card.Content className="p-2 empty:hidden">{children}</Card.Content>
                </Card.Root>
            </Popover.Content>
        </Popover.Root>
    );
}

const List = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ children, className, ...props }, ref) => {
    return (
        <Box w="full" className={cn("space-y-0.5", className)} ref={ref} {...props}>
            {children}
        </Box>
    );
});

const ListLabel = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ children, className, ...props }, ref) => {
    return (
        <Box px="3" py="2" textSize="xs" weight="semibold" className={cn("text-muted-foreground", className)} ref={ref} {...props}>
            {children}
        </Box>
    );
});

const ListItem = forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof Flex>>(
    ({ children, className, onClick, onKeyDown, ...props }, ref) => {
        return (
            <Flex
                items="center"
                px="3"
                py="2"
                textSize="sm"
                position="relative"
                cursor="default"
                className={cn(
                    "min-h-10 cursor-pointer select-none gap-3 rounded-md outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[disabled]:pointer-events-none data-[disabled]:opacity-50 motion-reduce:transition-none [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
                    className
                )}
                ref={ref}
                role={onClick ? "button" : undefined}
                tabIndex={onClick ? 0 : undefined}
                onClick={onClick}
                onKeyDown={(event) => {
                    onKeyDown?.(event);
                    if (!onClick || event.defaultPrevented || event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " "))
                        return;
                    event.preventDefault();
                    event.currentTarget.click();
                }}
                {...props}
            >
                {children}
            </Flex>
        );
    }
);

const ListSeparator = forwardRef<React.ComponentRef<typeof SeparatorPrimitive.Root>, React.ComponentPropsWithoutRef<typeof SeparatorPrimitive.Root>>(
    ({ className, orientation = "horizontal", decorative = true, ...props }, ref) => {
        return (
            <Separator
                ref={ref}
                orientation={orientation}
                decorative={decorative}
                className={cn("my-1 bg-border/60 last:hidden", className)}
                {...props}
            />
        );
    }
);

export default { Root, List, ListLabel, ListItem, ListSeparator, TriggerVariants };
