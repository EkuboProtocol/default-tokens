# Qubyt origin in the token export

`tokens.json` optionally includes `tags: ["qubyt"]` on Starknet tokens launched
through [Qubyt](https://qubyt.fun). Origin is not verification, a recommendation, or eligibility for a default list. Consumers
must keep filtering by `visibility_priority`.

The generator reads Qubyt's public token list,
[`https://qubyt.fun/tokenlist.json`](https://qubyt.fun/tokenlist.json)
([Token Lists](https://tokenlists.org) format, served by Qubyt's indexer). Each
row names the launcher that deployed it in `extensions.launcher`. Only rows from
the launchers in `QUBYT_EKUBO_LAUNCHERS` (`src/qubyt.ts`) are read. Every one of
them launches into a plain Ekubo core pool with no extension, so no routing
support is needed. Qubyt's separate DEX launcher, whose tokens do not trade on
Ekubo, is not on that set, and a new launcher is read only after it is added
there in a reviewed change.

The list is read after AVNU's lists:

- A token no other source lists enters at priority `-1` and sort order `-1`,
  with the list's name, symbol, decimals and logo. The Starknet visibility pass
  then treats it like any other `-1` row.
- A token another source already lists keeps its fields, priority and logo and
  gains only the tag.
- Rows from `curated-tokens.json` are never tagged.

If the list cannot be fetched, the run skips it like any other unavailable list
and restores the previous output, tags included, so an outage does not drop
the labels. The database sync strips tags; an API that shows the label reads
it from the export.

The launchers' contracts are public at
[Qubytfun/qubyt-contracts](https://github.com/Qubytfun/qubyt-contracts). Each
emits `Launched` (keys: token, creator) and exposes `launch_count()` and
`launch_at(i)`, so the list can be checked onchain.
