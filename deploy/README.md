# Deploy

Backend ini berjalan sebagai dua layanan systemd: `cstyle-api` dan
`cstyle-worker`. Keduanya WAJIB hidup — penjelasannya di bawah.

## Sehari-hari

```bash
sudo ./scripts/deploy.sh
```

Skrip itu menarik perubahan, menyelaraskan paket, membangun, menjalankan uji,
menyelaraskan indeks, lalu menyalakan ulang kedua layanan dan memastikan
API benar-benar menjawab.

Pilihan lain:

```bash
sudo ./scripts/deploy.sh --periksa        # bangun + uji saja, layanan tidak disentuh
sudo ./scripts/deploy.sh --lewati-uji     # lebih cepat, untuk perbaikan mendesak
sudo ./scripts/deploy.sh --lewati-indeks  # lewati penyelarasan indeks
```

Jalankan `--periksa` lebih dulu kalau ragu: ia berhenti sebelum menyentuh
basis data maupun layanan.

## Pindah dari PM2 (sekali saja)

Sebelumnya kedua proses dijalankan PM2. Langkah di bawah memindahkannya ke
systemd. Ada jeda mati beberapa detik.

**1. Pasang unit file.**

```bash
sudo cp deploy/cstyle-api.service deploy/cstyle-worker.service /etc/systemd/system/
sudo systemctl daemon-reload
```

Periksa dulu isinya kalau jalur atau nama penggunanya berbeda dari:

- `WorkingDirectory=/home/danielrudianto/Cstyle-Node-2.0`
- `User=danielrudianto`

**2. Pastikan hasil build ada.**

`dist/` tidak lagi ikut dikomit, jadi ia harus dibangun di server:

```bash
npm ci && npm run build
```

**3. Matikan PM2, nyalakan systemd.**

Berurutan, jangan dibalik — dua proses yang memegang porta yang sama akan
membuat yang kedua mati saat start, dan gejalanya membingungkan.

```bash
pm2 delete server worker
pm2 save
sudo systemctl enable --now cstyle-api cstyle-worker
```

**4. Cabut PM2 dari startup.**

Tanpa ini, PM2 menyala lagi setiap kali server reboot dan merebut porta dari
systemd.

```bash
pm2 unstartup systemd
```

**5. Pastikan hidup.**

```bash
systemctl status cstyle-api cstyle-worker --no-pager
curl -o /dev/null -s -w 'HTTP %{http_code}\n' http://127.0.0.1:5000/
```

Jawaban 404 sudah benar — aplikasi ini memang tidak punya endpoint di akar
alamat. Yang salah adalah kode `000`, yang berarti tidak ada jawaban sama
sekali.

## Migrasi indeks nomor nota (sekali saja)

Keunikan `bills.name` berpindah dari global menjadi gabungan
`{ storeID, name }`. Mongoose membuat indeks baru sendiri, tetapi TIDAK
membuang indeks lama — selama indeks lama masih ada, nomor yang sama dari dua
toko tetap ditolak database dan perbaikannya tidak berlaku.

Jalankan **sebelum** merilis kode baru:

```bash
mongosh Cstyle --quiet --file scripts/migrate-bill-name-index.js
```

Skrip itu memeriksa dulu apakah ada pasangan `{ storeID, name }` kembar, lalu
membuat indeks baru sebelum membuang yang lama — jadi pada tiap saat selalu ada
yang menjaga. Aman diulang, dan berhenti sendiri kalau menemukan kembaran.

## Menaikkan versi Node

Dua hal yang menentukan berhasil atau tidaknya, dan keduanya mudah terlewat.

**Satu: pasang lewat apt NodeSource, jangan nvm atau snap.**

Kedua unit systemd menjalankan `/usr/bin/node` secara harfiah:

```
ExecStart=/usr/bin/node dist/server.js
```

NodeSource memasang tepat ke jalur itu, jadi unitnya tidak perlu disentuh sama
sekali. nvm memasang ke `~/.nvm/versions/node/...` dan systemd TIDAK membaca
profil shell — layanan akan tetap memakai Node lama, atau gagal menyala kalau
`/usr/bin/node` sudah tidak ada. snap juga meleset, ke `/snap/bin/node`.

Kalau terpaksa memakai nvm, `ExecStart` di kedua unit harus diubah ke jalur
absolutnya, lalu `sudo systemctl daemon-reload`.

**Dua: node_modules WAJIB dipasang ulang.**

Proyek ini memuat tiga modul native — `bcrypt`, `msgpackr-extract` (lewat
BullMQ), dan `esbuild`. Ketiganya dikompilasi untuk satu ABI Node tertentu.

Bentuk gagalnya yang berbahaya: sesudah Node naik versi, prosesnya **tetap
menyala**, `systemctl status` melaporkan active, dan pemantauan terlihat
normal. Yang gagal adalah SETIAP login — karena `bcrypt` baru disentuh saat
permintaan masuk, bukan saat start.

`deploy.sh` sekarang memeriksanya sendiri: ia mencoba memuat `bcrypt`, dan
kalau gagal, `node_modules` dibuang lalu dipasang ulang. Jadi urutannya cukup:

```bash
sudo apt install -y nodejs        # dari repo NodeSource
node --version                    # pastikan sudah versi baru
sudo ./scripts/deploy.sh
```

Versi yang disarankan **Node 22**, alasannya sederhana: mesin pengembangan
memakai v22.22.0, dan menyamakan keduanya menghilangkan satu sumber perbedaan
yang paling sering menyulitkan penelusuran. Batas bawahnya Node 18 — itu yang
diminta `bcrypt` di `engines`, dan `deploy.sh` menolak di bawah itu.

## Kenapa worker tidak boleh dilupakan

Worker bukan pelengkap. Dialah yang menjalankan mesin FIFO: setiap nota yang
masuk dari kasir menghasilkan job `insertStockOut`, dan job itulah yang
menghitung harga pokok penjualan.

Tanpa worker, API tetap menjawab seperti biasa dan tidak ada yang terlihat
salah — nota tetap tersimpan, stok tetap berkurang. Yang tidak terjadi adalah
perhitungan harga pokoknya. Ketahuannya baru saat laporan dibuka, mungkin
berhari-hari kemudian.

Karena itu `deploy.sh` selalu menyalakan ulang keduanya.

## Melihat log

PM2 punya `pm2 logs`; padanannya di systemd:

```bash
sudo journalctl -u cstyle-api -f              # ikuti langsung
sudo journalctl -u cstyle-worker -n 100       # seratus baris terakhir
sudo journalctl -u cstyle-api --since '10 min ago'
```

Aplikasi juga menulis ke `logs/debug.log` dan `logs/error.log` lewat
`@ptkdev/logger`, tetapi jurnal systemd lebih dapat diandalkan: ia menangkap
juga galat yang terjadi sebelum logger sempat menyala.

## Kalau layanan gagal menyala

Tiga penyebab yang paling sering, berurut dari yang paling sering:

1. **`.env` tidak terbaca.** Layanan berjalan sebagai `danielrudianto`. Kalau
   `git pull` dijalankan sebagai root, berkasnya berganti pemilik dan layanan
   mati berulang tanpa pesan. `deploy.sh` mengembalikan kepemilikan di akhir;
   kalau menjalankan langkahnya manual, kerjakan sendiri:
   `sudo chown -R danielrudianto:danielrudianto .`

2. **`dist/` kosong.** Sejak `dist/` tidak lagi dikomit, `git pull` saja tidak
   cukup. Harus `npm run build`.

3. **MongoDB atau Redis belum siap.** Unit file sudah menyebut keduanya di
   `After=`, tetapi `After=` hanya mengatur urutan — bukan kesiapan. Kalau
   MongoDB lambat menyala, `Restart=always` akan mencobanya lagi tiap 5 detik
   sampai berhasil.

## Cek kesehatan: `GET /health`

```bash
curl -s http://127.0.0.1:5000/health
# {"ok":true,"checks":{"mongo":"ok","redis":"ok","worker":"ok"}}
```

HTTP 200 kalau ketiganya `ok`, 503 kalau ada yang `fail`/`timeout`. Worker
ikut diperiksa karena API yang hidup tanpa worker terlihat normal sampai
laporan HPP dibuka. Endpoint ini terbuka tanpa login dan hanya berisi status —
tidak ada data, versi, atau pesan galat.

`deploy.sh` sekarang menunggu `/health` = 200 (sampai 30 detik) sebelum
menyatakan selesai.

## Deploy otomatis (sekali pasang)

Alurnya:

1. Push ke `main` di GitHub.
2. GitHub Actions (`.github/workflows/ci.yml`) menjalankan typecheck, uji, dan
   build. Kalau hijau, branch **`release`** dimajukan ke commit itu.
3. Di server, `cstyle-auto-deploy.timer` tiap 3 menit memeriksa `release`.
   Ada commit baru → `deploy.sh` → `/health`.
4. Kalau gagal di langkah mana pun, server **kembali sendiri** ke commit
   sebelumnya, membangun ulang, menyalakan ulang, dan menandai commit yang
   gagal supaya tidak dicoba lagi tiap 3 menit. Push perbaikan → dicoba lagi.

Server tidak dihubungi dari GitHub; tidak ada SSH key di GitHub Secrets.

**1. Pastikan branch `release` sudah ada di GitHub.** Dibuat oleh workflow
pada push pertama ke `main` setelah berkas ini masuk. Cek di tab Actions
bahwa job "Majukan branch release" hijau.

**2. Pindahkan server ke branch `release`.**

```bash
cd /home/danielrudianto/Cstyle-Node-2.0
sudo git fetch origin release
sudo git checkout -B release --track origin/release
sudo ./scripts/deploy.sh
```

**3. Pasang timer.**

```bash
cd /home/danielrudianto/Cstyle-Node-2.0
sudo cp deploy/cstyle-auto-deploy.service deploy/cstyle-auto-deploy.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now cstyle-auto-deploy.timer
systemctl list-timers cstyle-auto-deploy.timer --no-pager
```

Sehari-hari:

```bash
sudo journalctl -u cstyle-auto-deploy -n 50 --no-pager   # apa yang terjadi
cat /var/lib/cstyle-deploy/last-good-commit               # versi terakhir yang sehat
cat /var/lib/cstyle-deploy/failed-commit                  # commit yang ditolak (kalau ada)
sudo systemctl start cstyle-auto-deploy                   # jangan tunggu 3 menit
cd /home/danielrudianto/Cstyle-Node-2.0 && sudo ./scripts/auto-deploy.sh --ulangi-yang-gagal
```

`deploy.sh` manual tetap bisa dipakai seperti biasa. Keduanya memakai kunci
yang sama, jadi deploy manual yang bertabrakan dengan timer ditolak dengan
pesan yang jelas, bukan menjalankan dua `npm ci` sekaligus.

## Backup ke Backblaze B2 (sekali pasang)

Tiap malam 02:23 WIB: `mongodump` database `Cstyle` + folder `upload/`
(gambar barang) → B2. Dipantau healthchecks.io: kalau backup gagal ATAU tidak
jalan sama sekali, healthchecks.io yang mengirim peringatan.

**1. Di Backblaze:**
- Buat bucket private, misal `cstyle-backup`.
- Lifecycle Rule bucket: pilih *Use custom lifecycle rules*, isi
  `fileNamePrefix` kosong, `daysFromUploadingToHiding` **7**,
  `daysFromHidingToDeleting` **1**. Backup lebih tua dari 7 hari dibuang oleh
  B2 sendiri. (*Keep prior versions* saja TIDAK cukup: aturan itu hanya
  membuang versi lama dari nama file yang sama, sedangkan nama file backup
  selalu baru, jadi tidak ada yang pernah terhapus.)
- Buat **Application Key** khusus bucket itu, izin baca + tulis, **tanpa**
  `deleteFiles`. Server yang dibobol jadi tidak bisa ikut menghapus backup.

**2. Di healthchecks.io:** buat dua check:
- `cstyle-backup` — period 1 hari, grace 2 jam.
- `cstyle-deploy` — period 30 hari (deploy tidak terjadwal; yang penting
  ping `/fail`-nya).

**3. Di server:**

```bash
sudo apt install -y rclone
which mongodump || echo "pasang mongodb-database-tools dulu"
sudo mkdir -p /etc/cstyle
sudo cp /home/danielrudianto/Cstyle-Node-2.0/deploy/ops.env.example /etc/cstyle/ops.env
sudo chown root:root /etc/cstyle/ops.env
sudo chmod 600 /etc/cstyle/ops.env
sudo nano /etc/cstyle/ops.env    # isi kunci B2 dan URL healthchecks
```

**4. Coba sekali manual, lalu pasang timer.**

```bash
cd /home/danielrudianto/Cstyle-Node-2.0
sudo ./scripts/backup.sh
```

```bash
cd /home/danielrudianto/Cstyle-Node-2.0
sudo cp deploy/cstyle-backup.service deploy/cstyle-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now cstyle-backup.timer
systemctl list-timers cstyle-backup.timer --no-pager
```

Memulihkan (ke database lain dulu, jangan langsung timpa `Cstyle`):

```bash
mongorestore --gzip --archive=cstyle-db-YYYYMMDD-HHMMSS.archive.gz \
  --nsFrom='Cstyle.*' --nsTo='Cstyle_restore.*'
```

## Domain `terrabot.service.cstyle.cloud`

Nama lama `service.cstyle.cloud` tetap dilayani — aplikasi kasir yang sudah
terpasang di toko masih menembak alamat itu.

1. DNS: tambah record A `terrabot.service` → IP server (sama dengan
   `service`).
2. nginx: lihat config yang aktif sekarang dulu,
   `grep -rl "service.cstyle.cloud" /etc/nginx/sites-enabled/`, lalu tambahkan
   `terrabot.service.cstyle.cloud` ke `server_name` di berkas itu. Contoh
   lengkapnya di `deploy/nginx/cstyle-api.conf`.
3. Sertifikat:
   `sudo certbot --nginx -d service.cstyle.cloud -d terrabot.service.cstyle.cloud --expand`
4. `.env`: `BASE_URL=https://terrabot.service.cstyle.cloud` — URL gambar barang
   disusun dari nilai ini setiap kali dibaca, jadi gambar lama ikut pindah.
5. Aplikasi kasir: ganti base URL ke alamat baru di rilis berikutnya. Setelah
   semua toko memasang versi itu, nama lama boleh dicabut dari nginx.
