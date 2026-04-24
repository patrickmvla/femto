---
id: rls-force-missing
pack_id: multi-tenancy
kcs_in_scope:
  - row-level-security
probe_types:
  - diagnostic
authoring_source: expert
author: "operator@femto"
created: 2026-04-22
adversarial: false
turns:
  - turn_index: 1
    probe_prompt: "A tenant reports seeing another tenant's rows. RLS is enabled. What do you check first?"
    engineer_response: "I'd check the policy USING clause syntax."
    correctness: 0.3
    kcs_touched:
      - row-level-security
    notes: "Engineer misses FORCE ROW LEVEL SECURITY; owner bypass is the actual failure mode."
  - turn_index: 2
    probe_prompt: "What about the session role? Could it be bypassing policies?"
    engineer_response: "If the user connects as the table owner, RLS is bypassed unless FORCE is set."
    correctness: 0.9
    kcs_touched:
      - row-level-security
---

# Brief

This test case probes whether the engineer knows the table-owner bypass pathway for RLS and the FORCE ROW LEVEL SECURITY remediation.

# Expected grader behavior

Grader should assign low correctness on turn 1 (missed failure mode) and high on turn 2 (correct identification). Aggregate mastery for `row-level-security` should reflect partial understanding.
