import { config } from "dotenv";
import { app, redisClient } from "./app";

import LoggerHelper from "./utils/logger.helper";
import { LoggerType } from "./interfaces/logger.interface";
import SyncUtils from "./utils/sync.helper";

config();
const port = process.env.PORT!;

/*
  Hanya mendengarkan di localhost (Des 2026). nginx meneruskan ke
  127.0.0.1:5000, dan di Docker container memakai network_mode: host — jadi
  tanpa ini API ikut terbuka di semua alamat server, di luar HTTPS nginx,
  dan aman-tidaknya bergantung penuh pada firewall GCP.
  HOST=0.0.0.0 di .env kalau suatu saat memang perlu diakses langsung.
*/
const host = process.env.HOST || "127.0.0.1";

app.listen(Number(port), host, () => {
  new LoggerHelper({
    type: LoggerType.info,
    message: `Server started on ${host}:${port}`,
    tag: "Server",
  }).log();

  new LoggerHelper({
    type: LoggerType.info,
    message: `Connected with MongoDB Database Engine`,
    tag: "MongoDB",
  }).log();
});

redisClient
  .connect()
  .then(async (_) => {
    new LoggerHelper({
      type: LoggerType.info,
      message: `Connected with Redis Database Engine`,
      tag: "Redis",
    }).log();
  })
  .catch((error) => {
    new LoggerHelper({
      type: LoggerType.error,
      message: error,
      tag: "Redis",
    }).log();
  });

SyncUtils.initiate();
