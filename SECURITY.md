# Security and privacy

## Account access

Each installation uses one AnyList account. The server can modify items on lists that account can edit, including shared lists. A read can download an account-wide snapshot from AnyList even when the tool returns one page of one list. Returned list names, IDs, notes and item details are visible to the calling MCP client and may be retained in chat history.

Use trusted clients, review write requests, and treat text from shared lists as untrusted data. Tool descriptions guide the assistant. They do not enforce human confirmation. A client with server access can invoke writes directly.

## Credentials

- Keep credentials in a private local environment file, a secret manager or Sites runtime secrets. Limit file permissions to the account running the server.
- Credentials and session tokens can remain in process memory. The integration sends credentials to AnyList over HTTPS and keeps the session in memory. It does not write a token cache to disk.
- Exclude real manifests, environment files, account responses, screenshots, logs and build output from public commits. Ignore rules do not remove previously tracked files or history.
- If a secret is exposed, rotate it with the provider, revoke affected sessions where available, update the runtime settings and restart or republish the service.

## Hosted access

Keep the Site owner-private. The Worker relies on Sites to authenticate visitors, remove untrusted identity headers and provide the verified caller identity. Its owner email check is an additional restriction. Anyone able to deploy code to the Site could access its secrets.

Never expose the Worker directly through a generic public HTTP endpoint. A caller could supply the expected identity headers. Local stdio trusts the process that launches it. Keep that process restricted to trusted local users.

## Reporting a vulnerability

Use the repository’s **Security → Report a vulnerability** option if available. Otherwise request a private reporting channel from the maintainer without disclosing sensitive details publicly. Include the affected revision, impact and minimal steps using fictional data. Remove credentials, request headers, personal identifiers and real shopping data from reports.
