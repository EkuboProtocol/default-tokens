# Qubyt origin in the token export

`tokens.json` optionally includes `tags: ["qubyt"]` on Starknet tokens launched
through [Qubyt](https://qubyt.fun). Origin is not verification, a recommendation, or eligibility for a default list. Consumers
must keep filtering by `visibility_priority`. The database sync stores the tag
in `erc20_tokens.list_tags` (indexer migration 00152), and the token API returns
it in `tags`.

The generator reads Qubyt's public token list,
[`https://qubyt.fun/tokenlist.json`](https://qubyt.fun/tokenlist.json)
([Token Lists](https://tokenlists.org) format, served by Qubyt's indexer). Each
row names the launcher that deployed it in `extensions.launcher`. Only rows from
the launchers in `QUBYT_EKUBO_LAUNCHERS` (`src/qubyt.ts`) are read. Every one of
them launches into a plain Ekubo core pool with no extension, so no routing
support is needed. Qubyt's separate DEX launcher, whose tokens do not trade on
Ekubo, is not on that set, and a new launcher is read only after it is added
there in a reviewed change.

The list is not trusted on its own. Each run reads every launch from those
launchers onchain (`launch_count()`, then `launch_at(i)`, over
`QUBYT_LAUNCHER_RPC`) and skips any row they did not launch.

The list is read after AVNU's lists:

- A token no other source lists enters at priority `0` and sort order `0`,
  with the list's name, symbol, decimals and logo: searchable and priced, but
  not in the default list. The Starknet liquidity rule only demotes rows at `1`
  and above.
- A token another source already lists keeps its fields and logo and gains the
  tag. If its priority was below `0`, it is raised to `0`.
- Rows from `curated-tokens.json` are never tagged.

If the list or the launcher reads fail, the run skips the source like any other
unavailable list and restores the previous output, tags included, so an outage
does not drop the labels. During such a run, a tagged token that another source
lists below `0` keeps that source's priority until the next good run.

The launchers' contracts are public at
[Qubytfun/qubyt-contracts](https://github.com/Qubytfun/qubyt-contracts). Each
emits `Launched` (keys: token, creator) and exposes `launch_count()` and
`launch_at(i)`, which the generator reads.
