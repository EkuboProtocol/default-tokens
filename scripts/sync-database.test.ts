import { expect, test } from "bun:test";
import {
  assertPruneWithinLimit,
  assertTokenPruneWithinLimit,
  databaseBridgeRows,
  databaseTokenRows,
  MAX_PRUNE_FRACTION,
  MAX_TOKEN_PRUNE_FRACTION,
  TOKEN_PRUNE_CHAIN_ALLOWANCE,
} from "./sync-database";

test("normalizes both supply fields for database insertion", () => {
  const [rowWithSupplies, rowWithoutSupplies] = databaseTokenRows([
    {
      chain_id: "0x1",
      token_address: "0x10",
      token_name: "Token",
      token_symbol: "TKN",
      token_decimals: 6,
      total_supply: "1000000",
      circulating_supply: "750000",
      logo_url: null,
      visibility_priority: 1,
      sort_order: 0,
      tags: ["launchy", "qubyt"],
    },
    {
      chain_id: "2",
      token_address: "0x20",
      token_name: "Unknown supply",
      token_symbol: "NONE",
      token_decimals: 18,
      logo_url: null,
      visibility_priority: 0,
      sort_order: 0,
    },
  ]);

  expect(rowWithSupplies).toMatchObject({
    chain_id: "1",
    token_address: "16",
    total_supply: "1000000",
    circulating_supply: "750000",
    list_tags: ["qubyt"],
  });
  expect(rowWithSupplies).not.toHaveProperty("tags");
  expect(rowWithoutSupplies).toMatchObject({
    chain_id: "2",
    token_address: "32",
    total_supply: null,
    circulating_supply: null,
    list_tags: [],
  });
});

test("normalizes bridge relationships to decimal database keys", () => {
  expect(
    databaseBridgeRows([
      {
        source_chain_id: "0x1",
        source_token_address: "0x10",
        source_bridge_address: null,
        dest_chain_id: "8453",
        dest_token_address: "0x20",
        relationship: "native_issuer",
      },
    ]),
  ).toEqual([
    {
      source_chain_id: "1",
      source_token_address: "16",
      source_bridge_address: null,
      dest_chain_id: "8453",
      dest_token_address: "32",
      relationship: "native_issuer",
      bridge_name: null,
      source_name: null,
      source_url: null,
      inferred_reverse: false,
    },
  ]);
});

test("allows pruning up to the per-sync limit", () => {
  expect(() => assertPruneWithinLimit(3_668, 0, 0)).not.toThrow();
  expect(() => assertPruneWithinLimit(3_668, 372, 3_296)).not.toThrow();
  expect(() =>
    assertPruneWithinLimit(1_000, 1_000 * MAX_PRUNE_FRACTION, 900),
  ).not.toThrow();
});

test("refuses large or list-emptying prunes", () => {
  expect(() => assertPruneWithinLimit(1_000, 201, 799)).toThrow(/limit/);
  expect(() => assertPruneWithinLimit(10, 1, 0)).toThrow(/has none/);
});

test("allows token pruning within the overall and per-chain limits", () => {
  expect(() => assertTokenPruneWithinLimit([])).not.toThrow();
  expect(() =>
    assertTokenPruneWithinLimit([
      { chain_id: "1", existing: 6_657, stale: 34 },
      { chain_id: "81457", existing: 122, stale: 74 },
    ]),
  ).not.toThrow();
  expect(() =>
    assertTokenPruneWithinLimit([
      { chain_id: "1", existing: 10_000, stale: 1_000 },
      { chain_id: "10", existing: 10_000, stale: 0 },
    ]),
  ).not.toThrow();
  expect(() =>
    assertTokenPruneWithinLimit([
      {
        chain_id: "1",
        existing: 1_000,
        stale: 1_000 * MAX_TOKEN_PRUNE_FRACTION,
      },
    ]),
  ).not.toThrow();
});

test("refuses large token prunes overall or on one chain", () => {
  expect(() =>
    assertTokenPruneWithinLimit([
      { chain_id: "1", existing: 1_000, stale: 201 },
    ]),
  ).toThrow(/limit 20% per sync/);
  expect(() =>
    assertTokenPruneWithinLimit([
      { chain_id: "1", existing: 1_000, stale: 300 },
      { chain_id: "10", existing: 10_000, stale: 0 },
    ]),
  ).toThrow(/on chain 1/);
  expect(() =>
    assertTokenPruneWithinLimit([
      {
        chain_id: "10",
        existing: TOKEN_PRUNE_CHAIN_ALLOWANCE + 1,
        stale: TOKEN_PRUNE_CHAIN_ALLOWANCE + 1,
      },
      { chain_id: "1", existing: 10_000, stale: 0 },
    ]),
  ).toThrow(/on chain 10/);
});
