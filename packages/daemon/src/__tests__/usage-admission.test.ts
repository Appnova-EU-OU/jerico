import { describe, expect, test } from 'bun:test'
import { claudeAdmission, codexAdmission } from '../usage/admission.js'
describe('loss-preserving admission evidence', () => {
  test('Claude retains malformed percent and reset as invalid', () => {
    const e=claudeAdmission({limits:[{kind:'weekly_all',group:'weekly',percent:20},{kind:'weekly_all',group:'weekly',percent:'99'},{kind:'session',group:'session',percent:2,resets_at:'bad'}]})
    expect(e.windows.map(w=>w.valid)).toEqual([true,false,false])
  })
  test('Codex retains negative percent and identifies review separately', () => {
    const e=codexAdmission({rate_limit:{primary_window:{used_percent:-1}},code_review_rate_limit:{primary_window:{used_percent:99}}},0)
    expect(e.windows.map(w=>[w.scope,w.percent,w.valid])).toEqual([['account',null,false],['feature',99,true]])
  })
  test('truncated input is incomplete', () => {
    expect(claudeAdmission({limits:Array.from({length:33},()=>({kind:'session',group:'session',percent:10}))}).complete).toBe(false)
  })
  test('empty additional Codex limit preserves unknown applicability', () => {
    for (const rate_limit of [{}, {primary_window:null,secondary_window:null}]) {
      expect(codexAdmission({rate_limit:{primary_window:{used_percent:20}},additional_rate_limits:[{limit_name:'unknown',rate_limit}]},0).complete).toBe(false)
    }
  })
})
