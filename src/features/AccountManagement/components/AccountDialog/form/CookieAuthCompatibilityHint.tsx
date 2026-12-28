import { ChevronDown } from "lucide-react"
import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "~/components/ui/collapsible"

/** Explains compatibility without claiming that any stored credential is valid. */
export function CookieAuthCompatibilityHint({
  hasAccessToken,
  description,
  supportsValidation = false,
  recovery = false,
  recoveryAction,
}: {
  hasAccessToken: boolean
  description?: string
  supportsValidation?: boolean
  recovery?: boolean
  recoveryAction?: ReactNode
}) {
  const { t } = useTranslation("accountDialog")
  const [open, setOpen] = useState(false)
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="flex flex-wrap items-center justify-between gap-density-2">
        <CollapsibleTrigger className="flex min-w-0 items-center gap-density-1 rounded-sm py-density-1 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          <span>{t("cookieValidation.help")}</span>
          <ChevronDown
            className={
              open ? "h-3.5 w-3.5 shrink-0 rotate-180" : "h-3.5 w-3.5 shrink-0"
            }
            aria-hidden="true"
          />
        </CollapsibleTrigger>
        {recoveryAction}
      </div>
      <CollapsibleContent className="mt-density-2 space-y-density-2 border-l-2 border-border pl-3 leading-relaxed">
        {description && (
          <p className="text-xs text-muted-foreground">{description}</p>
        )}
        <p className="text-xs text-muted-foreground">
          {t("cookieValidation.compatibilityExplanation")}
        </p>
        {hasAccessToken && (
          <p className="text-xs text-muted-foreground">
            {t("cookieValidation.savedTokenExplanation")}
          </p>
        )}
        {supportsValidation && (
          <p className="text-xs text-muted-foreground">
            {t("cookieValidation.verificationGuide")}
          </p>
        )}
        {recovery && (
          <p className="text-xs text-muted-foreground">
            {t("login.recoveryGuideDescription")}
          </p>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
