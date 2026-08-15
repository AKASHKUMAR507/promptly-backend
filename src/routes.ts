import { Router } from 'express';
import { catalogueRouter } from '@modules/catalogue/catalogue.routes';
import { healthRouter } from '@modules/health/health.routes';

/**
 * The API router.
 *
 * Modules are mounted here and nowhere else, so the route table is one file
 * long and the security sweep can walk it (PROJECT_GUIDE.md §9.3). Webhooks are
 * deliberately absent — they mount before the JSON body parser, in app.ts.
 */
export const apiRouter: Router = Router();

apiRouter.use(healthRouter);
apiRouter.use(catalogueRouter);
