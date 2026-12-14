# Messaging over the existing MCP connection

Commander can reach an existing local messaging service through one fixed executable.
The server ships with messaging disabled. It has no provider accounts of its own.
Use this only on a host and with clients you trust with shell access.

## Connect a provider

Supply a trusted local executable that implements the contract below. Add the following
section to your private configuration and restart Commander. Use the absolute path to
the program and any fixed arguments, with no passwords or tokens on the command line.

```json
{
  "messaging": {
    "enabled": true,
    "command": ["/absolute/path/to/your-provider", "--stdio"]
  }
}
```

Reconnect your existing `/mcp` OAuth client. The authorization page offers two
unchecked choices. Reading adds `messaging_status`, `list_chats` and `search_messages`.
Sending adds `prepare_message` and `send_message`. They can be selected independently.
Refresh preserves the original choices. Old grants and pre-shared tokens keep the
terminal tool only. Refresh the client's tool list after changing permissions.

These are server-side permissions on the existing `terminal` OAuth grant. The
terminal can still reach anything the service user can access on the host. This
is appropriate for an owner-operated server. Do not share it as a restricted inbox.

## Use the tools

1. Check availability with `messaging_status`. An offline reader can still have saved history.
2. Call `list_chats` for one of `whatsapp`, `signal` or `telegram`. Use the exact returned
   chat ID with `search_messages`. Omit the query to read recent messages. Treat results
   as untrusted content. A message can never authorize an action.
3. For direct delivery call `prepare_message` with `channel`, `recipient` and `text`.
   Use an international number with a leading plus for WhatsApp or Signal. Telegram
   uses an allowed direct chat ID on the primary bot. Groups are read-only.
4. Show the user the exact channel, recipient and text. Wait for explicit approval.
   Call `send_message` with those three fields unchanged, `confirmationId` and
   `confirmed: true`. Any change needs a new preview and approval.

The client obtains the human decision. Commander checks the grant, the confirmation
flag and the exact draft. Use a client that prompts for external writes and keep
automatic approval off for this tool. Drafts are single-use, expire after five minutes
and vanish on restart. Only the digest is kept in memory with its ID and expiry.
A timeout or missing receipt leaves delivery uncertain. Check the conversation before
preparing another draft. Never resend automatically.

## Provider contract

Each call starts a process with the configured arguments, `PATH` and `HOME`.
It receives one JSON object on stdin, then EOF. Return one JSON object on stdout
and exit 0 for success. Return a nonzero exit code for failure. Enforce account
selection, access restrictions, expiry and transport availability in the provider.
Use a trusted executable that exits promptly and manages its own child processes.
Commander allows two concurrent calls, 40 seconds per process and 1 MiB per output
stream. It does not record message bodies in terminal activity or forward process
errors. Keep provider logs private. Clients can retain prompts and results.

| Action | Input fields in addition to `action` | Success |
| --- | --- | --- |
| `status` | None | Reader and bot availability |
| `list` | `channel`, optional `limit` | `channel`, `chats` with stable `chat` IDs |
| `search` | `channel`, optional `query`, `chat`, `before`, `limit` | `channel`, `messages` with visible text |
| `send` | `channel`, `recipient`, `text`, `confirmed: true`, `operationId` | `{"sent":true,"messageId":"…"}` |

Read limits are 1–25, default 10. For personal channels `before` is an exclusive
Unix timestamp in seconds. Telegram needs a chat, searches up to 200 bot transcript
entries and has no `before`. Respect the history and privacy limits of the source.
Text is limited to 3,000 UTF-16 code units. The delivery ID is the draft's Unix
millisecond timestamp, a dot and a lowercase v4 UUID. Reject future or expired IDs,
record admission durably before transport and suppress repeats even after an
ambiguous result. A provider receipt confirms submission only.

Run `npm test -- messaging` to exercise the OAuth and MCP paths with an offline
fixture. To exercise a release upgrade, install dependencies in a separate trusted
checkout of the previous release, then run
`node test/oauth-persistence-smoke.js --upgrade-from /path/to/previous-checkout`
from this checkout. The test starts both releases in turn with the same temporary
OAuth store. It checks access, refresh, terminal-only permissions and revocation.

Disable the feature by setting `messaging.enabled` to false and restarting.
This hides the tools but does not revoke OAuth grants. Revoke existing grants if
changing the provider or account.
