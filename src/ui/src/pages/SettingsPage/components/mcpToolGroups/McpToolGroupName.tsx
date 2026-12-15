import SettingsName from "../SettingsName";
import useUpdateMcpToolGroup from "@/controllers/api/settings/mcpToolGroups/useUpdateMcpToolGroup";
import useRoleActionFilter from "@/core/hooks/useRoleActionFilter";
import { useAppSetting } from "@/core/providers/AppSettingProvider";
import { ModelRegistry } from "@/core/models/ModelRegistry";
import { McpRole } from "@/core/models/roles";
import { memo } from "react";
import { useTranslation } from "react-i18next";

const McpToolGroupName = memo(() => {
    const [t] = useTranslation();
    const { model: toolGroup } = ModelRegistry.McpToolGroup.useContext();
    const { currentUser } = useAppSetting();
    const mcpRoleActions = currentUser.useField("mcp_role_actions");
    const { hasRoleAction } = useRoleActionFilter(mcpRoleActions);
    const canUpdateMcpToolGroup = hasRoleAction(McpRole.EAction.Update);
    const name = toolGroup.useField("name");
    const editorName = `${toolGroup.uid}-tool-group-name`;
    const { mutateAsync } = useUpdateMcpToolGroup(toolGroup, { interceptToast: true });

    return (
        <SettingsName
            uid={toolGroup.uid}
            name={name}
            section="mcp-tool-group"
            editorName={editorName}
            canEdit={canUpdateMcpToolGroup}
            save={(value) => mutateAsync({ name: value })}
            successMessage={t("successes.MCP tool group name changed successfully.")}
        />
    );
});

export default McpToolGroupName;
