/**
 * INPUT VALIDATION. Every route declares the exact shape of the data it accepts
 * (a Zod schema). Anything else is rejected with HTTP 400 BEFORE our code runs.
 * After validation, req.body / req.query / req.params contain the CLEANED values
 * (numbers converted from strings, extra fields removed, defaults applied).
 */
import type { NextFunction, Request, Response } from 'express';
import { ZodError, type ZodTypeAny } from 'zod';
import { AppError } from '../lib/errors';

interface Schemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

export function validate(schemas: Schemas) {
  return (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (schemas.params) {
        Object.defineProperty(req, 'params', { value: schemas.params.parse(req.params), writable: true });
      }
      if (schemas.query) {
        // In Express 5 req.query is a getter, so we redefine it with the parsed value.
        Object.defineProperty(req, 'query', { value: schemas.query.parse(req.query), writable: true });
      }
      if (schemas.body) req.body = schemas.body.parse(req.body ?? {});
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        return next(
          new AppError(
            400,
            'VALIDATION_ERROR',
            'Some fields are missing or invalid',
            err.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
          ),
        );
      }
      next(err);
    }
  };
}
