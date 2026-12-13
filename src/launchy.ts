import type { Sql, TransactionSql } from "postgres";
import { STARKNET_MAINNET_CHAIN_ID } from "./sources";
import { tokenKey, type TokenAccumulator } from "./token-list";
import type { Token, TokenProvenance } from "./types";

export const LAUNCHY_SOURCE = {
  name: "Indexed Launchy factory launches",
  url: "https://github.com/EkuboProtocol/indexer/blob/ac246047c98f329e2031b352f38bd8c7b8d4faa1/docs/starknet-launchy.md",
} as const;

const chainId = STARKNET_MAINNET_CHAIN_ID.toString();
// The v1 origin view verifies the classes; this map only supplies decimals
// missing from its projection. Do not assume decimals for a future class.
const tokenDecimals = new Map([
  [0xb8619bf77e14fec7e3cf169b913079130032683f2d2b479187f6507509732bn, 18],
  [0x6000107f1e05731f8d97fb547c9f96b4f393f5ba34b95b4d1b4828bdc74be93n, 18],
]);

export const LAUNCHY_TOKEN_CLASSES = [...tokenDecimals.keys()].map(String);

type OriginRow = {
  token_address: string;
  token_class: string;
  name_word: string;
  symbol_word: string;
  initial_supply: string;
};

export async function hasLaunchyOriginView(
  sql: Sql | TransactionSql,
): Promise<boolean> {
  const [row] = await sql<{ available: boolean }[]>`
    SELECT to_regclass('starknet_launchy_origin_v1') IS NOT NULL AS available
  `;
  return row?.available === true;
}

function shortString(word: string): string {
  const hex = BigInt(word).toString(16);
  const bytes = Buffer.from(
    hex.padStart(hex.length + (hex.length % 2), "0"),
    "hex",
  );
  const text = bytes.toString("ascii");
  return bytes.every((byte) => byte >= 32 && byte <= 126) && text.trim()
    ? text
    : `0x${hex}`;
}

export async function readLaunchyTokens(
  sql: Sql | TransactionSql,
  previous: readonly Token[],
): Promise<Token[]> {
  if (!(await hasLaunchyOriginView(sql))) {
    if (previous.some((token) => token.tags?.includes("launchy"))) {
      throw new Error(
        "Launchy origin view is missing after a tagged export; preserving the previous export",
      );
    }
    console.warn(
      "Launchy origin view not installed; generating metadata from existing sources only",
    );
    return [];
  }
  const rows = await sql<OriginRow[]>`
    SELECT token_address::text, token_class::text, name_word::text,
           symbol_word::text, initial_supply::text
    FROM starknet_launchy_origin_v1
    WHERE chain_id = ${chainId} AND origin = 'launchy'
    ORDER BY starknet_launchy_origin_v1.token_address
  `;
  return rows.flatMap((row) => {
    const decimals = tokenDecimals.get(BigInt(row.token_class));
    if (decimals == null) return [];
    return [
      {
        chain_id: chainId,
        token_address: `0x${BigInt(row.token_address).toString(16)}`,
        token_name: shortString(row.name_word),
        token_symbol: shortString(row.symbol_word),
        token_decimals: decimals,
        total_supply: row.initial_supply,
        logo_url: null,
        visibility_priority: -1,
        sort_order: -1,
        tags: ["launchy"],
      },
    ];
  });
}

export function addLaunchyTokens(
  accumulator: TokenAccumulator,
  tokens: Token[],
): number {
  let added = 0;
  for (const token of tokens) {
    added += Number(
      accumulator.add(token, LAUNCHY_SOURCE.name, LAUNCHY_SOURCE.url),
    );
  }
  return added;
}

export function launchyOnlyKeys(
  provenance: readonly TokenProvenance[],
): Set<string> {
  return new Set(
    provenance
      .filter((source) => source.source_name === LAUNCHY_SOURCE.name)
      .map((source) => tokenKey(source.chain_id, source.token_address)),
  );
}

// Previous output can restore metadata from an unavailable independent source,
// but is never evidence of current origin or a source for orphaned launches.
export function previousIndependentTokens(
  previous: readonly Token[],
  provenance: readonly TokenProvenance[],
): Token[] {
  const launchyOnly = launchyOnlyKeys(provenance);
  return previous
    .filter(
      (token) =>
        !launchyOnly.has(tokenKey(token.chain_id, token.token_address)),
    )
    .map(({ tags, ...token }) => {
      // Launchy origin comes only from the live view; list-sourced tags such
      // as `qubyt` are restored with the rest of the previous row.
      const kept = tags?.filter((tag) => tag !== "launchy");
      return kept?.length ? { ...token, tags: kept } : token;
    });
}
