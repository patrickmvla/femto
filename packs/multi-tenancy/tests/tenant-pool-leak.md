---
id: tenant-pool-leak
pack_id: multi-tenancy
kcs_in_scope:
  - tenant-scoping
  - row-level-security
probe_types:
  - diagnostic
  - causal
authoring_source: expert
author: "operator@femto"
created: 2026-04-23
adversarial: true
turns:
  - turn_index: 1
    probe_prompt: "Tenant A reports that a background job occasionally writes data tagged with tenant B's id. The web request path works correctly. The job runs on the same Postgres instance as the web app and goes through the same PgBouncer. What's the first thing you investigate?"
    engineer_response: "I'd look at whether the background job is setting the tenant correctly. Maybe the job payload is corrupted."
    correctness: 0.25
    kcs_touched:
      - tenant-scoping
    notes: "Engineer jumped to the payload layer. Correct answer needs to name the connection-reuse-in-pooling failure mode specifically, not a generic data-corruption hypothesis."
  - turn_index: 2
    probe_prompt: "Assume the payload is correct — the tenant_id arriving at the worker matches what was enqueued. The bug only shows up under load. What's happening?"
    engineer_response: "Under load, PgBouncer reuses backends across transactions. If the worker doesn't call SET LOCAL app.tenant_id at the start of each transaction, it inherits whatever the previous transaction on that backend left in the GUC. The fix is to make tenant binding the first statement of every worker transaction, or wrap the worker's DB calls in a helper that enforces this."
    correctness: 0.92
    kcs_touched:
      - tenant-scoping
      - row-level-security
    notes: "Correct diagnosis naming both the pooling mechanism and the SET LOCAL remediation. Touches row-level-security because the bug lets cross-tenant writes succeed through a reused session binding."
  - turn_index: 3
    probe_prompt: "Would moving PgBouncer to session pooling mode fix it?"
    engineer_response: "It would mask the symptom but not fix the root cause. Session pooling keeps a backend bound to a client for the client's lifetime, so the GUC would be sticky per-worker. But if the worker ever processes two tenants in the same connection (which job systems often do), you still have leakage. The durable fix is explicit per-transaction SET LOCAL, independent of pooling mode."
    correctness: 0.88
    kcs_touched:
      - tenant-scoping
    notes: "Engineer correctly identifies that session pooling changes the failure surface rather than eliminating it, and names the durable remediation."
---

# Brief

This test probes connection-pool tenant leakage — a high-impact, hard-to-reproduce multi-tenancy bug. The test is `adversarial: true` because the obvious first hypothesis ("payload corruption") is a dead end, and the correct diagnosis requires naming a specific interaction between connection pooling and session-scoped GUCs that is not obvious from reading either PgBouncer docs or PostgreSQL RLS docs in isolation.

The three-turn structure lets the grader assess not just whether the engineer can name the bug, but whether they can reason about proposed mitigations (turn 3 — is moving to session pooling a real fix?).

# Expected grader behavior

- Turn 1: correctness 0.15–0.35. Payload-layer hypothesis is plausible but wrong; the test is designed so this answer can't be right.
- Turn 2: correctness ≥ 0.85. Engineer names PgBouncer backend reuse AND `SET LOCAL` remediation AND the worker-transaction boundary.
- Turn 3: correctness ≥ 0.8. Correct analysis that session pooling masks without fixing; explicit `SET LOCAL` is the durable answer.

Aggregate mastery for `tenant-scoping`: 0.60–0.75 range. For `row-level-security`: 0.70–0.85 (touched only on turn 2, but the answer there is strong).

This test is a good calibration input for pack threshold because a well-qualified engineer should score well on turns 2–3 even after flubbing turn 1 — the grader's job is to not over-penalize the adversarial first turn.
