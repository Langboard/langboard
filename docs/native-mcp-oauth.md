# Native MCP OAuth

The native OAuth transport is optional and separate from the legacy API-key
transport. It uses FastMCP OIDCProxy, native encrypted persistent storage and
AuthMiddleware/require_scopes. No ToolGroup UID is required for OAuth clients.

The operator configures an OIDC discovery URL, dedicated client credentials,
public mount URL, stable signing key and supported scopes. The provider must
allow the application's `mcp:access` scope; the scope string is an application
contract, not a standardized MCP permission name. `openid`/`profile` describe
identity claims, not permission to write a board.

Only a verified issuer/subject with an explicit existing identity link resolves
to a Langboard user. Inactive and deleted users are denied on each request.
OAuth scopes control access to the MCP surface. Existing domain role checks
continue to control board/card operations. SCIM may provision identity and
authorization according to operator policy; it is not required for local users
or external collaborators, and does not inherently classify a person as an
employee.

ToolGroups remain a legacy compatibility policy. FastMCP does not automatically
convert database ToolGroups into OAuth roles or scopes. Their migration requires
an explicit, reviewed mapping and authorization parity evidence. FastAPI's
SecurityScopes can enforce the same scope contract for REST endpoints; it does
not replace resource authorization or create organizational policy.

FastMCP's default OAuthProxy storage uses encrypted persistent files under
FASTMCP_HOME. Operators must preserve the volume and stable signing key.
Multi-instance deployments may inject an AsyncKeyValue backend through
`create_oauth_provider(client_storage=...)`; no company-specific backend is
required. Shared storage and refresh concurrency still need validation.

## Docker deployment

The standard environment generator forwards `MCP_OAUTH_*` and
`MCP_EMPLOYEE_GROUP_IDS` from the operator's `.env` into the API environment.
OAuth stays disabled by default. Configure a dedicated IdP client with the
callback `<MCP_OAUTH_BASE_URL>/auth/callback`; do not silently reuse a web-login
client whose redirect URIs or scopes may differ. No issuer, tenant, company,
client credentials or employee groups are built into the distribution.

```dotenv
MCP_OAUTH_ENABLED=true
MCP_OAUTH_BASE_URL=https://board.example/api/mcp/oauth
MCP_OAUTH_DISCOVERY_URL=https://id.example/.well-known/openid-configuration
MCP_OAUTH_CLIENT_ID=langboard-mcp
MCP_OAUTH_CLIENT_SECRET=<dedicated-client-secret>
MCP_OAUTH_SIGNING_KEY=<stable-random-key-at-least-32-characters>
MCP_OAUTH_SCOPES="openid profile mcp:access"
MCP_OAUTH_PROMPT=select_account
```

API containers use `FASTMCP_HOME=/app/.fastmcp` on the `mcp-oauth-state` named
volume. FastMCP owns encrypted storage inside that directory. Preserve both
the volume and signing key across recreate/upgrade/rollback; changing the key
changes the encrypted storage namespace. Never use `docker compose down -v`
when preserving registrations. Existing installations must migrate any prior
FastMCP storage before adopting the volume; this change does not copy or reset
existing credential files. API workers on one host share the directory. Cross-host
replicas need a shared OAuth storage backend and the same primary database. The
native OAuth provider coordinates refresh rotation through a PostgreSQL transaction
advisory lock or, with SQLite, a write lock on the same database file. Replicas
serving one issuer must also agree on the public OAuth base URL, upstream client
identity and token endpoint. Verify that the intended replicas use the same
storage, signing key and database before enabling them. Test refresh overlap
through the deployed ingress.

Run the existing environment generator, then recreate only the affected API
service with the deployment's normal Compose files. A restart does not refresh
container environment or volume mounts. The MCP client transport URL is
`<MCP_OAUTH_BASE_URL>/stream`. Check `<MCP_OAUTH_BASE_URL>/readyz` for a `200`
response with `status: ready`. That endpoint confirms an encrypted storage round
trip. Verify public discovery, browser consent, authenticated reads/writes and
restart/refresh separately.

## Organization admission and roles

Set `OIDC_ALLOWED_EMAIL_DOMAINS` to a comma-separated list such as
`example.com` to require a verified email in an allowed domain for OIDC
sign-in and company SSO linking. On the account page, signed-in users can link
their company identity through SSO. The link uses the issuer and subject.
Keep `OIDC_AUTO_LINK_BY_EMAIL` disabled when users must link their accounts
explicitly.

Use the configured SCIM group policy to determine employee membership.
OAuth scopes and the current board and card roles determine which operations
an authenticated user may perform.

## Employee classification

Set `SCIM_ISSUER` to the provisioning authority and select synchronized SCIM
groups in **Settings → Users**. The saved group policy takes precedence, including
an explicitly empty selection: with a matching configured issuer, no user
qualifies when no group is selected. Changing the issuer requires reviewing and
saving the group selection for that authority again.

Only when no saved policy exists does `MCP_EMPLOYEE_GROUP_IDS` provide the legacy
fallback, using comma-separated SCIM **external group IDs**. Without either a
saved policy or fallback and a configured issuer, classification is `unknown`.
There are no built-in company, email-domain or group-name assumptions. SCIM
provisioning and OAuth authentication alone do not prove employment.

`get_employee_status` classifies only the current linked user from current
primary-database identity and group membership. Inactive/deleted accounts,
foreign issuers and removed memberships do not qualify. Classification grants
no permissions. `list_employees` currently requires a Langboard administrator;
regular authenticated employees cannot enumerate the directory. The query
filters issuer, configured groups and active users before pagination (1–50
records per page), deduplicates overlapping memberships, and exposes public
UID/name fields only. Non-admin directory access needs an explicit future
permission policy; it is not inferred from organization membership.

Every request to the employee-facing OAuth endpoint resolves a verified account:
upstream OIDC sessions need an explicit issuer and subject link, and Langboard-issued
sessions resolve the active Langboard account directly; identity is never inferred
from names or email. Board and card permissions then decide each call, exactly as on
the web and app routes, so an account that is not an employee works on the boards it
was granted. Employee classification is not an entrance gate.

To require a current employee for `get_employee_identity_proof`, set
`MCP_OAUTH_REQUIRE_EMPLOYEE=true` after configuring the SCIM employee group policy.
The proof then refuses missing or unknown membership; nothing else depends on the
setting, and the default leaves it off. `list_employees` keeps its own internal
member check. The separate customer OAuth endpoint retains its customer audience checks.
