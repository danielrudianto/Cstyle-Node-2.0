import { Queue } from "bullmq";

const redisConfiguration = {
  connection: {
    host: "localhost",
    port: 6379,
  },
};

/*
  Batas penyimpanan job (Des 2026).

  Tanpa ini BullMQ menyimpan SETIAP job yang selesai dan gagal di Redis
  selamanya — dan Redis menyimpan semuanya di RAM. Sejak 2024 itu berarti
  ratusan ribu job createBill/insertStockOut yang tidak pernah dibaca lagi,
  memakan RAM di VM 2 GB.

  Yang berhasil cukup disimpan sebentar untuk penelusuran; yang gagal lebih
  lama, karena dari situlah kerusakan seperti bug worker Redis ketahuan.
*/
export const DEFAULT_JOB_OPTIONS = {
  removeOnComplete: { age: 3 * 24 * 3600, count: 5000 },
  removeOnFail: { age: 30 * 24 * 3600, count: 20000 },
};

export const queue = new Queue("queue", {
  ...redisConfiguration,
  defaultJobOptions: DEFAULT_JOB_OPTIONS,
});
