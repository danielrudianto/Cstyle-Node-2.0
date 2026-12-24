import LoggerHelper from "../../src/utils/logger.helper";
import { LoggerType } from "../../src/interfaces/logger.interface";

/*
  Insiden 24 Des 2026: pemutaran logs/debug.log di 10 MB menulis ke /app
  (EACCES) dan mematikan API tiap menit. Aturannya:
    1. Logger TIDAK menulis file (log ada di journald).
    2. Satu Logger dipakai bersama, tidak dibuat ulang tiap pemanggilan.
*/
describe("LoggerHelper", () => {
  it("tidak menulis file log", () => {
    expect(LoggerHelper.options.write).toBe(false);
    expect((LoggerHelper.options as any).path).toBeUndefined();
  });

  it("memakai satu Logger bersama", () => {
    const a = new LoggerHelper({ type: LoggerType.info, message: "a", tag: "t" });
    const b = new LoggerHelper({ type: LoggerType.error, message: "b", tag: "t" });
    expect(a.logger).toBe(b.logger);
    expect(a.logger).toBe(LoggerHelper.instance());
  });

  it("mencatat tanpa melempar", () => {
    const spy = jest.spyOn(console, "log").mockImplementation(() => {});
    expect(() => new LoggerHelper({ type: LoggerType.warning, message: "x", tag: "t" }).log()).not.toThrow();
    spy.mockRestore();
  });
});
