import express from "express";
import http from "http";
import { AddressInfo } from "net";
import LoggerHelper from "../../src/utils/logger.helper";
import { requestTiming } from "../../src/utils/request-timing.helper";

/*
  Dua aturan:
    1. Permintaan lambat tercatat dengan POLA rutenya — tanpa id dan tanpa
       query string (bisa memuat data pelanggan). Yang cepat tidak dicatat.
    2. Batas body: kasir boleh 20 MB, rute lain 1 MB. Dulu dua parser
       berurutan membuat batas nyatanya 1 MB untuk semua, termasuk sinkron
       kasir yang menumpuk setelah offline.
*/

function listen(app: express.Express): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () =>
      resolve({ server, port: (server.address() as AddressInfo).port })
    );
  });
}

function request(port: number, method: string, path: string, body?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {},
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

describe("requestTiming", () => {
  let logged: string[];
  let spy: jest.SpyInstance;

  beforeEach(() => {
    logged = [];
    spy = jest.spyOn(LoggerHelper.prototype, "log").mockImplementation(function (this: any) {
      logged.push(this.message ?? JSON.stringify(this));
    } as any);
  });
  afterEach(() => spy.mockRestore());

  it("mencatat permintaan lambat dengan pola rute, tanpa id dan query", async () => {
    const app = express();
    app.use(requestTiming(20));
    const router = express.Router();
    router.get("/:id", (_req, res) => setTimeout(() => res.send("ok"), 40));
    app.use("/report", router);

    const { server, port } = await listen(app);
    await request(port, "GET", "/report/6b13910cd14d140fd005392f?nama=Budi");
    await new Promise((r) => setTimeout(r, 10));
    server.close();

    const baris = logged.join("\n");
    expect(baris).toMatch(/Slow request GET \/report\/:id 200 \d+ms/);
    expect(baris).not.toContain("6b13910cd14d140fd005392f");
    expect(baris).not.toContain("Budi");
  });

  it("permintaan cepat tidak dicatat", async () => {
    const app = express();
    app.use(requestTiming(500));
    app.get("/cepat", (_req, res) => res.send("ok"));

    const { server, port } = await listen(app);
    await request(port, "GET", "/cepat");
    await new Promise((r) => setTimeout(r, 10));
    server.close();

    expect(logged.filter((x) => x.includes("Slow request"))).toHaveLength(0);
  });
});

describe("batas body JSON (susunan seperti app.ts)", () => {
  const makeApp = () => {
    const app = express();
    app.use("/cashier", express.json({ limit: "20mb" }));
    app.use(express.json({ limit: "1mb" }));
    app.post("/cashier/bill", (req, res) => res.send({ n: req.body.data.length }));
    app.post("/item", (req, res) => res.send({ n: req.body.data.length }));
    return app;
  };
  // ±2 MB: sinkron kasir setelah offline seharian.
  const besar = JSON.stringify({ data: "x".repeat(2 * 1024 * 1024) });

  it("kiriman kasir 2 MB diterima", async () => {
    const { server, port } = await listen(makeApp());
    const status = await request(port, "POST", "/cashier/bill", besar);
    server.close();
    expect(status).toBe(200);
  });

  it("rute lain tetap ditolak di atas 1 MB", async () => {
    const { server, port } = await listen(makeApp());
    const status = await request(port, "POST", "/item", besar);
    server.close();
    expect(status).toBe(413);
  });
});
