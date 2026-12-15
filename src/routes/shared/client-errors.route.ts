import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { appendLog } from '../../utils/log-sink';

const clientErrorItemSchema = z.object({
  message: z.string().min(1).max(1000),
  stack: z.string().max(3000).optional(),
  route: z.string().max(300).optional(),
  buildVersion: z.string().max(64).optional(),
  kind: z.string().max(64).optional(),
  scope: z.string().max(120).optional(),
});

const clientErrorBodySchema = z.union([
  z.object({
    errors: z.array(clientErrorItemSchema).min(1).max(20),
  }),
  clientErrorItemSchema,
]);

/**
 * Handler tunggal pelaporan error frontend (Admin & Staff Portal).
 * Memvalidasi payload ketat, menjaga redaksi PII/secret lewat appendLog,
 * dan dibatasi rate-limit per IP.
 */
export function registerClientErrorRoute(fastify: FastifyInstance, routePath: string): void {
  fastify.post(
    routePath,
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
          keyGenerator: (req: FastifyRequest) => req.ip,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = clientErrorBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          success: false,
          error: 'Payload client error tidak valid.',
        });
      }

      const items = 'errors' in parsed.data ? parsed.data.errors : [parsed.data];
      const reqCorrelationId =
        (typeof request.headers['x-request-id'] === 'string' && request.headers['x-request-id'].trim()) ||
        String(request.id);
      const tenantId = (request as any).tenantId || undefined;

      for (const item of items) {
        appendLog('error', `[CLIENT_ERROR] ${item.message}`, {
          source: 'frontend',
          correlationId: reqCorrelationId,
          tenantId,
          route: item.route || '/',
          kind: item.kind || 'error',
          scope: item.scope,
          buildVersion: item.buildVersion,
          stack: item.stack ? item.stack.slice(0, 1500) : undefined,
        });
      }

      return reply.status(202).send({ success: true, accepted: items.length });
    }
  );
}
