import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/** Informations de la requête en cours, disponibles partout (services, Prisma). */
export interface RequestStore {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
  userId: string | null;
}

const storage = new AsyncLocalStorage<RequestStore>();

export const RequestContext = {
  get(): RequestStore | undefined {
    return storage.getStore();
  },
  setUser(userId: string): void {
    const store = storage.getStore();
    if (store) store.userId = userId;
  },
  run<T>(store: RequestStore, fn: () => T): T {
    return storage.run(store, fn);
  },
};

/** Ouvre un contexte par requête HTTP (identifiant de requête, IP, navigateur). */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const requestId = (req.headers['x-request-id'] as string | undefined)?.slice(0, 64) || randomUUID();
    res.setHeader('X-Request-Id', requestId);
    RequestContext.run(
      {
        requestId,
        ip: req.ip ?? null,
        userAgent: (req.headers['user-agent'] as string | undefined)?.slice(0, 300) ?? null,
        userId: null,
      },
      () => next(),
    );
  }
}
