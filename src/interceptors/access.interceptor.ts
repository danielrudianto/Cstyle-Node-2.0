import { NextFunction, Request, Response } from "express";
import { redisClient } from "../app";
import { ErrorList } from "../constants/error-list.constant";
import LoggerHelper from "../utils/logger.helper";
import { LoggerType } from "../interfaces/logger.interface";
import { canUpdateUser } from "../utils/user-access.helper";

class AccessInterceptor {
  static salesRequired = (req: Request, res: Response, next: NextFunction) => {
    const userID = req.body.userID;
    redisClient
      .get(`users:${userID}`)
      .then((user) => {
        if (user == null) {
          throw Error(ErrorList["USER_NOT_FOUND"]);
        } else {
          const parsedUser = JSON.parse(user);
          if (parsedUser.accessLevel < 2) {
            throw Error(ErrorList["ACCESS_DENIED"]);
          } else {
            next();
          }
        }
      })
      .catch((error) => {
        new LoggerHelper({
          message: `Error on fetching user ${error}`,
          tag: "Access Interceptor",
          type: LoggerType.error,
        }).log();

        return res.status(500).send(ErrorList["INTERNAL_SERVER_ERROR"]);
      });
  };

  static supervisorRequired = (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    const userID = req.body.userID;
    redisClient
      .get(`users:${userID}`)
      .then((user) => {
        if (user == null) {
          throw Error(ErrorList["USER_NOT_FOUND"]);
        } else {
          const parsedUser = JSON.parse(user);
          if (parsedUser.accessLevel < 3) {
            throw Error(ErrorList["ACCESS_DENIED"]);
          } else {
            next();
          }
        }
      })
      .catch((error) => {
        new LoggerHelper({
          message: `Error on fetching user ${error}`,
          tag: "Access Interceptor",
          type: LoggerType.error,
        }).log();

        return res.status(500).send(ErrorList["INTERNAL_SERVER_ERROR"]);
      });
  };

  static administratorRequired = (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    const userID = req.body.userID;
    redisClient
      .get(`users:${userID}`)
      .then((user) => {
        if (user == null) {
          throw Error(ErrorList["USER_NOT_FOUND"]);
        } else {
          const parsedUser = JSON.parse(user);
          if (parsedUser.accessLevel < 4) {
            throw Error(ErrorList["ACCESS_DENIED"]);
          } else {
            next();
          }
        }
      })
      .catch((error) => {
        new LoggerHelper({
          message: `Error on fetching user ${error}`,
          tag: "Access Interceptor",
          type: LoggerType.error,
        }).log();

        return res.status(500).send(ErrorList["INTERNAL_SERVER_ERROR"]);
      });
  };

  /**
   * PUT /user: administrator boleh mengubah siapa saja; pengguna lain hanya
   * dirinya sendiri dan tanpa mengubah accessLevel. Lihat
   * utils/user-access.helper.ts. Pasang SETELAH validate(updateUserSchema).
   */
  static userUpdateAllowed = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    const userID = req.body.userID;
    let cached: string | null;
    try {
      cached = await redisClient.get(`users:${userID}`);
    } catch (error) {
      new LoggerHelper({
        message: `Error on fetching user ${error}`,
        tag: "Access Interceptor",
        type: LoggerType.error,
      }).log();
      return res.status(500).send(ErrorList["INTERNAL_SERVER_ERROR"]);
    }

    const actor = cached
      ? { id: String(userID), accessLevel: JSON.parse(cached).accessLevel }
      : null;

    if (!canUpdateUser(actor, req.body)) {
      new LoggerHelper({
        message: `PUT /user ditolak: pengguna ${userID} mencoba mengubah ${req.body.id} (accessLevel ${req.body.accessLevel})`,
        tag: "Access Interceptor",
        type: LoggerType.warning,
      }).log();
      return res.status(403).send(ErrorList["ACCESS_DENIED"]);
    }

    return next();
  };
}

export default AccessInterceptor;
