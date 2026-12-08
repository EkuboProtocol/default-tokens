import { expect, test } from "bun:test";
import postgres, { type TransactionSql } from "postgres";
import curated from "../curated-tokens.json";
import { addLaunchyTokens, readLaunchyTokens } from "../src/launchy";
import { TokenAccumulator, tokenKey } from "../src/token-list";
import {
  partitionTokenRows,
  syncLaunchyTokens,
  syncTokens,
} from "./sync-database";

// Point this at a disposable restore of the indexer Launchy rehearsal.
// All changes are rolled back, even when an assertion fails.
const connection = process.env.TEST_LAUNCHY_PG_CONNECTION_STRING;
const chain = "23448594291968334";
const fresh =
  "0x2c9ad61ac1c30899150b4d90c5a5c3542d6bc287725710a2d002f644e7f953";
const curatedAddress =
  "0x3663d816450fa6d639d9d3e0b72187007d733266d70fc507a20671c32a7bfd1";
const strk =
  "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const sibling =
  "0x47d9c407a8af231ae34c3040901521d7aeaa0781efe329f8727b8aedfe87d30";
const rolledBack = new Error("Rollback successful integration test");

async function isolated(
  run: (sql: TransactionSql) => Promise<void>,
): Promise<void> {
  const sql = postgres(connection!, { max: 1 });
  try {
    await sql.begin(async (tx) => {
      await run(tx);
      throw rolledBack;
    });
  } catch (error) {
    if (error !== rolledBack) throw error;
  } finally {
    await sql.end();
  }
}

function addressKey(address: string): string {
  return tokenKey(chain, address);
}

async function tokenState(sql: TransactionSql, address: string) {
  const [row] = await sql<
    {
      visibility_priority: number;
      logo_url: string | null;
      origin: string | null;
    }[]
  >`
    SELECT t.visibility_priority, t.logo_url, o.origin
    FROM erc20_tokens t LEFT JOIN starknet_launchy_origin_v1 o USING (chain_id, token_address)
    WHERE t.chain_id = ${chain} AND t.token_address = ${BigInt(address).toString()}
  `;
  return row;
}

async function verifySync(sql: TransactionSql) {
  const accumulator = new TokenAccumulator();
  for (const row of curated.tokens)
    accumulator.add(row, "curated", "curated-tokens.json");
  const launches = await readLaunchyTokens(sql, []);
  const example = launches.find((token) => token.token_address === fresh)!;
  expect(example).toMatchObject({
    token_symbol: "SCAT",
    tags: ["launchy"],
    token_decimals: 18,
    visibility_priority: -1,
  });
  addLaunchyTokens(accumulator, launches);
  expect(accumulator.tokens.get(addressKey(curatedAddress))).toMatchObject({
    token_symbol: "LAUNCHY",
    tags: ["launchy"],
    visibility_priority: 1,
  });
  expect(accumulator.tokens.get(addressKey(sibling))?.tags).toEqual([
    "launchy",
  ]);
  expect(accumulator.tokens.get(addressKey(strk))?.tags).toBeUndefined();
  for (const row of curated.tokens.filter((row) =>
    ["ZEC", "strkBTC"].includes(row.token_symbol),
  )) {
    expect(
      accumulator.tokens.get(tokenKey(row.chain_id, row.token_address))?.tags,
    ).toBeUndefined();
  }
  const { independent, launchy } = partitionTokenRows(
    [...accumulator.tokens.values()],
    [...accumulator.provenance.values()],
  );
  const curatedRow = independent.find(
    (token) =>
      tokenKey(token.chain_id, token.token_address) ===
      addressKey(curatedAddress),
  )!;
  expect(await syncTokens(sql, [curatedRow])).toBe(1);
  expect(await tokenState(sql, fresh)).toBeUndefined();
  expect(await syncLaunchyTokens(sql, launchy)).toBe(launchy.length);
  expect(await tokenState(sql, fresh)).toMatchObject({
    visibility_priority: -1,
    origin: "launchy",
  });
  expect(await syncLaunchyTokens(sql, launchy)).toBe(0);
  expect(await syncTokens(sql, [{ ...example, visibility_priority: -2 }])).toBe(
    1,
  );
  expect(await syncLaunchyTokens(sql, [example])).toBe(0);
  expect(await syncTokens(sql, [curatedRow])).toBe(0);
  expect(await tokenState(sql, fresh)).toMatchObject({
    visibility_priority: -2,
    origin: "launchy",
  });
  expect(await tokenState(sql, sibling)).toMatchObject({
    visibility_priority: -1,
    origin: "launchy",
  });
  expect(await tokenState(sql, curatedAddress)).toMatchObject({
    visibility_priority: 1,
    origin: "launchy",
    logo_url: curatedRow.logo_url,
  });
}

async function verifyReorg(sql: TransactionSql) {
  const before = await readLaunchyTokens(sql, []);
  const example = before.find((token) => token.token_address === fresh)!;
  // Same canonical-block cascade used by the indexer during a rollback.
  await sql`DELETE FROM blocks WHERE chain_id = ${chain} AND block_number = 19179805`;
  const after = await readLaunchyTokens(sql, before);
  expect(after.find((token) => token.token_address === fresh)).toBeUndefined();
  expect(
    after.find((token) => token.token_address === curatedAddress)?.tags,
  ).toEqual(["launchy"]);
  expect(await syncLaunchyTokens(sql, [example])).toBe(0);
  expect(await tokenState(sql, fresh)).toMatchObject({
    visibility_priority: -2,
    origin: null,
  });
}

test.skipIf(!connection)(
  "canonical indexer rehearsal: origin, repeat sync, and reorg",
  async () => {
    await isolated(async (sql) => {
      await verifySync(sql);
      await verifyReorg(sql);
    });
  },
);

test.skipIf(!connection)(
  "an unrecognized class does not tag or materialize a stale export row",
  async () => {
    await isolated(async (sql) => {
      const launches = await readLaunchyTokens(sql, []);
      const freshRow = launches.find((token) => token.token_address === fresh)!;
      // Fault-inject a future view contract without changing the indexed evidence.
      await sql`CREATE SCHEMA launchy_test_override`;
      await sql`
      CREATE VIEW launchy_test_override.starknet_launchy_origin_v1 AS
      SELECT chain_id, token_address, origin, 1::numeric AS token_class,
             name_word, symbol_word, initial_supply FROM public.starknet_launchy_origin_v1
    `;
      await sql`SET LOCAL search_path TO launchy_test_override, public`;
      expect(await readLaunchyTokens(sql, launches)).toEqual([]);
      expect(await syncLaunchyTokens(sql, [freshRow])).toBe(0);
    });
  },
);

test.skipIf(!connection)(
  "unavailable origin is not a successful empty read after any tagged export",
  async () => {
    await isolated(async (sql) => {
      const launches = await readLaunchyTokens(sql, []);
      await sql`SET LOCAL search_path TO pg_catalog`;
      expect(await readLaunchyTokens(sql, [])).toEqual([]);
      expect(
        await readLaunchyTokens(sql, launches).catch((error: unknown) => error),
      ).toBeInstanceOf(Error);
      expect(
        await syncLaunchyTokens(sql, launches).catch((error: unknown) => error),
      ).toBeInstanceOf(Error);
    });
  },
);
