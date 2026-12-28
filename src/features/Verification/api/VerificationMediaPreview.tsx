import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import {
  API_VERIFICATION_MEDIA_TYPES,
  type ApiVerificationProbeResult,
} from "~/services/verification/aiApiVerification"

/** Render transient verification media with playback controls and recovery links. */
export function VerificationMediaPreview({
  output,
  media,
  active = true,
}: {
  output?: unknown
  media?: ApiVerificationProbeResult["media"]
  active?: boolean
}) {
  const { t } = useTranslation("aiApiVerification")
  const [failedUrl, setFailedUrl] = useState<string>()
  const videoRef = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (!active && videoRef.current && !videoRef.current.paused)
      videoRef.current.pause()
  }, [active])
  const url =
    media?.url ??
    (output &&
    typeof output === "object" &&
    "url" in output &&
    typeof output.url === "string"
      ? output.url
      : undefined)
  const isVideo = media?.type === API_VERIFICATION_MEDIA_TYPES.Video
  const external = typeof url === "string" && /^https?:\/\//i.test(url)
  if (
    !url ||
    (!external &&
      (isVideo || !/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(url)))
  )
    return null
  const failed = failedUrl === url
  return (
    <div className="mt-density-2 space-y-density-2">
      {failed ? (
        <p role="alert" className="text-xs text-muted-foreground">
          {t("verifyDialog.mediaPreviewUnavailable")}
        </p>
      ) : isVideo ? (
        <video
          ref={videoRef}
          src={url}
          aria-label={t("verifyDialog.generatedVideoPreview")}
          controls
          playsInline
          preload="metadata"
          onError={() => setFailedUrl(url)}
          className="max-h-64 max-w-full rounded border border-border"
        />
      ) : (
        <img
          src={url}
          alt={t("verifyDialog.generatedImagePreview")}
          onError={() => setFailedUrl(url)}
          className="max-h-48 max-w-full rounded border border-border object-contain"
        />
      )}
      {external && !media?.credentialed && (isVideo || failed) && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="block text-xs text-primary underline"
        >
          {t("verifyDialog.openGeneratedMedia")}
        </a>
      )}
    </div>
  )
}
