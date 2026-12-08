import { describe, it, expect, beforeEach, vi } from 'vitest';
import { wahaClient } from '../../src/integrations/waha/client';
import { AlertService } from '../../src/services/alert.service';
import { QueueService } from '../../src/services/queue.service';
import { WahaMonitorService } from '../../src/services/waha-monitor.service';
import { prisma } from '../../src/db/client';

const MINUTE = 60_000;

describe('WAHA monitor — alarm inbound-silence (regresi kontrak Prisma)', () => {
  let monitor: WahaMonitorService;
  let alertService: any;
  let queueService: any;

  beforeEach(() => {
    vi.restoreAllMocks();
    WahaMonitorService.setMockInstance(null);
    alertService = { notifyAlert: vi.fn().mockResolvedValue({ sent: true }) };
    queueService = {
      pauseQueue: vi.fn().mockResolvedValue(undefined),
      resumeQueue: vi.fn().mockResolvedValue(undefined),
      isQueuePaused: vi.fn().mockReturnValue(false),
    };
    monitor = WahaMonitorService.getInstance(
      alertService as unknown as AlertService,
      queueService as unknown as QueueService
    );
  });

  it('memakai field tenant_id (bukan tenantId) dan mengirim WAHA_INBOUND_SILENCE', async () => {
    vi.spyOn(wahaClient, 'getSessionStatus').mockResolvedValue('WORKING');
    const now = Date.now();

    vi.mocked((prisma as any).tenant.findMany).mockResolvedValue([
      { id: 'default-tenant', settings: {} },
    ]);
    const findFirst = vi.mocked((prisma as any).message.findFirst);
    findFirst.mockReset();
    // panggilan 1 = inbound terakhir (2 jam lalu), panggilan 2 = outbound terakhir (5 menit lalu)
    findFirst.mockResolvedValueOnce({ created_at: new Date(now - 120 * MINUTE) });
    findFirst.mockResolvedValueOnce({ created_at: new Date(now - 5 * MINUTE) });

    await monitor.checkStatus();

    expect(findFirst).toHaveBeenCalled();
    const firstArgs = findFirst.mock.calls[0][0];
    expect(firstArgs.where).toHaveProperty('tenant_id', 'default-tenant');
    expect(firstArgs.where).not.toHaveProperty('tenantId');
    // Model Message memakai field snake_case; kunci ini pernah salah dan mematikan alarm.
    expect(firstArgs.orderBy).toEqual({ created_at: 'desc' });
    expect(firstArgs.select).toEqual({ created_at: true });

    expect(alertService.notifyAlert).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'WAHA_INBOUND_SILENCE' })
    );
  });

  it('tidak menyala saat inbound masih baru', async () => {
    vi.spyOn(wahaClient, 'getSessionStatus').mockResolvedValue('WORKING');
    const now = Date.now();

    vi.mocked((prisma as any).tenant.findMany).mockResolvedValue([
      { id: 'default-tenant', settings: {} },
    ]);
    const findFirst = vi.mocked((prisma as any).message.findFirst);
    findFirst.mockReset();
    findFirst.mockResolvedValueOnce({ created_at: new Date(now - 5 * MINUTE) });
    findFirst.mockResolvedValueOnce({ created_at: new Date(now - 2 * MINUTE) });

    await monitor.checkStatus();
    expect(alertService.notifyAlert).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'WAHA_INBOUND_SILENCE' })
    );
  });
});
