"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { ethers } = require("ethers");
const {
  validateConfig, parseOpenTime, encodeMint,
  totalCostWei, assertWithinBudget, privateKeysFromEnv,
} = require("../src/mint.js");

const base = {
  rpcUrls: ["https://rpc.example.com"],
  chainId: 56,
  contractAddress: "0x1111111111111111111111111111111111111111",
  abi: ["function mint(uint256 qty) payable"],
  functionName: "mint",
  args: [2],
  valueEth: "0.001",
  repeat: 1,
  openAt: null,
  maxGasPriceGwei: "3",
  maxTotalEth: "0.01",
  gasLimitCap: 500000,
};

test("config valid lolos dan value terkonversi", () => {
  const cfg = validateConfig(base);
  assert.strictEqual(cfg.valueWei, ethers.parseEther("0.001"));
  assert.strictEqual(cfg.contractAddress, "0x1111111111111111111111111111111111111111");
});

test("encode mint(2) selector + argumen benar", () => {
  const cfg = validateConfig(base);
  const data = encodeMint(cfg);
  const iface = new ethers.Interface(base.abi);
  assert.strictEqual(data, iface.encodeFunctionData("mint", [2]));
  assert.ok(data.startsWith(iface.getFunction("mint").selector));
});

test("guard: alamat kontrak invalid ditolak", () => {
  assert.throws(() => validateConfig({ ...base, contractAddress: "bukan-alamat" }), /contractAddress/);
});

test("guard: fungsi tidak ada di abi ditolak", () => {
  assert.throws(() => validateConfig({ ...base, functionName: "claim" }), /tidak ditemukan/);
});

test("guard: jumlah args salah ditolak", () => {
  assert.throws(() => validateConfig({ ...base, args: [] }), /argumen/);
});

test("guard: value > 0 pada fungsi non-payable ditolak", () => {
  assert.throws(
    () => validateConfig({ ...base, abi: ["function mint(uint256 qty)"] }),
    /payable/
  );
});

test("guard: value x repeat melewati maxTotalEth ditolak", () => {
  assert.throws(() => validateConfig({ ...base, valueEth: "0.02" }), /maxTotalEth/);
});

test("guard: maxTotalEth wajib > 0", () => {
  assert.throws(() => validateConfig({ ...base, maxTotalEth: "0" }), /maxTotalEth/);
});

test("parseOpenTime ISO, unix detik, unix ms, null", () => {
  assert.strictEqual(parseOpenTime(null), null);
  assert.strictEqual(parseOpenTime(1797170400), 1797170400000);
  assert.strictEqual(parseOpenTime(1797170400000), 1797170400000);
  assert.strictEqual(parseOpenTime("2026-12-13T14:00:00Z"), Date.parse("2026-12-13T14:00:00Z"));
  assert.throws(() => parseOpenTime("besok pagi"), /openAt/);
});

test("totalCostWei + assertWithinBudget", () => {
  const total = totalCostWei({
    valueWei: ethers.parseEther("0.001"),
    gasLimit: 200000n,
    gasPriceWei: ethers.parseUnits("1", "gwei"),
    repeat: 2,
    walletCount: 3,
  });
  // (0.001 + 200000*1gwei) * 2 * 3 = (0.001 + 0.0002) * 6 = 0.0072
  assert.strictEqual(total, ethers.parseEther("0.0072"));
  assert.doesNotThrow(() => assertWithinBudget(total, ethers.parseEther("0.01")));
  assert.throws(() => assertWithinBudget(total, ethers.parseEther("0.001")), /maxTotalEth/);
});

test("privateKeysFromEnv berurutan dan fallback koma", () => {
  assert.deepStrictEqual(
    privateKeysFromEnv({ PRIVATE_KEY_1: "aa", PRIVATE_KEY_2: "bb" }),
    ["aa", "bb"]
  );
  assert.deepStrictEqual(privateKeysFromEnv({ PRIVATE_KEYS: "aa, bb" }), ["aa", "bb"]);
  assert.deepStrictEqual(privateKeysFromEnv({}), []);
});
