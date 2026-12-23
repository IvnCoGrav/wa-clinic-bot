import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../src/db/client';
import { reservationCoreService } from '../../src/services/reservation-core.service';

describe('[Fase 6][M-4] staff guard fail-closed on real DB error', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('error DB nyata (P1001) memblokir booking, bukan lolos', async () => {
    const err: any = new Error("Can't reach database server at localhost:5432");
    err.code = 'P1001';
    (prisma as any).customer = { ...(prisma as any).customer, findFirst: vi.fn().mockRejectedValue(err) };

    await expect(
      reservationCoreService.saveReservation({
        tenantId: 'default-tenant',
        customerId: 'cust-staff',
        customerName: 'Bunda',
        customerPhone: '6281234567890',
        treatmentCategory: 'BABY',
        treatmentDetail: 'Pijat Bayi',
        bookingDate: new Date('2026-12-20T02:00:00Z'),
        source: 'ADMIN_PANEL',
        status: 'confirmed',
      } as any)
    ).rejects.toMatchObject({ code: 'P1001' });
  });
});
