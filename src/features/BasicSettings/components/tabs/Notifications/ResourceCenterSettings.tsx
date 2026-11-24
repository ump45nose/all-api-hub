import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

import { Button, FormField, Input, Switch } from "~/components/ui"
import { RuntimeActionIds } from "~/constants/runtimeActions"
import { SETTINGS_ANCHORS } from "~/constants/settingsAnchors"
import { PreferenceSettingSection } from "~/features/BasicSettings/components/shared/PreferenceSettingSection"
import { accountQueries } from "~/services/accounts/accountStorage/accountQueries"
import {
  configureCenter,
  queueAccountObservations,
  readCenterOutbox,
  type CenterConfig,
} from "~/services/resourceCenter/outbox"
import { sendRuntimeActionMessage } from "~/utils/browser/runtimeMessages"

/** Presents Resource Center delivery configuration and pending errors. */
export default function ResourceCenterSettings() {
  const { t } = useTranslation("settings")
  const [config, setConfig] = useState<CenterConfig>({
      enabled: false,
      url: "",
      token: "",
    }),
    [pending, setPending] = useState(0),
    [last, setLast] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false)
  const read = async () => {
    const s = await readCenterOutbox()
    setConfig(s.config)
    setPending(s.events.length)
    setLast(s.lastAck || "")
    setError(s.error || s.policyError || "")
  }
  useEffect(() => {
    void read().catch((e) => setError(e.message))
  }, [])
  const run = async (sync: boolean) => {
    setBusy(true)
    try {
      await configureCenter(config)
      await queueAccountObservations(
        await accountQueries.getAllAccountsOrThrow(),
      )
      if (sync) {
        const result = await sendRuntimeActionMessage<{ ok: boolean }>({
          action: RuntimeActionIds.ResourceCenterSyncNow,
        })
        if (!result?.ok) throw new Error(t("common:status.failed"))
      }
      await read()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <PreferenceSettingSection
      id={SETTINGS_ANCHORS.AI_RESOURCE_CENTER}
      title={t("resourceCenter.title")}
      description={t("resourceCenter.description")}
      resetDisabled
      resetRequiresConfirmation={false}
      onReset={async () => ({ ok: true })}
    >
      <div className="space-y-density-4">
        <div className="flex items-center justify-between">
          <span>{t("resourceCenter.enabled")}</span>
          <Switch
            checked={config.enabled}
            onChange={(enabled) => setConfig({ ...config, enabled })}
          />
        </div>
        <FormField
          label={t("resourceCenter.url")}
          htmlFor="resource-center-url"
        >
          <Input
            id="resource-center-url"
            value={config.url}
            onChange={(e) => setConfig({ ...config, url: e.target.value })}
          />
        </FormField>
        <FormField
          label={t("resourceCenter.token")}
          htmlFor="resource-center-token"
        >
          <Input
            id="resource-center-token"
            type="password"
            value={config.token}
            onChange={(e) => setConfig({ ...config, token: e.target.value })}
          />
        </FormField>
        <p className="text-muted-foreground text-sm">
          {t("resourceCenter.pending", { count: pending })} ·{" "}
          {t("resourceCenter.lastAck", {
            time: last || t("resourceCenter.never"),
          })}
        </p>
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <div className="gap-density-2 flex">
          <Button disabled={busy} onClick={() => void run(false)}>
            {t("resourceCenter.save")}
          </Button>
          <Button
            disabled={busy || !config.enabled}
            onClick={() => void run(true)}
          >
            {t("resourceCenter.deliver")}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void read()}>
            {t("resourceCenter.refresh")}
          </Button>
        </div>
      </div>
    </PreferenceSettingSection>
  )
}
