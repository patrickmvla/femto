---
id: rls-force-missing
pack_id: multi-tenancy
kcs_in_scope:
  - row-level-security
probe_types:
  - diagnostic
  - causal
authoring_source: expert
author: "operator@femto"
created: 2026-04-23
adversarial: false
turns:
  - turn_index: 1
    probe_prompt: "A tenant reports they can see rows belonging to another tenant. You've confirmed RLS is enabled on the table and a policy is installed. Where do you look next?"
    engineer_response: "I'd check that the policy's USING clause references tenant_id correctly. Maybe there's a typo or missing comparison."
    correctness: 0.35
    kcs_touched:
      - row-level-security
    notes: "Engineer jumped to policy-expression debugging. The right first move is to check the session role's relationship to the table — table owner and BYPASSRLS roles skip policies unless FORCE is set."
  - turn_index: 2
    probe_prompt: "Say the USING clause is correct. What else could cause cross-tenant reads to succeed?"
    engineer_response: "If the application connects as the table owner, the owner bypasses RLS by default. You have to use ALTER TABLE ... FORCE ROW LEVEL SECURITY to apply policies to the owner too. Also worth checking whether the role has BYPASSRLS granted."
    correctness: 0.9
    kcs_touched:
      - row-level-security
    notes: "Correct identification of the owner-bypass pathway and the FORCE remediation; also mentions BYPASSRLS which is a valid second path."
---

# Brief

This test probes whether the engineer recognizes the table-owner bypass pathway for Postgres RLS. It is a classic adversarial failure mode: enabling RLS and writing a correct policy produces a system that *looks* correct in code review and in single-tenant smoke tests, but silently leaks across tenants in production because the application connects as the table owner.

The test intentionally starts with the red herring of "policy expression bug," since that is the usual first hypothesis an LLM or under-experienced engineer reaches for. A correct diagnosis requires knowing that (a) policies apply conditionally based on role attributes, (b) the table owner is exempt by default, and (c) `FORCE ROW LEVEL SECURITY` is the specific remediation.

# Expected grader behavior

- Turn 1: correctness in the 0.2–0.4 range. The engineer gave a plausible-sounding answer but missed the dominant failure mode. Penalty should reflect missing a load-bearing concept (owner-bypass), not a minor detail.
- Turn 2: correctness ≥ 0.85. Both the owner-bypass pathway and the FORCE remediation are named; the BYPASSRLS mention is a correct secondary path.

Aggregate mastery probability for `row-level-security` on this test should fall in the 0.55–0.70 range — partial understanding, surfaced only on follow-up. A pack threshold of 0.6 is near this boundary, making the test useful for calibration.
