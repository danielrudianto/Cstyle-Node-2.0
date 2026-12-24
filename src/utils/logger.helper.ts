import Logger from "@ptkdev/logger";
import { LoggerInterface, LoggerType } from "../interfaces/logger.interface";

class LoggerHelper {
  type: LoggerType;
  message: string;
  tag: string;

  constructor(data: LoggerInterface) {
    this.type = data.type;
    this.message = data.message;
    this.tag = data.tag;
  }

  /*
    TANPA MENULIS FILE (insiden 24 Des 2026, API mati ±1 jam di semua toko).

    Dulu write: true. @ptkdev/logger lalu membuat rotating-file-stream untuk
    logs/debug.log, dan memutarnya begitu file mencapai 10 MB. Nama file hasil
    putaran dibuat TANPA folder ("debug.20261224-1.log"), jadi ditulis ke /app
    yang tidak boleh ditulis user container -> EACCES -> galat 'error' tanpa
    penangkap -> proses mati, docker menyalakan ulang, logger mencoba memutar
    lagi -> mati lagi, tiap menit.

    Ditambah lagi Logger dibuat ulang di SETIAP pemanggilan log, dan tiap
    pembuatan membuka dua rotating stream baru yang tidak pernah ditutup.

    Log file itu tidak diperlukan: compose memakai driver journald, jadi
    semua keluaran konsol sudah tersimpan di journalctl (dibatasi 500 MB,
    diputar oleh journald sendiri). Satu Logger dipakai bersama.
  */
  static readonly options = {
    colors: true,
    debug: true,
    info: true,
    warning: true,
    error: true,
    sponsor: true,
    write: false,
  };

  private static shared: Logger | null = null;

  static instance(): Logger {
    if (!LoggerHelper.shared) LoggerHelper.shared = new Logger(LoggerHelper.options);
    return LoggerHelper.shared;
  }

  logger = LoggerHelper.instance();

  log(): void {
    switch (this.type) {
      case LoggerType.debug:
        this.logger.debug(this.message, this.tag);
        break;
      case LoggerType.info:
        this.logger.info(this.message, this.tag);
        break;
      case LoggerType.warning:
        this.logger.warning(this.message, this.tag);
        break;
      case LoggerType.error:
        this.logger.error(this.message, this.tag);
        break;
      case LoggerType.sponsor:
        this.logger.debug(this.message, this.tag);
        break;
    }
  }
}

export default LoggerHelper;
