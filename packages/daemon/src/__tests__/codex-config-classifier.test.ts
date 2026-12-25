import { expect, test } from 'bun:test'
import { classifyCodexConfig } from '../usage/launch-scope.js'

const fixture = `model = "fixture"
model_reasoning_effort = "medium"
service_tier = "fast"
approvals_reviewer = "user"
notify = ["fixture", "arg"]
[projects."/tmp/fixture"]
trust_level = "trusted"
[notice]
hide_rate_limit_model_nudge = true
[notice.model_migrations]
old = "new"
[mcp_servers.fixture]
command = "fixture"
args = ["arg"]
startup_timeout_sec = 10
[mcp_servers.fixture.env]
CODEX_HOME = "/fixture"
[mcp_servers.fixture.tools.fixture]
approval_mode = "approve"
[hooks.state.fixture]
trusted_hash = "fixture"
[tui]
screen_reader_detection_done = true
[tui.model_availability_nux]
fixture = 1
[desktop]
followUpQueueMode = "queue"
[marketplaces.fixture]
source = "fixture"
source_type = "git"
[plugins.fixture]
enabled = true
`
test('accepts owner shape and empty default', () => {
 expect(classifyCodexConfig(fixture).ok).toBe(true)
 expect(classifyCodexConfig('').ok).toBe(true)
})
for (const key of ['model_provider','model_providers','openai_base_url','chatgpt_base_url','oss_provider']) test(`refuses provider ${key}`, () => expect(classifyCodexConfig(`${key} = "fixture"`)).toEqual({ok:false,reason:'codex_provider_override'}))
for (const key of ['profile','profiles']) test(`refuses profile ${key}`, () => expect(classifyCodexConfig(`${key} = "fixture"`)).toEqual({ok:false,reason:'codex_profile_override'}))
for (const key of ['cli_auth_credentials_store','forced_login_method','forced_chatgpt_workspace_id','api_key']) test(`refuses credentials ${key}`, () => expect(classifyCodexConfig(`${key} = "fixture"`)).toEqual({ok:false,reason:'codex_credential_override'}))
test('refuses unknown nested fields and credentials outside MCP env', () => {
 expect(classifyCodexConfig('[notice]\nunknown = true')).toEqual({ok:false,reason:'codex_config_unknown_key'})
 expect(classifyCodexConfig('[unknown]\napi_key = "fixture"')).toEqual({ok:false,reason:'codex_credential_override'})
 expect(classifyCodexConfig('[notice]\napi_key = "fixture"')).toEqual({ok:false,reason:'codex_credential_override'})
 expect(classifyCodexConfig('[env]\nCODEX_HOME = "fixture"').ok).toBe(false)
})
test('enforces bounded types', () => {
 for (const input of ['model = 2','notify = [1]',`model = "${'x'.repeat(4097)}"`,`notify = [${Array(129).fill('"x"').join(',')}]`, `[notice.model_migrations]\n${Array.from({length:257},(_,i)=>`k${i} = "x"`).join('\n')}`]) expect(classifyCodexConfig(input)).toEqual({ok:false,reason:'codex_config_type'})
 expect(classifyCodexConfig('[broken')).toEqual({ok:false,reason:'codex_config_parse'})
})
