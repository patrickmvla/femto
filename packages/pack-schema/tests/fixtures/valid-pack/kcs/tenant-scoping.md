---
id: tenant-scoping
aliases: []
---

# Concept

Tenant scoping ensures every data access is bound to the current tenant's identity.

# Invariants

- Every request binds a tenant ID to the session before any data query runs ([OWASP Multi-Tenant Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi-Tenant_Cheat_Sheet.html)).

# Mechanisms

- PostgreSQL `SET LOCAL app.tenant_id = <id>` sets a session variable for RLS policies to read ([PostgreSQL SET](https://www.postgresql.org/docs/current/sql-set.html)).

# Common failures

- Connection pooling reuses sessions; tenant variable from previous request leaks without `RESET` ([PostgreSQL Connection Pooling Considerations](https://www.postgresql.org/docs/current/runtime-config-client.html)).

# Diagnostic heuristics

- Audit SET LOCAL usage appears in EVERY request handler entry point ([OWASP Multi-Tenant Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi-Tenant_Cheat_Sheet.html)).

# References

