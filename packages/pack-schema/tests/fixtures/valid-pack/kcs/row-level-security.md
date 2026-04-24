---
id: row-level-security
aliases: []
---

# Concept

Row-level security (RLS) restricts access to rows in a table based on the identity of the session.

# Invariants

- Every query on a tenant-scoped table MUST execute under a session role whose tenant context is bound ([PostgreSQL Row Security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).
- RLS policies are enforced at the storage layer, not application layer ([PostgreSQL Row Security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).

# Mechanisms

- PostgreSQL `CREATE POLICY` attaches a USING clause filter to a table ([PostgreSQL CREATE POLICY](https://www.postgresql.org/docs/current/sql-createpolicy.html)).

# Common failures

- Forgetting `ALTER TABLE ... FORCE ROW LEVEL SECURITY` leaves the table owner bypassing policies ([PostgreSQL Row Security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).

# Diagnostic heuristics

- If a tenant can read another tenant's rows via psql-as-superuser, RLS is on but FORCE is off ([PostgreSQL Row Security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).

# References

- [OWASP Multi-Tenant Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi-Tenant_Cheat_Sheet.html)
