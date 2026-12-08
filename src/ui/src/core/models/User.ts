import { BaseModel, IBaseModel } from "@/core/models/Base";
import { registerModel } from "@/core/models/ModelRegistry";
import createFakeModel from "@/core/models/FakeModel";
import useUserUpdatedHandlers from "@/controllers/socket/user/useUserUpdatedHandlers";
import useUserDeletedHandlers from "@/controllers/socket/user/useUserDeletedHandlers";
import useUserApiKeyRolesUpdatedHandlers from "@/controllers/socket/user/useUserApiKeyRolesUpdatedHandlers";
import useUserSettingRolesUpdatedHandlers from "@/controllers/socket/user/useUserSettingRolesUpdatedHandlers";
import useUserMcpRolesUpdatedHandlers from "@/controllers/socket/user/useUserMcpRolesUpdatedHandlers";
import useSettingsUserUpdatedHandlers from "@/controllers/socket/settings/users/useSettingsUserUpdatedHandlers";
import { subscribeModelSocketTopic, unsubscribeModelSocketTopic } from "@/core/models/base/socketSubscriptions";
import { Utils } from "@langboard/core/utils";
import { ESocketTopic } from "@langboard/core/enums";
import { SettingRole, ApiKeyRole, McpRole } from "@/core/models/roles";

export interface Interface extends IBaseModel {
    type: "user" | "unknown" | "bot" | "group_email";
    firstname: string;
    lastname: string;
    email: string;
    username: string;
    avatar?: string;
    avatar_revision?: number;
    api_key_role_actions: ApiKeyRole.TActions[];

    // In settings
    is_admin?: bool;
    membership_classification?: "internal" | "external" | "unknown";
    industry: string;
    purpose: string;
    affiliation?: string;
    position?: string;
    contact?: string;
    bio?: string;
    working_hours?: string;
    activated_at?: Date;
    last_signed_in_at?: Date | null;
    latest_business_activity_at?: Date | null;
    identity_sources?: ("oidc" | "scim")[];
    setting_role_actions: SettingRole.TActions[];
    mcp_role_actions: McpRole.TActions[];
}

export const INDUSTRIES: string[] = ["Industry 1"];
export const PURPOSES: string[] = ["Purpose 1"];

class User<TInherit extends Interface = Interface> extends BaseModel<TInherit & Interface> {
    public get membership_classification() {
        return this.getValue("membership_classification");
    }
    static readonly #pendingSubscribers: string[] = [];
    static readonly #subscribedUserUIDs: string[] = [];
    static #subscribeTimeout: NodeJS.Timeout | undefined = undefined;

    public static get USER_TYPE() {
        return "user" as const;
    }
    public static get UNKNOWN_TYPE() {
        return "unknown" as const;
    }
    public static get GROUP_EMAIL_TYPE() {
        return "group_email" as const;
    }

    public static get MODEL_NAME() {
        return "User" as const;
    }

    constructor(model: Record<string, unknown>) {
        if (!Utils.Type.isNullOrUndefined(model.api_key_role_actions)) {
            const newActions = [...(model.api_key_role_actions as string[])].map((action) =>
                Utils.String.convertSafeEnum(ApiKeyRole.EAction, action)
            );
            model.api_key_role_actions = newActions;
        } else {
            model.api_key_role_actions = [];
        }

        if (!Utils.Type.isNullOrUndefined(model.setting_role_actions)) {
            const newActions = [...(model.setting_role_actions as string[])].map((action) =>
                Utils.String.convertSafeEnum(SettingRole.EAction, action)
            );
            model.setting_role_actions = newActions;
        } else {
            model.setting_role_actions = [];
        }

        if (!Utils.Type.isNullOrUndefined(model.mcp_role_actions)) {
            const newActions = [...(model.mcp_role_actions as string[])].map((action) => Utils.String.convertSafeEnum(McpRole.EAction, action));
            model.mcp_role_actions = newActions;
        } else {
            model.mcp_role_actions = [];
        }

        // BaseModel snapshots the input, so normalize permissions before creating its store.
        super(model);
        this.#subscribeUser();
    }

    public static createUnknownUser(): User {
        const model = {
            type: User.UNKNOWN_TYPE,
            uid: "0",
            firstname: "",
            lastname: "",
            email: "",
            username: "",
            avatar: undefined,
            created_at: undefined!,
            updated_at: undefined!,
            activated_at: undefined,
            is_admin: undefined,
            industry: "",
            purpose: "",
            affiliation: undefined,
            position: undefined,
            contact: undefined,
            bio: undefined,
            working_hours: undefined,
            api_key_role_actions: [],
            setting_role_actions: [],
            mcp_role_actions: [],
        };

        return createFakeModel(User.MODEL_NAME, model, User.createFakeMethodsMap(model));
    }

    public static createTempEmailUser(email: string): User {
        const model = {
            type: User.GROUP_EMAIL_TYPE,
            uid: "0",
            firstname: email,
            lastname: "",
            email,
            username: "",
            avatar: undefined,
            created_at: undefined!,
            updated_at: undefined!,
            activated_at: undefined,
            is_admin: undefined,
            industry: "",
            purpose: "",
            affiliation: undefined,
            position: undefined,
            contact: undefined,
            bio: undefined,
            working_hours: undefined,
            api_key_role_actions: [],
            setting_role_actions: [],
            mcp_role_actions: [],
        };

        return createFakeModel(User.MODEL_NAME, model, User.createFakeMethodsMap(model));
    }

    public static createFakeUser(model: Interface): User {
        return createFakeModel(User.MODEL_NAME, model, User.createFakeMethodsMap(model));
    }

    public static convertModel(model: Interface): Interface {
        if (model.avatar) {
            model.avatar = Utils.String.convertServerFileURL(model.avatar);
        }
        if (Utils.Type.isString(model.activated_at)) {
            model.activated_at = new Date(model.activated_at);
        }
        if (Utils.Type.isString(model.last_signed_in_at)) {
            model.last_signed_in_at = new Date(model.last_signed_in_at);
        }
        if (Utils.Type.isString(model.latest_business_activity_at)) {
            model.latest_business_activity_at = new Date(model.latest_business_activity_at);
        }
        return model;
    }

    public static createFakeMethodsMap<TMethodMap>(model: Interface): TMethodMap {
        const map = {
            isPresentableUnknownUser: () => model.type === User.GROUP_EMAIL_TYPE,
            isValidUser: () => Utils.Type.isString(model.uid) && !map.isDeletedUser() && !map.isPresentableUnknownUser(),
            isDeletedUser: () => model.type === User.UNKNOWN_TYPE,
        };
        return map as TMethodMap;
    }

    public setDeleted() {
        this.update({
            type: User.UNKNOWN_TYPE,
            firstname: "",
            lastname: "",
            email: "",
            username: "",
            avatar: undefined,
            activated_at: undefined,
            last_signed_in_at: undefined,
            latest_business_activity_at: undefined,
            identity_sources: undefined,
            is_admin: undefined,
            industry: "",
            purpose: "",
            affiliation: undefined,
            position: undefined,
            contact: undefined,
            bio: undefined,
            working_hours: undefined,
        });
    }

    public get type() {
        return this.getValue("type");
    }
    public set type(value) {
        this.update({ type: value });
    }

    public get firstname() {
        return this.getValue("firstname");
    }
    public set firstname(value) {
        this.update({ firstname: value });
    }

    public get lastname() {
        return this.getValue("lastname");
    }
    public set lastname(value) {
        this.update({ lastname: value });
    }

    public get email() {
        return this.getValue("email");
    }
    public set email(value) {
        this.update({ email: value });
    }

    public get username() {
        return this.getValue("username");
    }
    public set username(value) {
        this.update({ username: value });
    }

    public get avatar_revision() {
        return this.getValue("avatar_revision") ?? 0;
    }
    public set avatar_revision(value: number) {
        this.update({ avatar_revision: value });
    }

    public get avatar() {
        return this.getValue("avatar");
    }
    public set avatar(value) {
        this.update({ avatar: value });
    }

    public get is_admin() {
        return this.getValue("is_admin");
    }
    public set is_admin(value) {
        this.update({ is_admin: value });
    }

    public get industry() {
        return this.getValue("industry");
    }
    public set industry(value) {
        this.update({ industry: value });
    }

    public get purpose() {
        return this.getValue("purpose");
    }
    public set purpose(value) {
        this.update({ purpose: value });
    }

    public get affiliation() {
        return this.getValue("affiliation");
    }
    public set affiliation(value) {
        this.update({ affiliation: value });
    }

    public get position() {
        return this.getValue("position");
    }
    public set position(value) {
        this.update({ position: value });
    }

    public get contact() {
        return this.getValue("contact");
    }
    public set contact(value) {
        this.update({ contact: value });
    }

    public get bio() {
        return this.getValue("bio");
    }
    public set bio(value) {
        this.update({ bio: value });
    }

    public get working_hours() {
        return this.getValue("working_hours");
    }
    public set working_hours(value) {
        this.update({ working_hours: value });
    }

    public get activated_at(): Date | undefined {
        return this.getValue("activated_at");
    }
    public set activated_at(value: string | Date | undefined) {
        this.update({ activated_at: value as unknown as Date });
    }

    public get latest_business_activity_at(): Date | null | undefined {
        return this.getValue("latest_business_activity_at");
    }

    public get identity_sources(): Interface["identity_sources"] {
        return this.getValue("identity_sources");
    }

    public get last_signed_in_at(): Date | null | undefined {
        return this.getValue("last_signed_in_at");
    }

    public get api_key_role_actions() {
        return this.getValue("api_key_role_actions");
    }
    public set api_key_role_actions(value) {
        this.update({ api_key_role_actions: value });
    }

    public get setting_role_actions() {
        return this.getValue("setting_role_actions");
    }
    public set setting_role_actions(value) {
        this.update({ setting_role_actions: value });
    }

    public get mcp_role_actions() {
        return this.getValue("mcp_role_actions");
    }
    public set mcp_role_actions(value) {
        this.update({ mcp_role_actions: value });
    }

    public isPresentableUnknownUser(type?: User["type"]) {
        if (!type) {
            type = this.type;
        }
        return type === User.GROUP_EMAIL_TYPE;
    }

    public isValidUser() {
        return Utils.Type.isString(this.uid) && !this.isDeletedUser() && !this.isPresentableUnknownUser();
    }

    public isDeletedUser(type?: User["type"]) {
        if (!type) {
            type = this.type;
        }
        return type === User.UNKNOWN_TYPE;
    }

    #subscribeUser() {
        if (!this.isValidUser() || User.#pendingSubscribers.includes(this.uid) || User.#subscribedUserUIDs.includes(this.uid)) {
            return;
        }

        if (User.#subscribeTimeout) {
            clearTimeout(User.#subscribeTimeout);
            User.#subscribeTimeout = undefined;
        }

        User.#pendingSubscribers.push(this.uid);

        User.#subscribeTimeout = setTimeout(() => {
            const userUIDs = User.#pendingSubscribers.splice(0);
            User.#subscribedUserUIDs.push(...userUIDs);

            subscribeModelSocketTopic(ESocketTopic.User, userUIDs);

            for (let i = 0; i < userUIDs.length; ++i) {
                const uid = userUIDs[i];
                User.subscribe("DELETION", uid, (uids) => {
                    if (uids.includes(uid)) {
                        unsubscribeModelSocketTopic(ESocketTopic.User, [uid]);
                    }
                });
            }
        }, 100);

        this.subscribeSocketEvents(
            [
                useUserUpdatedHandlers,
                useUserApiKeyRolesUpdatedHandlers,
                useUserSettingRolesUpdatedHandlers,
                useUserMcpRolesUpdatedHandlers,
                useSettingsUserUpdatedHandlers,
                useUserDeletedHandlers,
            ],
            {
                user: this,
                isPrivate: false,
            }
        );
    }
}

registerModel(User);

export type TModel = User;
export const Model = User;

export const filterValidUserUIDs = (users: User[]): string[] => {
    return users.filter((user) => user.isValidUser()).map((user) => user.uid);
};
