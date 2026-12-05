import express from "express";
import http from "http";
import { AddressInfo } from "net";
import zlib from "zlib";
import {
  COMPRESSION_THRESHOLD_BYTES,
  compressionMiddleware,
} from "../../src/utils/compression.helper";

/*
  Aturannya: setiap jawaban yang cukup besar dikirim ter-gzip bila klien
  memintanya — dan isinya tetap utuh setelah dibuka. Yang diuji lewat HTTP
  sungguhan, bukan memanggil fungsi, karena yang penting adalah apa yang
  sampai ke kasir.
*/

function makeApp() {
  const app = express();
  app.use(compressionMiddleware);
  // Mirip balasan sinkron kasir: larik nota panjang.
  app.get("/besar", (_req, res) =>
    res.send(
      Array.from({ length: 500 }, (_, i) => ({
        _id: `6b13910cd14d140fd00${String(i).padStart(5, "0")}`,
        name: `B-CS-2026-12-${String(i).padStart(12, "0")}`,
      }))
    )
  );
  app.get("/kecil", (_req, res) => res.send({ ok: true }));
  return app;
}

function get(
  port: number,
  path: string,
  headers: Record<string, string> = {}
): Promise<{ headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: "127.0.0.1", port, path, headers }, (res) => {
        // `any`: tipe Buffer di @types/node yang terpasang tidak cocok
        // dengan lib TypeScript di tsconfig.test — hanya soal tipe, bukan isi.
        const chunks: any[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({ headers: res.headers, body: Buffer.concat(chunks) as any })
        );
      })
      .on("error", reject);
  });
}

describe("compressionMiddleware", () => {
  let server: http.Server;
  let port: number;

  beforeAll((done) => {
    server = makeApp().listen(0, "127.0.0.1", () => {
      port = (server.address() as AddressInfo).port;
      done();
    });
  });

  afterAll((done) => {
    server.close(done);
  });

  it("jawaban besar dikirim gzip dan isinya utuh", async () => {
    const res = await get(port, "/besar", { "Accept-Encoding": "gzip" });

    expect(res.headers["content-encoding"]).toBe("gzip");
    const isi = JSON.parse(zlib.gunzipSync(res.body as any).toString());
    expect(isi).toHaveLength(500);
    expect(isi[499].name).toBe("B-CS-2026-12-000000000499");
  });

  it("ukuran yang terkirim jauh lebih kecil dari aslinya", async () => {
    const gz = await get(port, "/besar", { "Accept-Encoding": "gzip" });
    const polos = await get(port, "/besar", { "Accept-Encoding": "identity" });

    expect(gz.body.length).toBeLessThan(polos.body.length * 0.3);
  });

  it("klien yang tidak meminta gzip tetap dapat jawaban biasa", async () => {
    const res = await get(port, "/besar", { "Accept-Encoding": "identity" });

    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(JSON.parse(res.body.toString())).toHaveLength(500);
  });

  it(`jawaban di bawah ${COMPRESSION_THRESHOLD_BYTES} byte tidak dikompres`, async () => {
    const res = await get(port, "/kecil", { "Accept-Encoding": "gzip" });

    expect(res.headers["content-encoding"]).toBeUndefined();
  });

  it("header x-no-compression mematikan kompresi", async () => {
    const res = await get(port, "/besar", {
      "Accept-Encoding": "gzip",
      "x-no-compression": "1",
    });

    expect(res.headers["content-encoding"]).toBeUndefined();
  });
});
