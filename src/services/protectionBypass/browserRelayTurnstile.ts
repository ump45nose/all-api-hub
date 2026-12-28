import { safeRandomUUID } from "~/utils/core/identifier"
import { createLogger } from "~/utils/core/logger"

/**
 * Browser Relay protocol 2 async actions expose completed input, partial
 * failures and interrupted input separately. Never replay a dispatched click.
 * https://github.com/reliefeai/browser-relay
 */
const RELAY_ORIGIN = "http://127.0.0.1:18795"
const CLOUDFLARE_CHALLENGE_ORIGIN = "https://challenges.cloudflare.com"
const POLL_INTERVAL_MS = 400
const REQUEST_TIMEOUT_MS = 3_000
const ACTION_TIMEOUT_MS = 10_000
const FOCUS_SETTLE_TIMEOUT_MS = 2_000
const logger = createLogger("BrowserRelayTurnstile")

type RelayTab = { id: string; url: string }
type RelayFrame = { id: string; url: string }
type RelayObservation = {
  ok?: boolean
  code?: string
  url?: string
  background?: boolean
  frames?: RelayFrame[]
  snapshot?: string
}
type RelayTask = {
  id?: string
  status?: string
  results?: {
    type?: string
    clicked?: boolean
    focused?: boolean
    strategy?: string
  }[]
  interruptedAction?: { type?: string }
  error?: { code?: string }
}
type RelayActionReply = { ok?: boolean; code?: string; task?: RelayTask }
export type BrowserRelayTurnstileResult =
  | "clicked"
  | "already_clicked"
  | "click_failed"
  | "click_unknown"
  | "unavailable"
  | "not_found"
  | "ambiguous"

/**
 * Only safe protocol metadata is admitted; never snapshots, URLs with
 * queries, arbitrary error messages, account IDs or authentication payloads.
 */
export type BrowserRelayTurnstileDiagnostic = {
  stage:
    | "list_tabs"
    | "observe"
    | "focus"
    | "candidate"
    | "action_dispatch"
    | "action_result"
  code: string
  httpStatus?: number
  taskStatus?: string
  completedActions?: number
  strategy?: string
  taskId?: string
}

/** Safe code. */
function safeCode(value: unknown, fallback: string): string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value)
    ? value
    : fallback
}
/** Same page. */
function samePage(url: string, expected: URL): boolean {
  try {
    const candidate = new URL(url)
    return (
      candidate.origin === expected.origin &&
      candidate.pathname === expected.pathname
    )
  } catch {
    return false
  }
}
/** Cloudflare frames. */
function cloudflareFrames(observation: RelayObservation): Set<string> {
  return new Set(
    (observation.frames ?? [])
      .filter((frame) => {
        try {
          return new URL(frame.url).origin === CLOUDFLARE_CHALLENGE_ORIGIN
        } catch {
          return false
        }
      })
      .map((frame) => frame.id),
  )
}
/** Checkbox refs. */
function checkboxRefs(observation: RelayObservation): string[] {
  const frames = cloudflareFrames(observation)
  return (observation.snapshot ?? "").split("\n").flatMap((line) => {
    const match = line.match(/\[([^\]]+)\]\s+checkbox\b.*\bframe=([\w-]+)/)
    if (!match?.[1] || !match[2] || !frames.has(match[2])) return []
    if (/\bdisabled=true\b/.test(line) || /\bchecked="true"/.test(line))
      return []
    return [match[1]]
  })
}
/** Has checked cloudflare checkbox. */
function hasCheckedCloudflareCheckbox(observation: RelayObservation): boolean {
  const frames = cloudflareFrames(observation)
  return (observation.snapshot ?? "").split("\n").some((line) => {
    const match = line.match(/\bcheckbox\b.*\bframe=([\w-]+)/)
    return Boolean(
      match?.[1] && frames.has(match[1]) && /\bchecked="true"/.test(line),
    )
  })
}

/** Relay request. */
async function relayRequest<T>(
  path: string,
  signal: AbortSignal,
  body?: object,
) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal.addEventListener("abort", abort, { once: true })
  if (signal.aborted) abort()
  const timeout = setTimeout(abort, REQUEST_TIMEOUT_MS)
  let httpStatus: number | undefined
  try {
    const response = await fetch(`${RELAY_ORIGIN}${path}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    })
    httpStatus = response.status
    // Non-2xx bodies contain the protocol's structured rejection code.
    return { data: (await response.json()) as T, httpStatus }
  } catch {
    return {
      data: null,
      httpStatus,
      failure: signal.aborted
        ? "aborted"
        : controller.signal.aborted
          ? "timeout"
          : "relay_request_failed",
    }
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener("abort", abort)
  }
}

/** A missing local tool leaves the normal extension verification flow in charge. */
export async function isBrowserRelayAvailable(): Promise<boolean> {
  const result = await relayRequest<{ ok?: boolean; tabs?: RelayTab[] }>(
    "/api/tabs",
    new AbortController().signal,
  )
  return result.data?.ok === true && Array.isArray(result.data.tabs)
}

// These protocol errors occur during target resolution/preparation, before
// mouse input. Other interrupted click failures remain unknown, including a
// cancellation after mousePressed but before mouseReleased.
const BEFORE_INPUT_ERRORS = new Set([
  "stale_ref",
  "element_not_found",
  "element_not_visible",
  "element_disabled",
  "element_obscured",
  "element_unstable",
  "invalid_target",
  "needs_foreground",
  "invalid_request",
  "invalid_task_id",
  "protocol_mismatch",
  "tab_owned",
  "session_owned",
  "tab_not_found",
])
/** Classify action. */
function classifyAction(
  reply: RelayActionReply | null,
): BrowserRelayTurnstileResult | null {
  const task = reply?.task
  if (
    task?.results?.some(
      (result) => result.type === "click" && result.clicked === true,
    )
  )
    return "clicked"
  const code = task?.error?.code ?? reply?.code
  if (code && BEFORE_INPUT_ERRORS.has(code)) return "click_failed"
  if (task && ["failed", "cancelled"].includes(task.status ?? "")) {
    return task.interruptedAction?.type === "focus"
      ? "click_failed"
      : "click_unknown"
  }
  if (task?.status === "completed") return "click_unknown"
  if (reply?.ok === false) return "click_unknown"
  return null
}

/** Click turnstile with browser relay. */
export async function clickTurnstileWithBrowserRelay(params: {
  pageUrl: string
  signal: AbortSignal
  timeoutMs?: number
  onDiagnostic?: (event: BrowserRelayTurnstileDiagnostic) => void
  /**
   * Only use the exact new task tab that this same extension created for a
   * native OAuth recovery. This avoids depending on Relay's sometimes stale
   * tab title/URL index, and never clicks a checkbox in a user-owned tab.
   */
  preferredTaskTabId?: string
}): Promise<BrowserRelayTurnstileResult> {
  let expected: URL
  try {
    expected = new URL(params.pageUrl)
  } catch {
    return "not_found"
  }
  if (expected.protocol !== "https:") return "not_found"
  const emit = (event: BrowserRelayTurnstileDiagnostic) => {
    logger.info("Turnstile automation stage", {
      origin: expected.origin,
      ...event,
    })
    try {
      params.onDiagnostic?.(event)
    } catch {
      /* Diagnostics cannot alter execution. */
    }
  }
  const deadline = Date.now() + (params.timeoutMs ?? 20_000)
  const focusedTabs = new Map<string, number>()
  while (!params.signal.aborted && Date.now() < deadline) {
    const listed = await relayRequest<{
      ok?: boolean
      code?: string
      tabs?: RelayTab[]
    }>("/api/tabs", params.signal)
    if (!listed.data?.ok || !Array.isArray(listed.data.tabs)) {
      emit({
        stage: "list_tabs",
        code: safeCode(
          listed.data?.code ?? listed.failure,
          "relay_unavailable",
        ),
        httpStatus: listed.httpStatus,
      })
      return "unavailable"
    }
    const preferred = params.preferredTaskTabId
    const tabs = listed.data.tabs.filter((tab) =>
      preferred ? tab.id === preferred : samePage(tab.url, expected),
    )
    if (!tabs.length) {
      emit({ stage: "list_tabs", code: "page_not_attached" })
      return preferred ? "unavailable" : "not_found"
    }
    const candidates: { tabId: string; ref: string; background: boolean }[] = []
    let checked = false
    for (const tab of tabs) {
      const observed = await relayRequest<RelayObservation>(
        "/api/observe",
        params.signal,
        { tabId: tab.id, maxLength: 20_000 },
      )
      const observation = observed.data
      if (!observation?.ok) {
        emit({
          stage: "observe",
          code: safeCode(
            observation?.code ?? observed.failure,
            "observation_failed",
          ),
          httpStatus: observed.httpStatus,
        })
        return "unavailable"
      }
      if (!observation.url || !samePage(observation.url, expected)) continue
      checked ||= hasCheckedCloudflareCheckbox(observation)
      for (const ref of checkboxRefs(observation))
        candidates.push({
          tabId: tab.id,
          ref,
          background: observation.background === true,
        })
    }
    if (candidates.length > 1) {
      emit({ stage: "candidate", code: "multiple_checkboxes" })
      return "ambiguous"
    }
    const candidate = candidates[0]
    if (candidate) {
      if (params.signal.aborted) return "not_found"
      if (candidate.background) {
        const focusedAt = focusedTabs.get(candidate.tabId)
        if (focusedAt !== undefined) {
          // Chrome acknowledges window activation before the page visibility
          // event reaches a background widget. Observe that transition without
          // dispatching another focus or replaying any input.
          if (Date.now() - focusedAt < FOCUS_SETTLE_TIMEOUT_MS) {
            await new Promise((resolve) =>
              setTimeout(resolve, POLL_INTERVAL_MS),
            )
            continue
          }
          emit({ stage: "focus", code: "foreground_changed" })
          return "click_failed"
        }
        // Focus is read-only with respect to site data. Resolve a NEW snapshot
        // afterwards: waking a background widget can invalidate its old ref.
        const focused = await relayRequest<RelayActionReply>(
          "/api/actions",
          params.signal,
          {
            tabId: candidate.tabId,
            timeoutMs: REQUEST_TIMEOUT_MS,
            observe: "none",
            actions: [{ type: "focus" }],
          },
        )
        if (
          focused.data?.task?.status !== "completed" ||
          !focused.data.task.results?.some(
            (item) => item.type === "focus" && item.focused === true,
          )
        ) {
          emit({
            stage: "focus",
            code: safeCode(
              focused.data?.task?.error?.code ??
                focused.data?.code ??
                focused.failure,
              "focus_unconfirmed",
            ),
            httpStatus: focused.httpStatus,
          })
          return "click_failed"
        }
        focusedTabs.set(candidate.tabId, Date.now())
        emit({ stage: "focus", code: "focused_reobserve" })
        continue
      }
      const taskId = `job_${safeRandomUUID()}`
      if (!/^job_[\w-]{36}$/.test(taskId)) {
        emit({ stage: "candidate", code: "task_id_unavailable" })
        return "click_failed"
      }
      emit({ stage: "action_dispatch", code: "dispatching", taskId })
      // Async acknowledgement avoids cancelling a still-running mouse action
      // when a synchronous HTTP request hits the short transport timeout.
      const actionDeadline = Date.now() + ACTION_TIMEOUT_MS
      let response = await relayRequest<RelayActionReply>(
        "/api/actions",
        params.signal,
        {
          taskId,
          tabId: candidate.tabId,
          async: true,
          timeoutMs: ACTION_TIMEOUT_MS,
          observe: "none",
          actions: [{ type: "click", target: { ref: candidate.ref } }],
        },
      )
      while (true) {
        const task = response.data?.task
        if (task?.id && task.id !== taskId) {
          emit({ stage: "action_result", code: "task_id_mismatch", taskId })
          return "click_unknown"
        }
        const result = classifyAction(response.data)
        if (result) {
          const clicked = task?.results?.find(
            (item) => item.type === "click" && item.clicked === true,
          )
          emit({
            stage: "action_result",
            code: safeCode(task?.error?.code ?? response.data?.code, result),
            taskId,
            httpStatus: response.httpStatus,
            taskStatus: safeCode(task?.status, "unknown"),
            completedActions: task?.results?.length ?? 0,
            ...(clicked?.strategy
              ? { strategy: safeCode(clicked.strategy, "unknown") }
              : {}),
          })
          return result
        }
        if (params.signal.aborted || Date.now() >= actionDeadline) {
          // Cancel pending input and inspect what completed. Cancellation is
          // not proof that an already dispatched input was undone.
          const cancelled = await relayRequest<RelayActionReply>(
            `/api/tasks/${taskId}/cancel`,
            new AbortController().signal,
            {},
          )
          const finalResult = classifyAction(cancelled.data) ?? "click_unknown"
          emit({
            stage: "action_result",
            code: params.signal.aborted ? "action_aborted" : "action_timeout",
            taskId,
            taskStatus: safeCode(cancelled.data?.task?.status, "unknown"),
            completedActions: cancelled.data?.task?.results?.length ?? 0,
          })
          return finalResult
        }
        // Recover a lost acknowledgement through the caller-generated task ID;
        // never resend /api/actions, even when the task lookup fails.
        if (response.data)
          await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
        response = await relayRequest<RelayActionReply>(
          `/api/tasks/${taskId}`,
          params.signal,
        )
        if (!response.data || response.data.code === "task_not_found") {
          emit({
            stage: "action_result",
            code: safeCode(
              response.data?.code ?? response.failure,
              "action_result_unknown",
            ),
            taskId,
            httpStatus: response.httpStatus,
          })
          return "click_unknown"
        }
      }
    }
    if (checked) {
      emit({ stage: "candidate", code: "checkbox_already_checked" })
      return "already_clicked"
    }
    await new Promise((resolve) =>
      setTimeout(
        resolve,
        Math.max(0, Math.min(POLL_INTERVAL_MS, deadline - Date.now())),
      ),
    )
  }
  emit({
    stage: "candidate",
    code: params.signal.aborted ? "aborted_before_click" : "checkbox_not_found",
  })
  return "not_found"
}
