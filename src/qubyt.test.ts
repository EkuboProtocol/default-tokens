import { expect, test } from "bun:test";
import { previousIndependentTokens } from "./launchy";
import { addQubytTokens, QUBYT_SOURCE } from "./qubyt";
import { CURATED_SOURCE } from "./sources";
import { TokenAccumulator, tokenKey } from "./token-list";
import type { StandardTokenListToken, Token } from "./types";

const MAIN =
  "0x07a8463abb62b8dbd2c9852ec82c9711122897eaf2b55800e22a63db03c81c06";
const DEX =
  "0x0254a3b61e824c8493275cf7d6520a9e6d0e87efb698cb484e33bef0ed3e3264";
const STARKNET = "23448594291968334";

function row(address: string, launcher = MAIN): StandardTokenListToken {
  return {
    chainId: "0x534e5f4d41494e",
    address,
    name: "Launch",
    symbol: "LNCH",
    decimals: 18,
    logoURI: "https://qubyt.fun/ipfs/logo",
    extensions: { launchpad: "Qubyt", launcher },
  };
}

const listed: Token = {
  chain_id: STARKNET,
  token_address: "0xab",
  token_name: "Listed",
  token_symbol: "LIST",
  token_decimals: 18,
  logo_url: "https://example.com/listed.png",
  visibility_priority: 0,
  sort_order: 0,
};

test("adds Ekubo-pool launches at -1 with the qubyt tag", () => {
  const accumulator = new TokenAccumulator();
  expect(addQubytTokens(accumulator, { tokens: [row("0x0aa")] })).toBe(1);
  const key = tokenKey(STARKNET, "0xaa");
  expect(accumulator.tokens.get(key)).toMatchObject({
    chain_id: STARKNET,
    visibility_priority: -1,
    sort_order: -1,
    logo_url: "https://qubyt.fun/ipfs/logo",
    tags: ["qubyt"],
  });
  expect(accumulator.provenance.get(key)?.source_name).toBe(QUBYT_SOURCE.name);
});

test("reads only reviewed launchers on Starknet mainnet", () => {
  const accumulator = new TokenAccumulator();
  const otherChain = { ...row("0xa3"), chainId: 1 };
  const noLauncher = { ...row("0xa2"), extensions: { launchpad: "Qubyt" } };
  const added = addQubytTokens(accumulator, {
    tokens: [row("0xa1", DEX), noLauncher, otherChain, row("bad")],
  });
  expect(added).toBe(0);
  expect(accumulator.tokens.size).toBe(0);
});

test("tags an already listed token without changing it", () => {
  const accumulator = new TokenAccumulator();
  accumulator.add(listed, "AVNU Starknet tokens", "https://avnu");
  expect(addQubytTokens(accumulator, { tokens: [row("0xab")] })).toBe(0);
  const token = accumulator.tokens.get(tokenKey(STARKNET, "0xab"));
  expect(token).toMatchObject({
    token_name: "Listed",
    visibility_priority: 0,
    logo_url: "https://example.com/listed.png",
    tags: ["qubyt"],
  });
});

test("never tags curated rows", () => {
  const accumulator = new TokenAccumulator();
  accumulator.add(listed, CURATED_SOURCE.name, CURATED_SOURCE.url);
  addQubytTokens(accumulator, { tokens: [row("0xab")] });
  expect(accumulator.tokens.get(tokenKey(STARKNET, "0xab"))?.tags).toBe(
    undefined,
  );
});

test("previous output keeps the qubyt tag and drops launchy", () => {
  const restored = previousIndependentTokens(
    [{ ...listed, tags: ["launchy", "qubyt"] }],
    [],
  );
  expect(restored[0]?.tags).toEqual(["qubyt"]);
});

test("rejects a document without a token array", () => {
  expect(() =>
    addQubytTokens(new TokenAccumulator(), {} as { tokens: [] }),
  ).toThrow("did not return a token list");
});
