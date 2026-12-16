import SettingsName from "../SettingsName";
import useUpdateBot from "@/controllers/api/settings/bots/useUpdateBot";
import useRoleActionFilter from "@/core/hooks/useRoleActionFilter";
import { useAppSetting } from "@/core/providers/AppSettingProvider";
import { ModelRegistry } from "@/core/models/ModelRegistry";
import { SettingRole } from "@/core/models/roles";
import { memo } from "react";
import { useTranslation } from "react-i18next";

const BotName = memo(() => {
    const [t] = useTranslation();
    const { model: bot } = ModelRegistry.BotModel.useContext();
    const { currentUser } = useAppSetting();
    const settingRoleActions = currentUser.useField("setting_role_actions");
    const { hasRoleAction } = useRoleActionFilter(settingRoleActions);
    const canUpdateBot = hasRoleAction(SettingRole.EAction.BotUpdate);
    const name = bot.useField("name");
    const editorName = `${bot.uid}-bot-name`;
    const { mutateAsync } = useUpdateBot(bot, { interceptToast: true });

    return (
        <SettingsName
            uid={bot.uid}
            name={name}
            section="bot"
            editorName={editorName}
            canEdit={canUpdateBot}
            save={(value) => mutateAsync({ bot_name: value })}
            successMessage={t("successes.Bot name changed successfully.")}
        />
    );
});

export default BotName;
