# Image backend Cstyle — dibangun di GitHub Actions, TIDAK di server.
#
# Satu image untuk dua proses (api dan worker); docker-compose.yml yang
# menentukan perintah mana yang dijalankan.
#
# Node 22: sama dengan mesin pengembangan (lihat deploy/README.md). Versinya
# terkunci di sini, jadi masalah modul native (bcrypt) setelah Node di server
# naik versi tidak bisa terjadi lagi.

# ---------------------------------------------------------------- build
FROM node:22-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---------------------------------------------------------- dependensi produksi
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# Tanpa devDependencies (jest, ts-jest, typescript, nodemon): image lebih
# kecil dan permukaan serangannya lebih sempit.
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# ----------------------------------------------------------------- akhir
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production

COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY scripts/create-indexes.js ./scripts/create-indexes.js

# Proses berjalan sebagai pengguna biasa, bukan root — tapi BUKAN selalu
# uid `node` (1000): compose menjalankannya sebagai pemilik folder di host
# (danielrudianto = uid 1001 di server), supaya upload/ bisa ditulis.
#
# Karena itu logs/ dibuat bisa ditulis siapa pun (1777, seperti /tmp). Tanpa
# ini @ptkdev/logger gagal membuka ./logs/debug.log dengan EACCES dan proses
# langsung mati — kejadian pertama kali pindah ke Docker, 5 Des 2026.
# Di server, logs/ dan upload/ ditimpa volume dari host (lihat compose).
RUN mkdir -p upload logs && chown -R node:node /app && chmod 1777 logs
USER node

# Bawaan: API. Worker menimpanya lewat `command` di docker-compose.yml.
CMD ["node", "dist/server.js"]
