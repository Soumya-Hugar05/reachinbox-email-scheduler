import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { readFileSync } from 'node:fs';
import { pinoHttp } from 'pino-http';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { loadSession } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { apiLimiter } from './middleware/rateLimit.js';
import { adminRouter, BULL_BOARD_PATH } from './routes/adminRoutes.js';
import { apiRouter } from './routes/index.js';

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  if (env.TRUST_PROXY) app.set('trust proxy', 1);

  app.use(
    pinoHttp({
      logger,
      autoLogging: { ignore: (req) => req.url === '/api/health' },
      customLogLevel: (_req, res, err) =>
        err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      serializers: {
        req: (req: { method: string; url: string }) => ({
          method: req.method,
          url: req.url.split('?')[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
    }),
  );

  // Bull Board serves its own UI with inline scripts; give it a relaxed CSP
  // and the strict default everywhere else.
  const strictHelmet = helmet();
  const boardHelmet = helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:'],
      },
    },
  });
  app.use((req, res, next) =>
    (req.path.startsWith(BULL_BOARD_PATH) ? boardHelmet : strictHelmet)(req, res, next),
  );

  app.use(
    cors({
      origin: [new URL(env.FRONTEND_URL).origin],
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'Idempotency-Key'],
      maxAge: 600,
    }),
  );
  app.use(cookieParser());
  app.use(loadSession);

  const api = express.Router();
  api.use(apiLimiter);
  api.use((req, res, next) =>
    req.path === '/emails/schedule' ? next() : express.json({ limit: '100kb' })(req, res, next),
  );
  api.use(apiRouter());

  // backend/docs/openapi.yaml (same relative path from src/ and dist/).
  const openapi = new URL('../docs/openapi.yaml', import.meta.url);
  app.get('/api/openapi.yaml', (_req, res, next) => {
    try {
      res.type('text/yaml').send(readFileSync(openapi, 'utf8'));
    } catch (err) {
      next(err);
    }
  });
  app.use('/api', api);
  app.use(adminRouter());

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
