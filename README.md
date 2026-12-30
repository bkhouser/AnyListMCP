# AnyList MCP

Use a local MCP client or a private ChatGPT Sites plugin to search AnyList shopping lists and manage individual items. This is an independent integration with an unofficial AnyList interface. Changes to AnyList can break sign-in or synchronization.

Try asking “Which of my lists have unchecked coffee?” or “Add two bags of ice and one bottle of juice to Party Supplies.”

**Choose one setup.** Local stdio runs on your computer and needs no listening port. The optional Sites Worker runs in your own private Site and requires trusted platform identity headers. Both paths use an AnyList account with email and password. Each server has access to that account’s lists, including shared lists. Read [Security and privacy](SECURITY.md) before connecting real data.

## Local setup

Install Node.js 22.9 or later and npm. Clone this repository or extract its source archive, open a terminal in the project root, and run:

```sh
npm ci
npm test
```

Copy `.env.example` to `.env` with `cp .env.example .env` or PowerShell’s `Copy-Item .env.example .env`. Edit the copy locally. Set `ANYLIST_EMAIL` and `ANYLIST_PASSWORD`. Quote values containing spaces or a # character using Node’s environment file syntax. Existing environment variables take precedence. You can also inject these two variables through your MCP client’s secret manager and omit the file.

### Codex

Add the following table to `~/.codex/config.toml`. Use the absolute checkout directory on the machine running Codex. On Windows, a literal TOML path such as `'C:\projects\AnyListMCP'` works.

```toml
[mcp_servers.anylist]
command = "node"
args = ["--env-file-if-exists=.env", "src/stdio.js"]
cwd = '/absolute/path/to/AnyListMCP'
```

Restart the client and ask it to list your AnyList lists. If Node is unavailable to the client, use the absolute path to its executable.

### Other stdio clients

For clients that accept an `mcpServers` object, replace both paths below. Using absolute paths avoids relying on the client’s working directory.

```json
{
  "mcpServers": {
    "anylist": {
      "command": "node",
      "args": [
        "--env-file=/absolute/path/to/AnyListMCP/.env",
        "/absolute/path/to/AnyListMCP/src/stdio.js"
      ]
    }
  }
}
```

The server waits for MCP messages on standard input. A quiet terminal when running `npm start` is normal. Configure clients to launch Node directly so npm banners stay out of the protocol stream.

## Private ChatGPT Sites setup

Requires a ChatGPT account with Sites publishing and MCP plugin creation enabled. [OpenAI’s Sites plugin guide](https://help.openai.com/en/articles/20001547-hosting-a-plugin-with-chatgpt-sites)

1. Create a new owner-private Site with MCP capability. Use the Sites workflow in ChatGPT or Codex to import the project source into the Site’s own checkout. Keep the project ID assigned by Sites.
2. Ensure `.openai/hosting.json` contains that ID and the `mcp` capability. See [the example manifest](.openai/hosting.example.json). Keep the actual manifest in the private Sites repository. It is ignored in the public checkout.
3. In the Site’s runtime settings, store all three values as secrets. Use the AnyList login for `ANYLIST_EMAIL` and `ANYLIST_PASSWORD`. Set `ANYLIST_OWNER_EMAIL` to the verified email of the ChatGPT account allowed to call the tools.
4. Run `npm ci`, `npm test`, and `npm run build` in the private checkout. Publish privately through Sites using the source and matching build. The build produces `dist/server/index.js` and copies the configured manifest to `dist/.openai/hosting.json`. Without a manifest the bundle is suitable for local checks only.
5. Open the private Site and select **Test connection**. This requests a list summary. Install or connect the generated plugin through **Plugins → Personal → Created by you**. Start a fresh chat and ask for your lists.

The Worker supports Sites’ stateless JSON-RPC discovery and tool calls at `POST /mcp`. Direct public hosting would allow callers to forge the identity headers. See [deployment requirements](SECURITY.md#hosted-access).

## Tool reference

Get current IDs from a read before making changes. If two lists or items share a name, identify the intended entry before writing.

| Tool | Arguments | Behavior |
| --- | --- | --- |
| `anylist_list_lists` | Optional paging | Returns list names and IDs. |
| `anylist_list_items` | `listId`, `query`, or both. Optional `status` and paging | Searches names and notes by case-insensitive substring. Omit the list ID to search all lists. Status accepts `all` (default), `checked`, or `unchecked`. |
| `anylist_add_item` | `listId`, `name`, optional `quantity` and `notes` | Creates one unchecked item. |
| `anylist_add_items` | `listId`, `items` | Adds 1–50 entries in a single write. Each entry takes the same item fields as a single add. |
| `anylist_update_item` | `listId`, `itemId`, `changes` | Changes one or more of `name`, `quantity`, `notes`, and boolean `checked`. |
| `anylist_delete_item` | `listId`, `itemId` | Permanently removes one item. Use `checked: true` to cross it off instead. |

Reads accept a zero-based `offset` and a `limit` of 1–100 (default 50). Follow `nextOffset` until it is null. Each page reads a fresh snapshot. Concurrent edits can shift results.

Names must be nonblank and at most 256 characters. Quantity is text up to 128 characters. Notes allow 2,048 characters. An empty quantity or note clears it. Omitted update fields are preserved.

### Categories

Read `anylist_list_lists` to see each list’s active categories. For both add tools, supply an optional `category` per item using an exact name from that list. The server checks saved rules first, then consistent category assignments for the same item name on the list, then the supplied suggestion. An unknown or ambiguous suggestion rejects the entire batch before writing. Without a match, AnyList may show Other. Existing items and saved rules are untouched.

Example batch arguments:

```json
{
  "listId": "LIST_ID",
  "items": [
    { "name": "Coffee", "quantity": "2 lb", "notes": "Whole bean" },
    { "name": "Milk", "quantity": "1" }
  ]
}
```

Example update arguments:

```json
{
  "listId": "LIST_ID",
  "itemId": "ITEM_ID",
  "changes": { "checked": true, "notes": "" }
}
```

## Troubleshooting

- **HTTP 429** — Wait for the indicated cooldown. The server uses AnyList’s Retry-After value when available and otherwise waits 60 seconds. The cooldown is local to the running process or Worker instance. Prefer one batch for multiple items.
- **Unverified write or timeout** — Refresh the list before retrying. A request can succeed even when readback fails. A batch can partially succeed. Submit only missing changes. Repeating an add can create duplicates.
- **Sign-in or access error** — Check the two AnyList credentials. On Sites, verify the owner email, deployment settings and plugin connection. Republish privately if the platform requires it for new keys.
- **Quantity missing on a device** — Refresh the list and check Item Details. Reapplying the quantity to an affected item can repair older amount-only records. The server stores display text alongside parsed amount and unit. Package size and price are separate AnyList features outside this tool set.

## Development

Run `npm test` for the offline mock transport, stdio discovery, authorization and write regression tests. Run `npm run build` to bundle the Worker and `npm audit` to check dependency advisories. Tests use fictional credentials. For a live smoke test, create a disposable private list in AnyList, add an item with a quantity and note, edit it, and compare a fresh MCP read with the native app before cleaning up the sample.

The tool schemas and handlers live in [src/tools.js](src/tools.js). [src/anylist.js](src/anylist.js) handles sign-in, refresh, requests and write verification. [src/wire.js](src/wire.js) implements the shopping-list subset of the protobuf protocol. [src/quantity.js](src/quantity.js) handles native quantity fields.

Protocol references include [kevdliu/anylist](https://github.com/kevdliu/anylist) and [aioanylist](https://github.com/BookCatKid/aioanylist). This project is unaffiliated with AnyList.

## License

Released under the [MIT License](LICENSE).
