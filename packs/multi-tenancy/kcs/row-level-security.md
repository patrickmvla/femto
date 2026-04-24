---
id: row-level-security
aliases: []
---

# Concept

Row-level security (RLS) is a PostgreSQL feature that restricts which rows in a table a given session can see or modify, based on the session's identity and context. In a multi-tenant application, RLS is the database-layer enforcement mechanism that makes cross-tenant data leakage structurally impossible — as long as the policies are correctly written, RLS is enabled, and the session role is subject to those policies.

RLS is not a replacement for authentication or authorization in the application layer. It is the final line of defense: if application-layer tenant filtering is accidentally skipped in a query (a forgotten `WHERE tenant_id = ?`, a raw-SQL adapter bypass, a new code path that doesn't use the ORM), RLS still prevents rows from the wrong tenant from being returned.

The security property RLS provides — *no query executed under a tenant-bound session can return rows from a different tenant* — holds only when every query in the system runs under a session role that is subject to the policies. A role that is exempt (e.g., the table owner, a superuser, or a role explicitly bypassing) defeats the entire mechanism silently.

# Invariants

- Every query that reads or writes a tenant-scoped table MUST execute under a session whose identity is bound to exactly one tenant, and that identity MUST be readable by the RLS policy's USING clause ([PostgreSQL Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).
- RLS enforcement is at the storage layer, not the application layer; the application cannot choose to skip it without changing the session role ([PostgreSQL Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).
- A table with `ROW LEVEL SECURITY` merely enabled is still bypassed by the table owner and by superusers unless `FORCE ROW LEVEL SECURITY` is also set ([PostgreSQL ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html)).
- Policy logic must be expressible in a SQL boolean expression that references session-visible state (typically a GUC or `current_user`); policies cannot call application code ([PostgreSQL CREATE POLICY](https://www.postgresql.org/docs/current/sql-createpolicy.html)).

# Mechanisms

- `ALTER TABLE <t> ENABLE ROW LEVEL SECURITY` turns RLS on for a table so that SELECT/INSERT/UPDATE/DELETE are subject to policies ([PostgreSQL ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html)).
- `CREATE POLICY <name> ON <t> USING (<expr>)` attaches a boolean SQL expression that is implicitly ANDed into every query's WHERE clause against the table ([PostgreSQL CREATE POLICY](https://www.postgresql.org/docs/current/sql-createpolicy.html)).
- `WITH CHECK (<expr>)` in a policy constrains which rows INSERT/UPDATE may write, separately from the read-side USING clause ([PostgreSQL CREATE POLICY](https://www.postgresql.org/docs/current/sql-createpolicy.html)).
- `ALTER TABLE <t> FORCE ROW LEVEL SECURITY` removes the table-owner exemption, so the owner role is also subject to policies ([PostgreSQL ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html)).
- `SET LOCAL app.tenant_id = '<uuid>'` inside a transaction publishes the current tenant to a session GUC; the policy's USING clause reads it via `current_setting('app.tenant_id')` ([PostgreSQL SET](https://www.postgresql.org/docs/current/sql-set.html)).

# Common failures

- Enabling RLS but omitting `FORCE` — the application connects as the table owner (a very common default), and every policy is silently bypassed ([PostgreSQL ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html)).
- Writing USING clauses that always evaluate to true for NULL session variables — `current_setting('app.tenant_id', true) = tenant_id` returns NULL when the GUC is unset, which PostgreSQL treats as not-true, but careless operator choice can make the comparison vacuously permit rows ([PostgreSQL Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).
- Using `pg_bouncer` in transaction-pooling mode without per-transaction `SET LOCAL` — a reused backend carries the previous transaction's `app.tenant_id`, and the next tenant inherits it ([PgBouncer pooling modes](https://www.pgbouncer.org/config.html)).
- Granting `BYPASSRLS` to the application role for "admin features" — every query under that role, including the accidental ones, skips policies ([PostgreSQL ALTER ROLE](https://www.postgresql.org/docs/current/sql-alterrole.html)).
- Forgetting to add a policy for a new command — policies default to deny-all, so missing an INSERT policy makes that operation fail, but missing a SELECT policy hides rows silently ([PostgreSQL CREATE POLICY](https://www.postgresql.org/docs/current/sql-createpolicy.html)).

# Diagnostic heuristics

- If tenant A's session returns rows belonging to tenant B while the USING clause looks correct, check whether the role is the table owner and whether `FORCE ROW LEVEL SECURITY` is set on the table ([PostgreSQL Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).
- If rows from previous tenants sporadically appear under PgBouncer, suspect backend reuse without `SET LOCAL` and verify pool mode ([PgBouncer pooling modes](https://www.pgbouncer.org/config.html)).
- If a query is suspected to be bypassing policies entirely, run `SELECT current_user, session_user, bypassrls FROM pg_roles WHERE rolname = current_user;` to confirm role attributes ([PostgreSQL pg_roles](https://www.postgresql.org/docs/current/view-pg-roles.html)).
- To confirm a policy is installed and active, inspect `pg_policies` and `pg_class.relrowsecurity` / `relforcerowsecurity` directly rather than trusting that the migration ran ([PostgreSQL pg_policies](https://www.postgresql.org/docs/current/view-pg-policies.html)).

# References

- [PostgreSQL documentation — Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- [PostgreSQL documentation — CREATE POLICY](https://www.postgresql.org/docs/current/sql-createpolicy.html)
- [PostgreSQL documentation — ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html)
- [PostgreSQL documentation — SET](https://www.postgresql.org/docs/current/sql-set.html)
- [PostgreSQL documentation — pg_policies view](https://www.postgresql.org/docs/current/view-pg-policies.html)
- [OWASP Multi-Tenant Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi-Tenant_Cheat_Sheet.html)
- [PgBouncer — pooling modes](https://www.pgbouncer.org/config.html)
