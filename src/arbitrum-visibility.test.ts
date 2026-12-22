import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "bun:test";
import { tokenKey } from "./token-list";
import type { TokenListDocument } from "./types";

const curated = JSON.parse(
  readFileSync(resolve(import.meta.dir, "..", "curated-tokens.json"), "utf8"),
) as TokenListDocument;

function arbitrumToken(address: string) {
  const key = tokenKey("42161", address);
  return curated.tokens.find(
    (token) => tokenKey(token.chain_id, token.token_address) === key,
  );
}

// The Uniswap default list names a generated Arbitrum gateway address for these
// coins. Each project uses another deployment, which CoinGecko maps to the coin.
const GATEWAY_COPIES: [symbol: string, copy: string, deployment: string][] = [
  [
    "ANKR",
    "0x1bfc5d35bf0f7b9e15dc24c78b8c02dbc1e95447",
    "0xaeaeed23478c3a4b798e4ed40d8b7f41366ae861",
  ],
  [
    "APE",
    "0x74885b4d524d497261259b38900f54e6dbad2210",
    "0x7f9fbf9bdd3f4105c478b996b648fe6e828a1e98",
  ],
  [
    "ATH",
    "0xc7def82ba77baf30bbbc9b6162dc075b49092fb4",
    "0xc87b37a581ec3257b734886d9d3a581f5a9d056c",
  ],
  [
    "CAKE",
    "0xcdc343ebf71e38f003ed6c80171f5b8d7cf58860",
    "0x1b896893dfc86bb67cf57767298b9073d2c1ba2c",
  ],
  [
    "ENA",
    "0xdf8f0c63d9335a0abd89f9f752d293a98ea977d8",
    "0x58538e6a46e07434d7e7375bc268d3cb839c0133",
  ],
  [
    "ETHFI",
    "0x07d65c18cecba423298c0aeb5d2beded4dfd5736",
    "0x7189fb5b6504bbff6a852b13b7b82a3c118fdc27",
  ],
  [
    "EV",
    "0x37058c4b45fdfc8953fb453da4d6d83670ecdf9d",
    "0xe7e7e741c23a4767831a56a8c99f522c5ac1e7e7",
  ],
  [
    "FRAX",
    "0x7468a5d8e02245b00e8c0217fce021c70bc51305",
    "0x17fc002b466eec40dae837fc4be5c67993ddbd6f",
  ],
  [
    "FXS",
    "0xd9f9d2ee2d3efe420699079f16d9e924afffdea4",
    "0x9d2f299715d94d8a7e6f5eaa8e654e8c74a988a7",
  ],
  [
    "L3",
    "0xf03a553fbcb2f52daae15170347830e5d3d16096",
    "0x46777c76dbbe40fabb2aab99e33ce20058e76c59",
  ],
  [
    "MORPHO",
    "0xe390c0b46bd723995be02640e6f1e1c802f620ac",
    "0x40bd670a58238e6e230c430bbb5ce6ec0d40df48",
  ],
  [
    "PEPE",
    "0x35e6a59f786d9266c7961ea28c7b768b33959cbb",
    "0x25d887ce7a35172c62febfd67a1856f20faebb00",
  ],
  [
    "PYUSD",
    "0x327006c8712fe0abdbbd55b7999db39b0967342e",
    "0x46850ad61c2b7d64d08c9c754f45254596696984",
  ],
  [
    "RLC",
    "0xe575586566b02a16338c199c23ca6d295d794e66",
    "0xe649e6a1f2afc63ca268c2363691cecaf75cf47c",
  ],
  [
    "STG",
    "0xe018c7a3d175fb0fe15d70da2c874d3ca16313ec",
    "0x6694340fc020c5e6b96567843da2df01b2ce1eb6",
  ],
  [
    "SYN",
    "0x1bcfc0b4ee1471674cd6a9f6b363a034375ead84",
    "0x080f6aed32fc474dd5717105dba5ea57268f46eb",
  ],
  [
    "tBTC",
    "0x7e2a1edee171c5b19e6c54d73752396c0a572594",
    "0x6c84a8f1c29108f47a79964b5fe888d4f4d0de40",
  ],
  [
    "VSN",
    "0xf78493cee6cd8ecfc32faa6187d4249f3922ab2c",
    "0x6fbbbd8bfb1cd3986b1d05e7861a0f62f87db74b",
  ],
  [
    "XSGD",
    "0xa05245ade25cc1063ee50cf7c083b4524c1c4302",
    "0xe333e7754a2dc1e020a162ecab019254b9dab653",
  ],
];

test("USDG on Arbitrum is prominent and prices ETH in dollars", () => {
  const usdg = arbitrumToken("0x004B506865409877C9fA29bfb1ebA929984B9bbC");
  const eth = arbitrumToken("0x0");
  expect(usdg?.visibility_priority).toBe(3);
  expect(usdg?.sort_order).toBeGreaterThan(eth?.sort_order ?? Infinity);
});

test.each(GATEWAY_COPIES)(
  "%s on Arbitrum shows the deployment in use, not the gateway copy",
  (_symbol, copy, deployment) => {
    expect(arbitrumToken(copy)?.visibility_priority).toBe(0);
    expect(arbitrumToken(deployment)?.visibility_priority).toBe(1);
  },
);
