# auto-mint-evm

Mint otomatis untuk jaringan EVM (BNB Chain, Ethereum, Polygon, Base, dan
sejenisnya), jalan di komputer/server **milikmu sendiri**. Cukup Node.js —
tidak butuh VPS khusus, tidak bergantung layanan siapa pun.

Aman secara default:

- **Dry-run dulu.** Tanpa flag `--live`, tool hanya mengecek saldo,
  mensimulasikan transaksi (`eth_call`), mengestimasi gas, dan menampilkan
  rencana. Tidak ada broadcast.
- **Simulasi gagal = STOP.** Transaksi yang akan revert tidak dikirim.
- **Batas keras.** Gas price, total bayar (value + gas, semua wallet), dan
  gas limit punya cap di config. Lewat batas = berhenti, bukan lanjut.
- **Private key tidak pernah dicetak** dan hanya dibaca dari `.env` lokalmu.

Tool ini hanya memanggil fungsi mint publik sesuai aturan project. Tidak ada
bypass captcha, whitelist, atau voucher, dan tidak ada approval token.

## Syarat

- Node.js >= 18 (`node --version`)
- Wallet EVM milikmu sendiri dengan saldo native coin untuk gas (+ harga mint
  bila berbayar)
- Alamat kontrak + fungsi mint dari sumber resmi project yang kamu ikuti

## Pasang

```bash
git clone https://github.com/erikz86/auto-mint-evm.git
cd auto-mint-evm
npm install
```

## Langkah 1 — isi private key (aman)

```bash
./isi-pk.sh        # 1 wallet
./isi-pk.sh 3      # 3 wallet
```

Paste private key lalu Enter; tulisannya **tidak terlihat di layar**, itu
normal. Hasilnya tersimpan di `.env` dengan izin `chmod 600`.

Atau manual: salin `.env.example` menjadi `.env`, isi `PRIVATE_KEY_1=...`,
lalu `chmod 600 .env`.

> **Peringatan keamanan:** private key = kunci penuh wallet. Jangan kirim ke
> siapa pun (termasuk lewat email/chat), jangan commit `.env` ke Git
> (sudah masuk `.gitignore`), dan pakai wallet khusus mint dengan saldo
> secukupnya — bukan wallet utama tempat menyimpan aset besar.

## Langkah 2 — buat config

```bash
cp config.example.json config.json
```

Edit `config.json`:

| Field | Arti |
|---|---|
| `rpcUrls` | Daftar RPC jaringan tujuan. Tx yang sama dibroadcast ke semuanya sekaligus biar cepat sampai. |
| `chainId` | ID jaringan, contoh BSC `56`, Ethereum `1`, Polygon `137`, Base `8453`. |
| `contractAddress` | Alamat kontrak mint dari sumber resmi project. Cek ulang, jangan dari DM/reply orang asing. |
| `abi` | Fragment fungsi mint, contoh `["function mint(uint256 qty) payable"]`. |
| `functionName` | Nama fungsi, contoh `mint`. |
| `args` | Argumen fungsi, contoh `[1]` untuk qty 1. |
| `valueEth` | Harga mint per transaksi dalam native coin, contoh `"0.001"`. Mint gratis: `"0"`. |
| `repeat` | Berapa kali mint per wallet (default 1). |
| `openAt` | Jam open: ISO 8601 (`"2026-12-13T14:00:00Z"`) atau unix detik. `null` = langsung. |
| `maxGasPriceGwei` | Cap gas price. Di atas ini tool berhenti. |
| `maxTotalEth` | **Batas total bayar** value + gas semua wallet. Pengaman dompet, wajib diisi masuk akal. |
| `gasLimitCap` | Cap estimasi gas. Estimasi di atas ini = berhenti (tanda fungsi/kontrak salah). |
| `prewarmSeconds` | Detik sebelum open untuk memanaskan koneksi RPC (default 6). |

Contoh config di repo ini generik dengan alamat kontrak nol — **wajib kamu
ganti** dengan kontrak project yang kamu ikuti.

## Langkah 3 — dry-run

```bash
npm run mint
```

Tool mengecek: chainId RPC cocok, kontrak benar-benar ada, saldo cukup,
simulasi lolos, estimasi gas wajar, total biaya di dalam `maxTotalEth`.
Bila ada yang tidak beres, tool berhenti dan menjelaskan penyebabnya.

Catatan: bila `openAt` masih di masa depan, dry-run menunggu sampai jam open
lalu mensimulasikan — jadi untuk tes awal, jalankan dry-run dengan
`openAt: null` pada kontrak yang sudah buka, atau terima bahwa simulasi
sebelum open bisa gagal karena mint belum dibuka kontraknya.

## Langkah 4 — live

```bash
npm run mint -- --live
```

Bila `openAt` diisi, tool menunggu presisi sampai jam itu, memanaskan
koneksi RPC beberapa detik sebelumnya, lalu menembak semua wallet
**paralel serempak** dan membroadcast tiap tx ke semua RPC di config
sekaligus. Hasil tiap tx (hash, block, gas terpakai) ditampilkan dan
diverifikasi dari receipt.

Config lain bisa dipilih: `node src/mint.js --config config-lain.json --live`

## Multi-wallet

Isi `PRIVATE_KEY_1`, `PRIVATE_KEY_2`, dst di `.env`. Semua wallet menembak
paralel. **Patuhi aturan project**: banyak project membatasi mint per wallet
dan melarang sybil/multi-akun untuk mengakali batas. Tool ini untuk wallet
milikmu sendiri sesuai aturan yang berlaku; pelanggaran aturan project adalah
tanggung jawab pengguna.

## Guard yang selalu jalan

1. chainId RPC harus sama dengan config.
2. Kontrak harus punya code di chain itu (bukan alamat kosong/salah jaringan).
3. Private key duplikat = STOP.
4. Gas price di atas `maxGasPriceGwei` = STOP.
5. Simulasi `eth_call` gagal = STOP wallet itu, tidak broadcast.
6. Estimasi gas di atas `gasLimitCap` = STOP.
7. Saldo tidak cukup untuk value + gas = STOP.
8. Total rencana (value + gas) x repeat x wallet di atas `maxTotalEth` = STOP.
9. Receipt revert = dilaporkan gagal, tidak retry broadcast otomatis.

## Tes

```bash
npm test
```

Unit test config, encode, dan guard — tanpa jaringan, tanpa broadcast.

## Risiko

- Mint bisa gagal (sold out, FCFS kalah cepat, kontrak pause). Gas tx yang
  revert tetap terbakar.
- Harga mint dan nilai NFT/token hasil mint tidak dijamin siapa pun.
  Tool ini bukan saran keuangan.
- Salah alamat kontrak = dana bisa hilang. Verifikasi dari sumber resmi
  project sebelum `--live`.
- Jalankan hanya di mesin yang kamu percaya. Siapa pun yang bisa membaca
  `.env` bisa menguras wallet itu.

## Lisensi

MIT — lihat [LICENSE](LICENSE).
