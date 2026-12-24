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

Sejak 24 Des 2026 aplikasi TIDAK lagi menulis `logs/debug.log` /
`logs/error.log`: pemutaran file itu (di 10 MB) membuat API mati berulang
(EACCES). Semua log ada di jurnal: `journalctl -t cstyle-api` /
`-t cstyle-worker`. Folder `logs/` dan mount-nya boleh tetap ada, kosong.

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

## Endpoint kasir yang masih terbuka (`/migration`, `GET /cashier/membership`)

Dua endpoint ini dulu bisa dibaca siapa pun: `/migration` memberi seluruh
katalog dan daftar pengguna, `GET /cashier/membership` seluruh member beserta
telepon dan surel. Belum ditutup langsung karena belum pasti aplikasi kasir
mengirim header `store` ke sana. Sekarang keduanya **diamati**: permintaan
tetap lolos, tapi tiap jam ditulis ringkasannya.

Lihat hasilnya setelah 2–3 hari:

```bash
sudo journalctl -t cstyle-api --since "-3 days" --no-pager | grep "Auth-observe" | tail -40
```

- `none=0` dan `store>0` → kasir sudah mengirim kode toko. Tutup dengan
  menambah `CASHIER_AUTH_ENFORCE=1` ke `.env`, lalu
  `cd /home/danielrudianto/Cstyle-Node-2.0 && sudo docker compose up -d`.
- `none>0` dengan user-agent `Dart/...` → kasir memang tidak mengirim kode
  toko ke endpoint itu. Tunggu rilis kasir yang mengirimnya, baru nyalakan.

Kalau setelah dinyalakan ada kasir yang tidak bisa sinkron, hapus baris itu
dari `.env` dan jalankan `docker compose up -d` lagi.

## Kode member tidak seragam

`scripts/member-codes.js` memisahkan kode yang aman dirapikan otomatis
(huruf kecil/spasi saja, tidak bertabrakan) dari yang perlu keputusan
(kode dipakai beberapa member, atau ada tambahan " NEW"/"( BARU )").
Bawaannya hanya membaca; lihat cara pakai di kepala skripnya.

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

## Pindah ke Docker (sekali, malam hari)

Setelah ini server tidak lagi membangun apa pun: image dibangun dan diuji di
GitHub Actions (`ghcr.io/danielrudianto/cstyle-node-2.0:<sha>`), server hanya
menarik. MongoDB dan Redis **tetap di host**; container memakai
`network_mode: host`, jadi porta 5000 dan nginx tidak berubah.

Selama perpindahan ada jeda mati sekitar 10–30 detik. Kasir tetap bisa
berjualan; notanya menunggu di perangkat dan masuk sendiri sesudahnya.

**0. Sebelumnya: replay FIFO sudah diterapkan.** Jangan dikerjakan bersamaan.

**1. Pasang Docker Engine** (repo resmi Docker, bukan snap):

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
docker --version && docker compose version
```

**2. Image harus bisa ditarik server.** Setelah push pertama yang memuat
Dockerfile, job "Bangun image Docker" di Actions membuat package
`cstyle-node-2.0` di GitHub. Repo ini publik dan image tidak memuat rahasia
(`.env` tetap di server), jadi jadikan package-nya **Public**: GitHub →
profil → Packages → cstyle-node-2.0 → Package settings → Change visibility.

```bash
cd /home/danielrudianto/Cstyle-Node-2.0
sudo docker pull ghcr.io/danielrudianto/cstyle-node-2.0:$(git rev-parse origin/release)
```

**2b. Pastikan dari mana gambar barang dilayani.** multer menyimpan ke
`upload/`; compose memasang folder itu di `/app/upload` dan `/app/dist/upload`.
Kalau sekarang ada gambar di `dist/upload/` yang TIDAK ada di `upload/`,
salin dulu supaya tidak hilang:

```bash
cd /home/danielrudianto/Cstyle-Node-2.0
ls upload | wc -l
ls dist/upload 2>/dev/null | wc -l
grep -rn "upload\|5000" /etc/nginx/sites-enabled/
```

**3. Pindah.** Satu per satu, baca hasil tiap langkah:

```bash
cd /home/danielrudianto/Cstyle-Node-2.0
sudo systemctl stop cstyle-auto-deploy.timer
sudo git fetch origin release && sudo git merge --ff-only origin/release
TAG=$(git rev-parse HEAD)
sudo mkdir -p /var/lib/cstyle-deploy
echo "$TAG" | sudo tee /var/lib/cstyle-deploy/current-tag
```

```bash
cd /home/danielrudianto/Cstyle-Node-2.0
sudo systemctl stop cstyle-api cstyle-worker
sudo ./scripts/dc.sh up -d
sleep 20
curl -s http://127.0.0.1:5000/health
```

Harus `{"ok":true,...,"worker":"ok"}`. Kalau tidak — **kembali**:

```bash
cd /home/danielrudianto/Cstyle-Node-2.0
sudo ./scripts/dc.sh down
sudo systemctl start cstyle-api cstyle-worker
```

**4. Kalau sehat: matikan systemd lama, pasang auto-deploy versi Docker.**

```bash
cd /home/danielrudianto/Cstyle-Node-2.0
sudo systemctl disable cstyle-api cstyle-worker
sudo cp deploy/docker/cstyle-auto-deploy.service /etc/systemd/system/cstyle-auto-deploy.service
sudo systemctl daemon-reload
sudo systemctl start cstyle-auto-deploy.timer
systemctl list-timers cstyle-auto-deploy.timer --no-pager
```

Unit `cstyle-api.service` dan `cstyle-worker.service` sengaja tidak dihapus:
kalau Docker bermasalah, `sudo ./scripts/dc.sh down` lalu
`sudo systemctl start cstyle-api cstyle-worker` mengembalikan keadaan lama
(perlu `npm ci && npm run build` dulu bila dist/ sudah usang).

### Sehari-hari di Docker

```bash
cd /home/danielrudianto/Cstyle-Node-2.0
sudo ./scripts/dc.sh ps                        # status + health
sudo journalctl -t cstyle-api -f               # log API (driver journald)
sudo journalctl -t cstyle-worker -n 100        # log worker
sudo ./scripts/dc.sh restart worker
sudo journalctl -u cstyle-auto-deploy -n 30    # riwayat deploy
sudo docker stats --no-stream                  # RAM/CPU per container
```

Alat sekali jalan yang butuh RAM besar (replay FIFO dll.) dijalankan dengan
`docker run`, karena batas memori container compose terlalu kecil untuk itu:

```bash
cd /home/danielrudianto/Cstyle-Node-2.0
sudo docker run --rm --network host --env-file .env -m 1200m \
  ghcr.io/danielrudianto/cstyle-node-2.0:$(cat /var/lib/cstyle-deploy/current-tag) \
  node --max-old-space-size=1024 dist/tools/replay-fifo.js --db Cstyle --penuh
```
