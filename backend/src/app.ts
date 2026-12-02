/**
 * THE EXPRESS APPLICATION — the order of middleware matters:
 *
 *   request ─▶ helmet (security headers) ─▶ cors ─▶ json parser ─▶ logger
 *           ─▶ rate limit ─▶ ROUTES ─▶ 404 handler ─▶ error handler ─▶ response
 *
 * `app` is exported separately from the server so tests can call it directly.
 */
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import morgan from 'morgan';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env';
import { prisma } from './lib/prisma';
import { apiLimiter } from './middleware/rateLimit';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { openApiSpec } from './docs/openapi';
import { authRouter } from './modules/auth/auth.routes';
import { usersRouter } from './modules/users/users.routes';
import { driversRouter } from './modules/drivers/drivers.routes';
import { discoveryRouter } from './modules/discovery/discovery.routes';
import { passengersRouter } from './modules/passengers/passengers.routes';
import { reportsRouter } from './modules/reports/reports.routes';
import { messagingRouter } from './modules/messaging/messaging.routes';
import { notificationsRouter } from './modules/notifications/notifications.routes';
import { adminRouter } from './modules/admin/admin.routes';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1); // correct client IPs behind a load balancer

  // API documentation (Swagger UI) → http://localhost:4000/docs
  // Mounted before helmet's strict Content-Security-Policy, which would block the UI.
  app.get('/docs.json', (_req, res) => {
    res.json(openApiSpec);
  });
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec, { customSiteTitle: 'Moto Discovery API' }));

  app.use(helmet());
  app.use(cors({ origin: env.corsOrigins === '*' ? true : env.corsOrigins }));
  app.use(express.json({ limit: '100kb' }));
  if (!env.isTest) app.use(morgan(env.isProduction ? 'combined' : 'dev'));

  // Health check: proves the server AND the database are up
  app.get('/health', async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', time: new Date().toISOString() });
  });

  const api = express.Router();
  api.use(apiLimiter);
  api.use('/auth', authRouter);
  api.use('/users', usersRouter);
  api.use('/drivers', driversRouter);
  api.use('/discovery', discoveryRouter);
  api.use('/passengers', passengersRouter);
  api.use('/reports', reportsRouter);
  api.use('/conversations', messagingRouter);
  api.use('/notifications', notificationsRouter);
  api.use('/admin', adminRouter);
  app.use('/api/v1', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
