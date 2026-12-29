import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { isStaffSupervisorRole } from '../../domain/staff-role';
import { resolveSessionTenantId } from '../admin/route-helpers';
import { logStaffRejection } from '../../utils/staff-rejection-log';
import { attachStaffPaymentProof } from '../../services/staff-payment-proof.service';

export async function staffPaymentProofRoutes(fastify: FastifyInstance) {
  /**
   * POST /api/staff/reservations/:id/payment-proof
   * Fase 2: lampirkan bukti bayar saja (tanpa mencatat kasir / tanpa mengubah state kasir).
   * Diizinkan untuk LUNAS (bukti susulan) dan PERLU_VERIFIKASI. Ditolak untuk TAGIH_DI_TEMPAT.
   */
  fastify.post(
    '/api/staff/reservations/:id/payment-proof',
    { bodyLimit: 12 * 1024 * 1024 },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { proofImageB64?: string };
      }>,
      reply: FastifyReply
    ) => {
      const staffId = (request as any).staffId;
      const staffName = (request as any).staffSession?.staff?.name || 'Staff Terapis';
      const role = ((request as any).staffSession?.staff?.role || '').toLowerCase();
      const tenantId = resolveSessionTenantId(request);
      const isSupervisor = isStaffSupervisorRole(role);
      const { id } = request.params;
      const { proofImageB64 } = request.body || {};

      if (!proofImageB64) {
        logStaffRejection({
          endpoint: 'POST /api/staff/reservations/:id/payment-proof',
          staffId,
          staffName,
          tenantId,
          targetId: id,
          reason: 'Bukti bayar (foto) wajib diunggah.',
        });
        return reply.status(400).send({ success: false, error: 'Bukti bayar (foto) wajib diunggah.' });
      }

      const result = await attachStaffPaymentProof({
        reservationId: id,
        staffId,
        staffName,
        tenantId,
        proofImageB64,
        isSupervisor,
      });

      if (!result.success) {
        logStaffRejection({
          endpoint: 'POST /api/staff/reservations/:id/payment-proof',
          staffId,
          staffName,
          tenantId,
          targetId: id,
          reason: result.error || 'Gagal mengunggah bukti bayar',
        });
        return reply.status(400).send({ success: false, error: result.error });
      }

      return reply.status(200).send({ success: true, data: result.data });
    }
  );
}