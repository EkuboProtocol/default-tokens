import { expect, test } from "bun:test";
import {
  databaseTokenRows,
  partitionTokenRows,
} from "../scripts/sync-database";
import { addLaunchyTokens, previousIndependentTokens } from "./launchy";
import {
  backfillPreviousTokens,
  TokenAccumulator,
  tokenKey,
} from "./token-list";
import type { Token } from "./types";

const launched: Token = {
  chain_id: "23448594291968334",
  token_address: "0xab",
  token_name: "Launch",
  token_symbol: "SAME",
  token_decimals: 18,
  logo_url: null,
  sort_order: -1,
  visibility_priority: -1,
  tags: ["launchy"],
};
const key = tokenKey(launched.chain_id, launched.token_address);
const curated: Token = {
  ...launched,
  tags: undefined,
  chain_id: "0x534e5f4d41494e",
  token_address: "0x00AB",
  token_name: "Curated",
  sort_order: 7,
  logo_url: "https://example.com/manual.png",
};

test.each([2, 0, -2])(
  "origin preserves independent priority %i and other fields",
  (priority) => {
    const accumulator = new TokenAccumulator();
    const independent = { ...curated, visibility_priority: priority };
    accumulator.add(independent, "curated", "curated-tokens.json");
    accumulator.add(
      { ...independent, token_address: "0xac" },
      "curated",
      "curated-tokens.json",
    );
    accumulator.add(
      { ...independent, chain_id: "1" },
      "curated",
      "curated-tokens.json",
    );
    expect(addLaunchyTokens(accumulator, [launched, launched])).toBe(0);
    expect(accumulator.tokens.get(key)).toEqual({
      ...independent,
      tags: ["launchy"],
    });
    expect(accumulator.provenance.get(key)?.source_name).toBe("curated");
    const rows = [...accumulator.tokens.values()];
    expect(rows.filter((row) => row.tags)).toHaveLength(1);
    expect(
      partitionTokenRows(rows, [...accumulator.provenance.values()]).launchy,
    ).toEqual([]);
    expect(databaseTokenRows(rows).every((row) => !("tags" in row))).toBe(true);
  },
);

test("degraded backfill preserves independent rows but rederives origin and Launchy-only metadata", () => {
  const previous = new TokenAccumulator();
  previous.add(curated, "curated", "curated-tokens.json");
  const fresh = { ...launched, token_address: "0xbb" };
  addLaunchyTokens(previous, [launched, fresh]);

  const current = new TokenAccumulator();
  backfillPreviousTokens(
    current,
    previousIndependentTokens(
      [...previous.tokens.values()],
      [...previous.provenance.values()],
    ),
    "previous",
    "tokens.json",
  );
  expect(current.tokens.get(key)?.tags).toBeUndefined();
  expect(current.tokens).toHaveLength(1);
  expect(addLaunchyTokens(current, [fresh])).toBe(1);
  const { independent, launchy } = partitionTokenRows(
    [...current.tokens.values()],
    [...current.provenance.values()],
  );
  expect(launchy).toEqual([fresh]);
  expect(independent).toHaveLength(1);
});
