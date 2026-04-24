---
id: row-level-security
aliases: []
---

# Concept

Row-level security (RLS) restricts access to rows based on the session identity.

# Invariants

- Every query MUST execute under a session role with bound tenant context ([PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).

# Mechanisms

- `CREATE POLICY ... USING (...)` attaches a row filter to a table ([PostgreSQL CREATE POLICY](https://www.postgresql.org/docs/current/sql-createpolicy.html)).

# Common failures

- Forgetting `ALTER TABLE ... FORCE ROW LEVEL SECURITY` lets the table owner bypass policies ([PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).

# Diagnostic heuristics

- Tenant reading another tenant's rows + RLS enabled = check FORCE ([PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).

# References

- [OWASP Multi-Tenant Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi-Tenant_Cheat_Sheet.html)
