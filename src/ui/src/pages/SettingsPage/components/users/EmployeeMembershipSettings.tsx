import Button from "@/components/base/Button";
import Checkbox from "@/components/base/Checkbox";
import Input from "@/components/base/Input";
import { api } from "@/core/helpers/Api";
import { useAppSetting } from "@/core/providers/AppSettingProvider";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

type MembershipSettings = {
    issuer: string;
    configured: boolean;
    email_domains: string[];
    revision: number;
    group_uids: string[];
    groups: { uid: string; display_name: string; external_id: string | null; issuer: string; source: string }[];
};

export default function EmployeeMembershipSettings() {
    const [t] = useTranslation();
    const { currentUser } = useAppSetting();
    const isAdmin = currentUser.useField("is_admin");
    const [settings, setSettings] = useState<MembershipSettings>();
    const [selected, setSelected] = useState<string[]>([]);
    const [emailDomains, setEmailDomains] = useState("");
    const [busy, setBusy] = useState(false);
    const [messageKey, setMessageKey] = useState("");

    useEffect(() => {
        if (!isAdmin) return;
        const abort = new AbortController();
        api.get("/settings/employee-membership", { signal: abort.signal })
            .then(({ data }) => {
                setSettings(data);
                setSelected(data.group_uids);
                setEmailDomains(data.email_domains.join(", "));
            })
            .catch(() => {
                if (!abort.signal.aborted) setMessageKey("settings.Membership settings failed");
            });
        return () => abort.abort();
    }, [isAdmin]);

    if (!isAdmin) return null;
    const domains = [...new Set(emailDomains.split(/[\s,]+/).filter(Boolean))];
    const hasChanges = !!settings && (
        selected.length !== settings.group_uids.length ||
        selected.some((uid) => !settings.group_uids.includes(uid)) ||
        domains.join(",") !== settings.email_domains.join(",")
    );
    const save = async () => {
        if (busy || !hasChanges) return;
        setBusy(true);
        setMessageKey("");
        try {
            const { data } = await api.put("/settings/employee-membership", { group_uids: selected, email_domains: domains, revision: settings?.revision });
            setSettings(data);
            setSelected(data.group_uids);
            setEmailDomains(data.email_domains.join(", "));
            setMessageKey("settings.Membership settings saved");
        } catch {
            setMessageKey("settings.Membership settings failed");
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="mb-6 rounded-lg border border-border p-4" aria-labelledby="employee-membership-title">
            <h2 id="employee-membership-title" className="text-lg font-semibold">
                {t("settings.platformOperators.title")}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">{t("settings.platformOperators.guidance")}</p>
            {settings && (
                <>

                    {!settings.groups.length && <p className="mt-3 text-sm">{t("settings.platformOperators.empty")}</p>}
                    <div className="my-3 grid gap-2 sm:grid-cols-2">
                        {settings.groups.map((group) => (
                            <label key={group.uid} className="flex cursor-pointer items-start gap-3 rounded-md border border-border p-3">
                                <Checkbox
                                    disabled={busy}
                                    checked={selected.includes(group.uid)}
                                    aria-label={group.display_name}
                                    onCheckedChange={(checked) =>
                                        setSelected((ids) => (checked ? [...ids, group.uid] : ids.filter((uid) => uid !== group.uid)))
                                    }
                                />
                                <span className="min-w-0">
                                    <span className="block text-sm font-medium">{group.display_name}</span>
                                    <span className="block break-all text-xs text-muted-foreground">
                                        {t("settings.Group ID")}: {group.uid}
                                    </span>
                                    {group.issuer && <span className="block break-all text-xs text-muted-foreground">{group.issuer}</span>}
                                    {group.external_id && (
                                        <span className="block break-all text-xs text-muted-foreground">
                                            {t("settings.External group ID")}: {group.external_id}
                                        </span>
                                    )}
                                </span>
                            </label>
                        ))}
                    </div>
                    <label className="mb-3 block space-y-1">
                        <span>{t("settings.platformOperators.domains")}</span>
                        <Input value={emailDomains} disabled={busy} onChange={(event) => setEmailDomains(event.target.value)} />
                    </label>
                    <Button
                        aria-label={`${t("common.Save")} · ${t("settings.platformOperators.title")}`}
                        disabled={busy || !hasChanges}
                        onClick={save}
                    >
                        {t("common.Save")}
                    </Button>
                </>
            )}
            {messageKey && (
                <p role="status" className="mt-2 text-sm">
                    {t(messageKey)}
                </p>
            )}
        </section>
    );
}
