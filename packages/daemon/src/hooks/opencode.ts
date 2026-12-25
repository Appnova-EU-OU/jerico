import path from 'node:path'
import { getOpenCodeConfigDir } from '../profile.js'
import {
  DESCRIPTOR_ENV_VAR,
  DESCRIPTOR_FIELD_TOKEN,
  DESCRIPTOR_FIELD_URL,
  HEADER_AGENT_ID,
  HEADER_EVENT_TOKEN,
  HEADER_EVENT_NAME,
  EVENT_TOKEN_ENV_VAR,
  HEADER_INSTANCE_ID,
  HEADER_PROTOCOL,
  HEADER_PROTOCOL_VERSION,
  HEADER_TOKEN,
  HEADER_HOOK_SOURCE,
  HEADER_HOOK_PID,
  HOOK_PROTOCOL,
  HOOK_PROTOCOL_VERSION,
  PROVIDER_EVENT_FIELD,
  PROVIDER_EVENT_TURN_ENDED,
  PROVIDER_EVENT_TURN_FAILED,
  PROVIDER_SESSION_FIELD,
} from './protocol.js'

export const OPENCODE_HOOK_PLUGIN_FILENAME = 'jerico-hook.js'

export function getOpenCodePluginPath(): string {
  return path.join(getOpenCodeConfigDir(), 'plugin', OPENCODE_HOOK_PLUGIN_FILENAME)
}

/** Render a standalone ESM plugin. All wire names and values are sourced from
 * protocol.ts here instead of being independently duplicated in the artifact. */
export function renderOpenCodePlugin(): string {
  return `import { readFileSync } from "node:fs"

const DESCRIPTOR_ENV_VAR = ${JSON.stringify(DESCRIPTOR_ENV_VAR)}
const DESCRIPTOR_FIELD_URL = ${JSON.stringify(DESCRIPTOR_FIELD_URL)}
const DESCRIPTOR_FIELD_TOKEN = ${JSON.stringify(DESCRIPTOR_FIELD_TOKEN)}
const PROVIDER_EVENT_FIELD = ${JSON.stringify(PROVIDER_EVENT_FIELD)}
const PROVIDER_SESSION_FIELD = ${JSON.stringify(PROVIDER_SESSION_FIELD)}

function sessionIdOf(event) {
  const properties = event && typeof event === "object" && event.properties && typeof event.properties === "object"
    ? event.properties
    : {}
  const value = properties.sessionID ?? properties.sessionId ?? properties.session_id
  return typeof value === "string" && value.length <= 128 ? value : undefined
}

async function postTurn(providerEvent, event) {
  const descriptorPath = process.env[DESCRIPTOR_ENV_VAR]
  const panelId = process.env.BRIDGE_PANEL_ID
  const instanceId = process.env.BRIDGE_PANEL_INSTANCE_ID
  if (!descriptorPath || !panelId || !instanceId) return

  let descriptor
  try {
    descriptor = JSON.parse(readFileSync(descriptorPath, "utf8"))
  } catch {
    return
  }
  const url = descriptor?.[DESCRIPTOR_FIELD_URL]
  const token = descriptor?.[DESCRIPTOR_FIELD_TOKEN]
  if (typeof url !== "string" || typeof token !== "string" || !url || !token) return

  const sessionId = sessionIdOf(event)
  const body = {
    [PROVIDER_EVENT_FIELD]: providerEvent,
    ...(sessionId === undefined ? {} : { [PROVIDER_SESSION_FIELD]: sessionId }),
  }

  // Fire-and-forget by contract: provider/model failure or an unreachable
  // daemon endpoint must never hold OpenCode's event callback or process open.
  await fetch(url, {
    method: "POST",
    headers: {
      ${JSON.stringify(HEADER_EVENT_TOKEN)}: process.env[${JSON.stringify(EVENT_TOKEN_ENV_VAR)}] || "",
      ${JSON.stringify(HEADER_HOOK_SOURCE)}: "process",
      ${JSON.stringify(HEADER_HOOK_PID)}: String(process.pid),
      ${JSON.stringify(HEADER_PROTOCOL)}: ${JSON.stringify(HOOK_PROTOCOL)},
      ${JSON.stringify(HEADER_PROTOCOL_VERSION)}: ${JSON.stringify(String(HOOK_PROTOCOL_VERSION))},
      ${JSON.stringify(HEADER_AGENT_ID)}: panelId,
      ${JSON.stringify(HEADER_INSTANCE_ID)}: instanceId,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(1000),
  }).catch(() => {})
}

// This synchronous request uses the process's own event token, never the
// daemon-wide descriptor credential used by the legacy idle/error helper.
async function postRules(eventName, sessionID, source = "startup") {
  try {
    const panelId = process.env.BRIDGE_PANEL_ID
    const instanceId = process.env.BRIDGE_PANEL_INSTANCE_ID
    const eventToken = process.env[${JSON.stringify(EVENT_TOKEN_ENV_VAR)}]
    const descriptorPath = process.env[DESCRIPTOR_ENV_VAR]
    if (!panelId || !instanceId || !eventToken || !descriptorPath) throw new Error("missing scoped identity")
    const descriptor = JSON.parse(readFileSync(descriptorPath, "utf8"))
    const response = await fetch(descriptor[DESCRIPTOR_FIELD_URL], {
      method: "POST",
      headers: {
        ${JSON.stringify(HEADER_EVENT_TOKEN)}: eventToken,
        ${JSON.stringify(HEADER_HOOK_SOURCE)}: "process",
        ${JSON.stringify(HEADER_HOOK_PID)}: String(process.pid),
        ${JSON.stringify(HEADER_PROTOCOL)}: ${JSON.stringify(HOOK_PROTOCOL)},
        ${JSON.stringify(HEADER_PROTOCOL_VERSION)}: ${JSON.stringify(String(HOOK_PROTOCOL_VERSION))},
        ${JSON.stringify(HEADER_AGENT_ID)}: panelId,
        ${JSON.stringify(HEADER_INSTANCE_ID)}: instanceId,
        ${JSON.stringify(HEADER_EVENT_NAME)}: eventName,
        "content-type": "application/json",
      },
      body: JSON.stringify({ [PROVIDER_EVENT_FIELD]: eventName, [PROVIDER_SESSION_FIELD]: sessionID, source }),
      signal: AbortSignal.timeout(2000),
    })
    if (!response.ok) throw new Error("rules endpoint " + response.status)
    return await response.json()
  } catch (error) {
    console.warn("[jerico] rules fetch failed", String(error))
    return undefined
  }
}

export default async function jericoOpenCodePlugin() {
  let reset = Promise.resolve()
  let warnedSystemShape = false
  return {
    "experimental.chat.system.transform": async (input, output) => {
      await reset
      if (!Array.isArray(output?.system)) {
        if (!warnedSystemShape) {
          warnedSystemShape = true
          console.warn("[jerico] rules unavailable: system transform output.system is not an array")
        }
        await postRules("RulesUnavailable", input.sessionID)
        return
      }
      const response = await postRules("RulesTransform", input.sessionID)
      const text = response?.rules?.text
      if (typeof text === "string" && text.length > 0) output.system.push(text)
      else console.warn("[jerico] rules unavailable for system transform")
    },
    event: async ({ event }) => {
      if (event?.type === "session.compacted") {
        reset = reset.then(() => postRules("ContextReset", sessionIdOf(event), "compact")).then(() => {})
        await reset
      } else if (event?.type === "session.idle") {
        void postTurn(${JSON.stringify(PROVIDER_EVENT_TURN_ENDED)}, event)
      } else if (event?.type === "session.error") {
        void postTurn(${JSON.stringify(PROVIDER_EVENT_TURN_FAILED)}, event)
      }
    },
  }
}
`
}
