#!/usr/bin/env node
"use strict";
/**
 * auto-mint-evm — mint EVM umum, aman secara default.
 *
 * Default DRY-RUN: cek saldo, simulasi eth_call, estimasi gas, tampilkan
 * rencana. Broadcast HANYA bila flag --live diberikan eksplisit.
 *
 * Private key hanya dibaca dari .env lokal pengguna (PRIVATE_KEY_1, _2, ...)
 * dan tidak pernah dicetak ke log.
 */
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const ROOT = path.join(__dirname, "..");

// ---------- util ----------
function mask(addr) {
  return addr.slice(0, 6) + "…" + addr.slice(-4);
}
function log(...a) {
  console.log(new Date().toISOString(), ...a);
}
function fail(msg) {
  throw new Error(msg);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- .env sederhana (tanpa dependensi) ----------
function loadEnv(file = path.join(ROOT, ".env")) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

function privateKeysFromEnv(env) {
  const keys = [];
  for (let i = 1; ; i++) {
    const v = env[`PRIVATE_KEY_${i}`];
    if (!v) break;
    keys.push(v.trim());
  }
  if (keys.length === 0 && env.PRIVATE_KEYS) {
    keys.push(...env.PRIVATE_KEYS.split(",").map((s) => s.trim()).filter(Boolean));
  }
  return keys;
}

// ---------- config ----------
function parseOpenTime(openAt) {
  if (openAt === null || openAt === undefined || openAt === "") return null;
  if (typeof openAt === "number") {
    // unix detik atau milidetik
    return openAt > 1e12 ? openAt : openAt * 1000;
  }
  const t = Date.parse(openAt);
  if (Number.isNaN(t)) fail(`openAt tidak valid: ${openAt} (pakai ISO 8601 atau unix detik)`);
  return t;
}

function validateConfig(cfg) {
  if (!cfg || typeof cfg !== "object") fail("config harus objek JSON");
  if (!Array.isArray(cfg.rpcUrls) || cfg.rpcUrls.length === 0)
    fail("rpcUrls wajib array berisi minimal 1 URL RPC");
  for (const u of cfg.rpcUrls)
    if (!/^https?:\/\//.test(u)) fail(`rpcUrls tidak valid: ${u}`);
  if (!Number.isInteger(cfg.chainId) || cfg.chainId <= 0)
    fail("chainId wajib bilangan bulat positif");
  if (!ethers.isAddress(cfg.contractAddress || ""))
    fail("contractAddress tidak valid");
  if (!Array.isArray(cfg.abi) || cfg.abi.length === 0)
    fail('abi wajib array fragment, contoh ["function mint(uint256 qty) payable"]');
  if (!cfg.functionName || typeof cfg.functionName !== "string")
    fail("functionName wajib diisi");
  if (!Array.isArray(cfg.args)) fail("args wajib array (boleh kosong [])");

  const iface = new ethers.Interface(cfg.abi);
  let fn = null;
  try {
    fn = iface.getFunction(cfg.functionName);
  } catch {
    fn = null;
  }
  if (!fn) fail(`functionName "${cfg.functionName}" tidak ditemukan di abi`);
  if (cfg.args.length !== fn.inputs.length)
    fail(`args berisi ${cfg.args.length}, fungsi ${cfg.functionName} butuh ${fn.inputs.length} argumen`);

  const valueWei = ethers.parseEther(String(cfg.valueEth ?? "0"));
  if (valueWei < 0n) fail("valueEth tidak boleh negatif");
  if (valueWei > 0n && fn.stateMutability !== "payable")
    fail(`valueEth > 0 tapi fungsi ${cfg.functionName} bukan payable di abi`);

  const repeat = cfg.repeat ?? 1;
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 100)
    fail("repeat wajib bilangan bulat 1..100");

  const maxTotalWei = ethers.parseEther(String(cfg.maxTotalEth ?? "0"));
  if (maxTotalWei <= 0n)
    fail("maxTotalEth wajib > 0 (batas total value + gas semua wallet, pengaman dompet)");

  const maxGasPriceWei = ethers.parseUnits(String(cfg.maxGasPriceGwei ?? "0"), "gwei");
  if (maxGasPriceWei <= 0n) fail("maxGasPriceGwei wajib > 0");

  const gasLimitCap = BigInt(cfg.gasLimitCap ?? 500000);
  if (gasLimitCap <= 0n) fail("gasLimitCap wajib > 0");

  // value saja (belum gas) tidak boleh sudah melewati batas total per wallet
  // dihitung penuh nanti sesudah jumlah wallet diketahui; di sini cek kasar 1 wallet.
  if (valueWei * BigInt(repeat) > maxTotalWei)
    fail("valueEth x repeat sudah melewati maxTotalEth");

  return {
    rpcUrls: cfg.rpcUrls,
    chainId: cfg.chainId,
    contractAddress: ethers.getAddress(cfg.contractAddress),
    abi: cfg.abi,
    functionName: cfg.functionName,
    args: cfg.args,
    valueWei,
    repeat,
    openAtMs: parseOpenTime(cfg.openAt),
    maxTotalWei,
    maxGasPriceWei,
    gasLimitCap,
    prewarmSeconds: cfg.prewarmSeconds ?? 6,
  };
}

function encodeMint(cfg) {
  const iface = new ethers.Interface(cfg.abi);
  return iface.encodeFunctionData(cfg.functionName, cfg.args);
}

/** Total biaya maksimum rencana: (value + gasLimit*gasPrice) x repeat x wallet. */
function totalCostWei({ valueWei, gasLimit, gasPriceWei, repeat, walletCount }) {
  return (valueWei + gasLimit * gasPriceWei) * BigInt(repeat) * BigInt(walletCount);
}

function assertWithinBudget(totalWei, maxTotalWei) {
  if (totalWei > maxTotalWei)
    fail(
      `total biaya rencana ${ethers.formatEther(totalWei)} melewati maxTotalEth ` +
        `${ethers.formatEther(maxTotalWei)} — STOP, tidak ada broadcast`
    );
}

// ---------- alur utama ----------
async function main(argv = process.argv.slice(2)) {
  const live = argv.includes("--live");
  const cfgIdx = argv.indexOf("--config");
  const cfgPath = cfgIdx >= 0 ? argv[cfgIdx + 1] : path.join(ROOT, "config.json");
  if (!fs.existsSync(cfgPath))
    fail(`config tidak ditemukan: ${cfgPath} (salin config.example.json menjadi config.json lalu edit)`);
  const cfg = validateConfig(JSON.parse(fs.readFileSync(cfgPath, "utf8")));
  const data = encodeMint(cfg);

  const env = { ...loadEnv(), ...process.env };
  const keys = privateKeysFromEnv(env);
  if (keys.length === 0)
    fail("tidak ada PRIVATE_KEY_1 di .env — jalankan ./isi-pk.sh atau salin .env.example menjadi .env");
  const wallets = keys.map((k) => new ethers.Wallet(k));
  const addrs = wallets.map((w) => w.address);
  if (new Set(addrs).size !== addrs.length) fail("ada private key duplikat di .env — STOP");

  const providers = cfg.rpcUrls.map((u) => new ethers.JsonRpcProvider(u, cfg.chainId));
  const provider = providers[0];

  // Guard: chainId RPC cocok + kontrak benar-benar ada code-nya.
  const net = await provider.getNetwork();
  if (Number(net.chainId) !== cfg.chainId)
    fail(`chainId RPC ${net.chainId} != config ${cfg.chainId} — STOP`);
  const code = await provider.getCode(cfg.contractAddress);
  if (!code || code === "0x") fail(`kontrak ${cfg.contractAddress} tidak ada code di chain ini — STOP`);

  log(live ? "MODE LIVE — broadcast diaktifkan" : "MODE DRY-RUN — tidak ada broadcast (pakai --live untuk eksekusi)");
  log(`Kontrak ${cfg.contractAddress} chain ${cfg.chainId} fungsi ${cfg.functionName}(${cfg.args.join(",")})`);
  log(`Value per mint ${ethers.formatEther(cfg.valueWei)} | repeat ${cfg.repeat} | wallet ${wallets.length}`);
  if (wallets.length > 1)
    log("PERINGATAN multi-wallet: patuhi aturan project (batas per wallet / anti-sybil). Tanggung jawab pengguna.");

  // Tunggu jam open (presisi), pre-warm koneksi menjelang open.
  if (cfg.openAtMs) {
    let warmed = false;
    for (;;) {
      const sisa = cfg.openAtMs - Date.now();
      if (sisa <= 0) break;
      if (!warmed && sisa <= cfg.prewarmSeconds * 1000) {
        warmed = true;
        Promise.allSettled(providers.map((p) => p.getBlockNumber()))
          .then(() => log("Pre-warm koneksi RPC selesai."));
      }
      if (sisa > 60000) log(`Menunggu open ${new Date(cfg.openAtMs).toISOString()} (${Math.ceil(sisa / 1000)} detik lagi)`);
      await sleep(Math.min(sisa, sisa > 60000 ? 30000 : 250));
    }
    log("Jam open tercapai.");
  }

  // Fase 1 (paralel): saldo + simulasi + estimasi gas + nonce + fee per wallet.
  const fee = await provider.getFeeData();
  const gasPriceWei = fee.gasPrice ?? fee.maxFeePerGas ?? 0n;
  if (gasPriceWei === 0n) fail("RPC tidak memberi gas price — STOP");
  if (gasPriceWei > cfg.maxGasPriceWei)
    fail(`gas price ${ethers.formatUnits(gasPriceWei, "gwei")} gwei melewati cap ${ethers.formatUnits(cfg.maxGasPriceWei, "gwei")} gwei — STOP`);

  const plans = await Promise.all(
    wallets.map(async (w) => {
      const [balance, nonce] = await Promise.all([
        provider.getBalance(w.address),
        provider.getTransactionCount(w.address, "pending"),
      ]);
      let gasEst;
      try {
        // Simulasi persis tx yang akan dikirim (eth_call), lalu estimasi gas.
        await provider.call({ from: w.address, to: cfg.contractAddress, data, value: cfg.valueWei });
        gasEst = await provider.estimateGas({ from: w.address, to: cfg.contractAddress, data, value: cfg.valueWei });
      } catch (e) {
        fail(`simulasi gagal untuk ${mask(w.address)}: ${(e.shortMessage || e.message || e).toString().slice(0, 200)} — STOP wallet ini`);
      }
      if (gasEst > cfg.gasLimitCap)
        fail(`estimasi gas ${gasEst} melewati gasLimitCap ${cfg.gasLimitCap} untuk ${mask(w.address)} — STOP`);
      const gasLimit = (gasEst * 120n) / 100n;
      const need = (cfg.valueWei + gasLimit * gasPriceWei) * BigInt(cfg.repeat);
      log(`${mask(w.address)} saldo ${ethers.formatEther(balance)} | estimasi gas ${gasEst} | kebutuhan maks ${ethers.formatEther(need)}`);
      if (balance < need) fail(`saldo ${mask(w.address)} tidak cukup untuk value + gas — STOP`);
      return { wallet: w, nonce, gasLimit };
    })
  );

  const maxGasLimit = plans.reduce((m, p) => (p.gasLimit > m ? p.gasLimit : m), 0n);
  assertWithinBudget(
    totalCostWei({ valueWei: cfg.valueWei, gasLimit: maxGasLimit, gasPriceWei, repeat: cfg.repeat, walletCount: wallets.length }),
    cfg.maxTotalWei
  );

  if (!live) {
    log("DRY-RUN selesai: simulasi lolos, rencana dalam batas. Jalankan ulang dengan --live untuk broadcast.");
    return { dryRun: true, wallets: addrs };
  }

  // Fase 2: sign lokal + broadcast raw tx yang sama ke semua RPC, wallet paralel.
  const results = [];
  for (let r = 0; r < cfg.repeat; r++) {
    const round = await Promise.all(
      plans.map(async (p) => {
        const tx = {
          to: cfg.contractAddress,
          data,
          value: cfg.valueWei,
          nonce: p.nonce + r,
          gasLimit: p.gasLimit,
          gasPrice: gasPriceWei,
          chainId: cfg.chainId,
          type: 0,
        };
        const signed = await p.wallet.signTransaction(tx);
        const sends = await Promise.allSettled(providers.map((pr) => pr.broadcastTransaction(signed)));
        const ok = sends.filter((s) => s.status === "fulfilled").length;
        if (ok === 0) fail(`semua RPC menolak broadcast ${mask(p.wallet.address)}`);
        const hash = ethers.keccak256(signed);
        log(`${mask(p.wallet.address)} tx terkirim ${hash} (diterima ${ok}/${providers.length} RPC)`);
        const receipt = await provider.waitForTransaction(hash, 1, 180000);
        if (!receipt || receipt.status !== 1) fail(`tx ${hash} gagal/revert di chain`);
        log(`${mask(p.wallet.address)} SUKSES block ${receipt.blockNumber} gasUsed ${receipt.gasUsed}`);
        return { address: p.wallet.address, hash, blockNumber: receipt.blockNumber };
      })
    );
    results.push(...round);
  }
  log(`Selesai: ${results.length} tx sukses.`);
  return { dryRun: false, results };
}

if (require.main === module) {
  main().catch((e) => {
    console.error("STOP:", e.message || e);
    process.exit(1);
  });
}

module.exports = { validateConfig, parseOpenTime, encodeMint, totalCostWei, assertWithinBudget, privateKeysFromEnv, mask };
