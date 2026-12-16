import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import Flex from "@/components/base/Flex";
import IconComponent from "@/components/base/IconComponent";
import Toast from "@/components/base/Toast";
import Collaborative from "@/components/Collaborative";
import { createApiErrorMessageHandler } from "@/core/helpers/setupApiErrorHandler";
import useChangeEditMode from "@/core/hooks/useChangeEditMode";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { ROUTES } from "@/core/routing/constants";
import { cn } from "@/core/utils/ComponentUtils";
import { EEditorCollaborationType } from "@langboard/core/constants";
import { EHttpStatus } from "@langboard/core/enums";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

interface ISettingsNameProps {
    uid: string;
    name: string;
    section: "bot" | "mcp-tool-group";
    editorName: string;
    canEdit: boolean;
    save: (value: string) => Promise<unknown>;
    successMessage: string;
}

export default function SettingsName({ uid, name, section, editorName, canEdit, save, successMessage }: ISettingsNameProps) {
    const [t] = useTranslation();
    const navigate = usePageNavigateRef();
    const resetCollaborativeNameRef = useRef<((value: string) => void) | null>(null);

    const { valueRef, isEditing, setIsEditing, changeMode } = useChangeEditMode({
        canEdit: () => canEdit,
        valueType: "input",
        editorName,
        save: (value, endCallback) => {
            Toast.Add.promise(save(value), {
                loading: t("common.Changing..."),
                error: createApiErrorMessageHandler(() => navigate(ROUTES.ERROR(EHttpStatus.HTTP_403_FORBIDDEN), { replace: true })),
                success: () => successMessage,
                finally: endCallback,
            });
        },
        originalValue: name,
    });
    const cancelEditing = () => {
        resetCollaborativeNameRef.current?.(name);
        setIsEditing(false);
    };

    return (
        <Box>
            {!isEditing ? (
                <Flex items="center" cursor={canEdit ? "pointer" : "default"} textSize="lg" weight="semibold" onClick={() => changeMode("edit")}>
                    <Box as="span" className="max-w-[calc(100%_-_theme(spacing.6))] truncate">
                        {name}
                    </Box>
                    {canEdit && <IconComponent icon="pencil" size="4" className="ml-2" />}
                </Flex>
            ) : (
                <Flex items="center" gap="1">
                    <Collaborative.Input
                        collaborationType={EEditorCollaborationType.AppSettings}
                        uid={uid}
                        section={section}
                        field="name"
                        ref={valueRef}
                        className={cn(
                            "h-7 rounded-none border-x-0 border-t-0 bg-transparent p-0 text-lg font-semibold scrollbar-hide",
                            "focus-visible:border-b-primary focus-visible:ring-0"
                        )}
                        defaultValue={name}
                        onCollaborativeValueResetReady={(resetValue) => {
                            resetCollaborativeNameRef.current = resetValue;
                        }}
                        onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                        }}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") {
                                e.preventDefault();
                                e.stopPropagation();
                                changeMode("view");
                                return;
                            }
                        }}
                    />
                    <Button type="button" size="icon-sm" variant="ghost" onClick={() => changeMode("view")} title={t("common.Save")}>
                        <IconComponent icon="check" size="4" />
                    </Button>
                    <Button type="button" size="icon-sm" variant="ghost" onClick={cancelEditing} title={t("common.Cancel")}>
                        <IconComponent icon="x" size="4" />
                    </Button>
                </Flex>
            )}
        </Box>
    );
}
