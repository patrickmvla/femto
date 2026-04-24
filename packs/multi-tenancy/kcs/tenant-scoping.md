---
id: tenant-scoping
aliases: []
---

# Concept

Tenant scoping is the property that every data access in a multi-tenant application is bound to exactly one tenant's identity for the duration of that access. The binding happens at a specific, well-defined boundary — typically the request/job entry point — and propagates through every downstream operation without needing to be re-specified in each query.

RLS ([[row-level-security]]) is the enforcement layer; tenant scoping is the discipline that makes enforcement possible. An RLS policy of the form `tenant_id = current_setting('app.tenant_id')::uuid` is only meaningful if `app.tenant_id` is correctly set to the request's tenant, for the right duration, on the right session. Tenant scoping is the set of conventions and mechanisms that ensure this.

The scoping boundary is the point where the application translates an authenticated identity (a JWT, a session cookie, a service-to-service token) into a tenant binding on the database session. Everything downstream of that boundary — ORM calls, raw SQL, background jobs triggered from that request — inherits the tenant. Everything upstream of the boundary (authentication, routing) runs without a tenant bound, and any database access before the binding is complete is either a bug or explicitly cross-tenant admin work.

# Invariants

- Exactly one tenant binding holds per database transaction; a transaction MUST NOT span two tenants ([OWASP Multi-Tenant Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi-Tenant_Cheat_Sheet.html)).
- The tenant binding MUST be established before any query on a tenant-scoped table executes in that transaction ([PostgreSQL SET](https://www.postgresql.org/docs/current/sql-set.html)).
- Connection reuse across requests MUST reset or overwrite the tenant binding — either by opening a fresh transaction with `SET LOCAL`, or by explicit `RESET` / `DISCARD ALL` at transaction boundaries ([PostgreSQL DISCARD](https://www.postgresql.org/docs/current/sql-discard.html)).
- Background jobs spawned from a tenant-scoped request MUST carry the tenant identity forward through the queue payload and re-establish the binding in the worker ([OWASP Multi-Tenant Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi-Tenant_Cheat_Sheet.html)).

# Mechanisms

- `SET LOCAL app.tenant_id = '<uuid>'` binds a session GUC for the lifetime of the current transaction; `LOCAL` ensures the setting is rolled back with the transaction, preventing leakage to the next transaction on the same connection ([PostgreSQL SET](https://www.postgresql.org/docs/current/sql-set.html)).
- HTTP middleware that reads the authenticated tenant from the request and emits `SET LOCAL` as the first statement of the per-request transaction is the standard binding point ([OWASP Multi-Tenant Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi-Tenant_Cheat_Sheet.html)).
- `current_setting('app.tenant_id', true)` reads the GUC with missing-ok semantics; RLS USING clauses typically call this and compare against the row's `tenant_id` column ([PostgreSQL Configuration Settings Functions](https://www.postgresql.org/docs/current/functions-admin.html#FUNCTIONS-ADMIN-SET)).
- In connection-pooled deployments (PgBouncer, connection poolers in ORMs), each transaction must re-establish the tenant binding because the backend may be reused across tenants ([PgBouncer — pooling modes](https://www.pgbouncer.org/config.html)).
- Job queue libraries typically support payload middleware; serializing the tenant into the enqueue payload and calling the same tenant-binding helper at dequeue ensures end-to-end scoping ([OWASP Multi-Tenant Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi-Tenant_Cheat_Sheet.html)).

# Common failures

- Using `SET` instead of `SET LOCAL` — the binding persists across transactions on the same connection, and a pooled backend retains it for the next caller ([PostgreSQL SET](https://www.postgresql.org/docs/current/sql-set.html)).
- Binding tenant via a Postgres role per tenant and relying on `SET ROLE` — this explodes role count as tenants grow and is fragile under connection pooling ([PostgreSQL SET ROLE](https://www.postgresql.org/docs/current/sql-set-role.html)).
- Calling `pg.query()` directly in routes that skipped the tenant-binding middleware (health checks, webhook receivers, raw-SQL admin endpoints) — these queries run with a stale or unset GUC, and RLS either returns no rows silently or returns the previous tenant's rows ([OWASP Multi-Tenant Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi-Tenant_Cheat_Sheet.html)).
- Background jobs that use a shared connection pool without re-binding in the worker — the job runs under whatever tenant the last worker transaction left in the GUC (in session-pool mode) or under no tenant at all ([PgBouncer — pooling modes](https://www.pgbouncer.org/config.html)).
- Cron jobs and administrative scripts that reuse the application connection string and execute tenant-scoped queries without binding — usually caught by RLS returning empty results, which masks as "no data" rather than as an error ([PostgreSQL Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).

# Diagnostic heuristics

- If tenant A reports seeing tenant B's data under load, inspect the middleware order — is tenant binding before or after the first database call? Off-by-one in middleware chain order is the classic cause ([OWASP Multi-Tenant Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi-Tenant_Cheat_Sheet.html)).
- To verify `SET LOCAL` is actually binding per-request, log `current_setting('app.tenant_id', true)` at the start of a handler and confirm the value changes across concurrent requests hitting the same backend ([PostgreSQL Configuration Settings Functions](https://www.postgresql.org/docs/current/functions-admin.html#FUNCTIONS-ADMIN-SET)).
- Suspect connection-pool leakage when stale-tenant symptoms appear under high concurrency but not in a single-request test; reproduce by running two requests in quick succession against the same pooler backend ([PgBouncer — pooling modes](https://www.pgbouncer.org/config.html)).
- For background jobs, grep the job handler for the tenant-binding helper call — its absence at the top of the handler is the single most common root cause of "tenant-less" job behavior ([OWASP Multi-Tenant Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi-Tenant_Cheat_Sheet.html)).

# References

- [OWASP Multi-Tenant Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi-Tenant_Cheat_Sheet.html)
- [PostgreSQL documentation — SET](https://www.postgresql.org/docs/current/sql-set.html)
- [PostgreSQL documentation — DISCARD](https://www.postgresql.org/docs/current/sql-discard.html)
- [PostgreSQL documentation — Configuration Settings Functions](https://www.postgresql.org/docs/current/functions-admin.html#FUNCTIONS-ADMIN-SET)
- [PostgreSQL documentation — SET ROLE](https://www.postgresql.org/docs/current/sql-set-role.html)
- [PgBouncer — pooling modes](https://www.pgbouncer.org/config.html)
