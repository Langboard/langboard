# Optional card app management

Signal evidence, app resources, requests and executions are optional managers
opened from Card Actions. Their absence from the default card body does not mean
the card has no linked data.

Use only tools actually advertised by the current connection. Native Langboard
and this lightweight connector may expose different subsets; an instruction is
not a callable tool. Do not invent calls or fall back to unrelated writes.

- Read current card authority and the intended connection before changes.
- Native resource selection uses `get_card_app_resources` and
  `set_card_app_resource_selection`: read revision, preserve existing selections,
  replace only on an explicit requested change. Empty selection clears it.
- Signal management links existing native evidence. Never fabricate provider
  events, successful outcomes or completion from an agent's assertion.
  Native `get_card_signals` reads bindings; `list_card_signal_resources` discovers
  resources; `list_card_signal_candidates` pages the authorized board inbox.
  `attach_card_signal` / `unlink_card_signal` require current revisions.
- Request and execution histories are separate from card comments, workflow
  state and approval. Reading a request does not answer or approve it.
  Native reads: `list_card_app_requests` / `list_card_app_executions`.
- Stop only the explicitly requested execution using its current generation.
  A stop request or revoked permit does not prove the external process ended.
  Native `request_card_app_execution_stop` does not start or resume execution.
- Resource selection does not grant consent, external-tool execution or workflow
  transition authority. Keep current permission and consent boundaries.
- After writes, read back. Following timeout or an unknown outcome, inspect the
  same target before retrying; do not create duplicate evidence or runs.
