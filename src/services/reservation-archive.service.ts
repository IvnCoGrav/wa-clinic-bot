/**
 * reservation-archive.service.ts
 *
 * Layanan tunggal (single seam) untuk pengarsipan, pemulihan, dan pembersihan
 * berkala reservasi klinik. Mencegah kehilangan data permanen akibat aksi hapus
 * staf/admin dan memastikan integritas data (LTV, audit log, follow-up).
 */

import { prisma } from '../db/client';
import { googleCalendarService } from './google-calendar.service';
import { staffNotificationService } from './staff-notification.service';
import { followUpService } from './follow-up.service';
import { customerService } from './customer.service';
import { auditService } from './audit.service';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { logBestEffortError } from '../utils/safe-catch';

export interface ArchiveReservationParams {
  id: string;
  tenantId: string;
  actor?: string;
  apiKey?: string;
  reason?: string;
  ipAddress?: string;
}

export interface RestoreReservationParams {
  archiveId: string;
  tenantId: string;
  actor?: string;
  apiKey?: string;
  ipAddress?: string;
}

export interface ListArchivesParams {
  tenantId: string;
  limit?: number;
  offset?: number;
  search?: string;
  includeRestored?: boolean;
}

export class ReservationArchiveService {
  /**
   * Menyusun snapshot JSONB lengkap dari reservasi sebelum dipindahkan ke arsip.
   */
  public async buildSnapshot(id: string, tenantId: string) {
    const reservation = await prisma.reservation.findFirst({
      where: { id, tenant_id: tenantId },
      include: {
        customer: true,
        items: true,
        follow_ups: true,
        children: true,
        assigned_staff: true,
      },
    });

    if (!reservation) {
      return null;
    }

    return {
      schemaVersion: 2,
      reservation: {
        id: reservation.id,
        tenant_id: reservation.tenant_id,
        customer_id: reservation.customer_id,
        treatment_category: reservation.treatment_category,
        treatment_detail: reservation.treatment_detail,
        booking_date: reservation.booking_date,
        duration_minutes: reservation.duration_minutes,
        status: reservation.status,
        raw_text: reservation.raw_text,
        request_id: reservation.request_id,
        assigned_staff_id: reservation.assigned_staff_id,
        purchase_value: reservation.purchase_value,
        delivery_fee: reservation.delivery_fee,
        discount_amount: reservation.discount_amount,
        loyalty_discount_pct: (reservation as any).loyalty_discount_pct ?? null,
        loyalty_redemption_type: (reservation as any).loyalty_redemption_type ?? null,
        pre_loyalty_discount_amount: (reservation as any).pre_loyalty_discount_amount ?? null,
        counts_for_loyalty: (reservation as any).counts_for_loyalty ?? true,
        payment_method: reservation.payment_method,
        proof_url: reservation.proof_url,
        receipt_reference: reservation.receipt_reference,
        receipt_amount: reservation.receipt_amount,
        is_repeat_order: reservation.is_repeat_order,
        purchase_review_status: reservation.purchase_review_status,
        purchase_occurred_at: reservation.purchase_occurred_at,
        payment_verified_at: (reservation as any).payment_verified_at ?? null,
        purchase_event_sent_at: reservation.purchase_event_sent_at,
        needs_staff_verification: reservation.needs_staff_verification,
        gestational_weeks: reservation.gestational_weeks,
        mom_stage: reservation.mom_stage,
        hpl_date: reservation.hpl_date,
        series_id: reservation.series_id,
        session_number: reservation.session_number,
        total_sessions: reservation.total_sessions,
        customer_address_id: reservation.customer_address_id,
        otw_sent_at: reservation.otw_sent_at,
        arrived_at: reservation.arrived_at,
        created_at: reservation.created_at,
        updated_at: reservation.updated_at,
      },
      customer: reservation.customer
        ? {
            id: reservation.customer.id,
            name: reservation.customer.name,
            phone: reservation.customer.phone,
            kelurahan: reservation.customer.kelurahan,
            kecamatan: reservation.customer.kecamatan,
            kota: reservation.customer.kota,
          }
        : null,
      items: (reservation.items || []).map((it) => ({
        id: it.id,
        tenant_id: it.tenant_id,
        service_id: it.service_id,
        custom_name: it.custom_name,
        price: it.price,
        duration_minutes: it.duration_minutes,
      })),
      children: (reservation.children || []).map((ch) => ({
        id: ch.id,
        name: ch.name,
      })),
      followUps: (reservation.follow_ups || []).map((f) => ({
        id: f.id,
        type: f.type,
        stage: f.stage,
        treatment_category: f.treatment_category,
        mom_stage: f.mom_stage,
        custom_text: f.custom_text,
        scheduled_at: f.scheduled_at,
        sent_at: f.sent_at,
        status: f.status,
        cancel_reason: f.cancel_reason,
      })),
    };
  }

  /**
   * Mengarsipkan reservasi secara aman:
   * 1. Menjalankan efek samping eksternal (Google Calendar, Notifikasi Staf)
   * 2. Transaksi atomic: simpan arsip JSONB -> unlink children -> delete row reservasi
   * 3. Efek pasca-transaksi: batalkan follow-up, hitung ulang LTV, log audit detail
   */
  public async archiveReservation(params: ArchiveReservationParams) {
    const { id, tenantId, actor, apiKey, reason, ipAddress } = params;

    const existing = await prisma.reservation.findFirst({
      where: { id, tenant_id: tenantId },
      include: { customer: true, items: true, follow_ups: true, children: true },
    });

    if (!existing) {
      throw new Error('Reservation not found');
    }

    // 1. Batalkan event di Google Calendar jika ada (sebelum transaksi)
    if (existing.google_calendar_event_id) {
      try {
        await googleCalendarService.deleteEvent(existing.google_calendar_event_id, tenantId);
      } catch (err: any) {
        console.error('[ArchiveService] Google Calendar Event deletion failed:', err?.message);
      }
    }

    // 2. Beri notifikasi ke staf yang ditugaskan jika ada (sebelum data dihapus dari tabel utama)
    if (existing.assigned_staff_id) {
      try {
        await staffNotificationService.sendReservationCancelledNotification(
          id,
          existing.assigned_staff_id,
          reason || 'Dibatalkan dan dipindahkan ke arsip'
        );
      } catch (err: any) {
        console.warn('[ArchiveService] Gagal mengirim notifikasi pembatalan ke staf:', err?.message);
      }
    }

    // Bangun snapshot
    const snapshot = await this.buildSnapshot(id, tenantId);
    if (!snapshot) {
      throw new Error('Gagal membangun snapshot reservasi');
    }

    const retentionDays = parseInt(process.env.RESERVATION_ARCHIVE_RETENTION_DAYS || '60', 10);
    const restoreUntil = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000);

    // 3. Jalankan transaksi database
    const archiveRecord = await prisma.$transaction(async (tx) => {
      // Simpan ke tabel arsip
      const archive = await tx.reservationArchive.create({
        data: {
          tenant_id: tenantId,
          reservation_id: existing.id,
          customer_id: existing.customer_id,
          customer_phone: existing.customer?.phone || null,
          customer_name: existing.customer?.name || null,
          booking_date: existing.booking_date,
          status: existing.status,
          treatment_detail: existing.treatment_detail,
          purchase_value: existing.purchase_value,
          reason: reason || null,
          archived_by: actor || null,
          archived_at: new Date(),
          restore_until: restoreUntil,
          payload: JSON.parse(JSON.stringify(snapshot)) as any,
        },
      });

      // Unlink relasi anak dari tabel reservasi yang dihapus
      await tx.child.updateMany({
        where: { reservation_id: id },
        data: { reservation_id: null },
      });

      // [AG] Fase 2: VOID klaim loyalty aktif SEBELUM reservasi dihapus agar
      // voucher kembali ke pool (append-only; void_reason mengikat reservation_id
      // karena FK reservation_id akan menjadi NULL setelah delete/SetNull).
      await tx.loyaltyRedemption.updateMany({
        where: {
          tenant_id: tenantId,
          reservation_id: id,
          status: { in: ['PENDING', 'CONFIRMED'] },
        },
        data: {
          status: 'VOIDED',
          active_claim_key: null,
          voided_at: new Date(),
          void_reason: `reservation_archived:${id}`,
        },
      });

      // Hapus baris reservasi asli
      await tx.reservation.delete({
        where: { id },
      });

      return archive;
    });

    // 4. Efek pasca transaksi
    try {
      await followUpService.onReservationCancelled(id, existing.tenant_id || tenantId);
    } catch (_) { logBestEffortError('reservation_archive.followup', _); }

    await customerService
      .recalculateCustomerLtv(existing.customer_id, existing.tenant_id || tenantId)
      .catch((_scErr1) => logBestEffortError('reservation_archive.customer_recalculateCustomerLtv', _scErr1));

    await auditService.logAdminAction({
      apiKey: apiKey || 'ADMIN',
      adminIdentity: actor || 'ADMIN_MANUAL',
      tenantId: existing.tenant_id || tenantId,
      action: 'ARCHIVE_RESERVATION',
      targetId: id,
      payload: {
        archiveId: archiveRecord.id,
        reservationId: id,
        customerId: existing.customer_id,
        customerName: existing.customer?.name || null,
        customerPhone: existing.customer?.phone || null,
        treatmentDetail: existing.treatment_detail,
        purchaseValue: existing.purchase_value,
        bookingDate: existing.booking_date,
        reason: reason || null,
        restoreUntil,
      },
      ipAddress,
    });

    return {
      success: true,
      archiveId: archiveRecord.id,
      restoreUntil,
      message: 'Reservasi berhasil diarsipkan.',
    };
  }

  /**
   * Memulihkan reservasi dari arsip kembali ke tabel reservations.
   */
  public async restoreReservation(params: RestoreReservationParams) {
    const { archiveId, tenantId, actor, apiKey, ipAddress } = params;

    const archive = await prisma.reservationArchive.findFirst({
      where: {
        id: archiveId,
        tenant_id: tenantId,
      },
    });

    if (!archive) {
      throw new Error('Arsip reservasi tidak ditemukan.');
    }

    if (archive.restored_at) {
      throw new Error('Reservasi ini sudah pernah dipulihkan sebelumnya.');
    }

    if (new Date(archive.restore_until).getTime() < Date.now()) {
      throw new Error('Masa retensi arsip telah habis (kedaluwarsa). Reservasi tidak dapat dipulihkan.');
    }

    const payload: any = typeof archive.payload === 'string' ? JSON.parse(archive.payload) : archive.payload;
    const resData = payload.reservation;

    if (!resData || !resData.id) {
      throw new Error('Format snapshot arsip tidak valid.');
    }

    // Cek apakah reservasi sudah ada di tabel reservations (idempotency)
    const existingActive = await prisma.reservation.findFirst({
      where: { id: resData.id },
    });
    if (existingActive) {
      throw new Error('Reservasi dengan ID ini sudah aktif di database.');
    }

    await prisma.$transaction(async (tx) => {
      // 1. Pulihkan data reservasi
      await tx.reservation.create({
        data: {
          id: resData.id,
          tenant_id: resData.tenant_id || tenantId,
          customer_id: resData.customer_id,
          treatment_category: resData.treatment_category,
          treatment_detail: resData.treatment_detail,
          booking_date: resData.booking_date ? new Date(resData.booking_date) : null,
          duration_minutes: resData.duration_minutes ?? null,
          status: resData.status || 'hold',
          raw_text: resData.raw_text,
          request_id: resData.request_id || null,
          assigned_staff_id: resData.assigned_staff_id || null,
          purchase_value: resData.purchase_value || null,
          delivery_fee: resData.delivery_fee || null,
          discount_amount: resData.discount_amount || null,
          loyalty_discount_pct: resData.loyalty_discount_pct ?? null,
          loyalty_redemption_type: resData.loyalty_redemption_type ?? null,
          pre_loyalty_discount_amount: resData.pre_loyalty_discount_amount ?? null,
          counts_for_loyalty: resData.counts_for_loyalty ?? true,
          payment_method: resData.payment_method || null,
          proof_url: resData.proof_url || null,
          receipt_reference: resData.receipt_reference || null,
          receipt_amount: resData.receipt_amount || null,
          is_repeat_order: Boolean(resData.is_repeat_order),
          purchase_review_status:
            resData.purchase_review_status ?? (resData.purchase_event_sent_at ? 'approved' : 'not_applicable'),
          purchase_occurred_at: resData.purchase_occurred_at ? new Date(resData.purchase_occurred_at) : null,
          payment_verified_at: resData.payment_verified_at ? new Date(resData.payment_verified_at) : null,
          purchase_event_sent_at: resData.purchase_event_sent_at ? new Date(resData.purchase_event_sent_at) : null,
          needs_staff_verification: Boolean(resData.needs_staff_verification),
          gestational_weeks: resData.gestational_weeks ?? null,
          mom_stage: resData.mom_stage ?? null,
          hpl_date: resData.hpl_date ? new Date(resData.hpl_date) : null,
          series_id: resData.series_id ?? null,
          session_number: resData.session_number ?? null,
          total_sessions: resData.total_sessions ?? null,
          customer_address_id: resData.customer_address_id || null,
          otw_sent_at: resData.otw_sent_at ? new Date(resData.otw_sent_at) : null,
          arrived_at: resData.arrived_at ? new Date(resData.arrived_at) : null,
          created_at: resData.created_at ? new Date(resData.created_at) : new Date(),
        },
      });

      // 2. Pulihkan items jika ada (kegagalan membatalkan transaksi)
      if (Array.isArray(payload.items) && payload.items.length > 0) {
        for (const it of payload.items) {
          await tx.reservationItem.create({
            data: {
              id: it.id,
              tenant_id: it.tenant_id || tenantId,
              reservation_id: resData.id,
              service_id: it.service_id || null,
              custom_name: it.custom_name || it.treatment_name || 'Layanan',
              price: it.price || 0,
              duration_minutes: it.duration_minutes || null,
            },
          });
        }
      }

      // 3. Relink relasi anak
      if (Array.isArray(payload.children) && payload.children.length > 0) {
        const childIds = payload.children.map((c: any) => c.id).filter(Boolean);
        if (childIds.length > 0) {
          try {
            await tx.child.updateMany({
              where: { id: { in: childIds } },
              data: { reservation_id: resData.id },
            });
          } catch (_) { logBestEffortError('reservation_archive.best_effort', _); }
        }
      }

      // 4. Pulihkan / relink follow-ups jika ada
      if (Array.isArray(payload.followUps) && payload.followUps.length > 0) {
        for (const f of payload.followUps) {
          if (!f || !f.id) continue;
          const existingFu = await tx.followUp.findFirst({
            where: { id: f.id, tenant_id: tenantId },
          });
          if (existingFu) {
            await tx.followUp.update({
              where: { id: f.id },
              data: { reservation_id: resData.id },
            });
          } else {
            await tx.followUp.create({
              data: {
                id: f.id,
                tenant_id: tenantId,
                customer_id: resData.customer_id,
                reservation_id: resData.id,
                type: f.type,
                stage: typeof f.stage === 'number' ? f.stage : (parseInt(f.stage, 10) || 1),
                treatment_category: f.treatment_category ?? null,
                mom_stage: f.mom_stage ?? null,
                custom_text: f.custom_text ?? null,
                scheduled_at: f.scheduled_at ? new Date(f.scheduled_at) : new Date(),
                sent_at: f.sent_at ? new Date(f.sent_at) : null,
                // Restore tidak boleh memicu kiriman ulang: baris baru masuk CANCELLED.
                status: 'CANCELLED',
                cancel_reason: 'RESTORED_REVIEW_REQUIRED',
              } as any,
            });
          }
        }
      }

      // 5. Tandai arsip sebagai telah dipulihkan
      await tx.reservationArchive.update({
        where: { id: archive.id },
        data: { restored_at: new Date() },
      });
    });

    // [AG] Fase 2: relink klaim loyalty dari baris VOIDED arsip (best-effort;
    // kegagalan di sini tidak menggagalkan restore reservasi yang sudah sukses).
    try {
      const { loyaltyService } = await import('./loyalty.service');
      await loyaltyService.restoreLoyaltyAfterArchive({
        tenantId: resData.tenant_id || tenantId,
        reservationId: resData.id,
      });
    } catch (restoreLoyaltyErr: any) {
      logBestEffortError('reservation_archive.loyalty_restore', restoreLoyaltyErr);
    }

    // 5. Hitung ulang LTV
    await customerService
      .recalculateCustomerLtv(resData.customer_id, resData.tenant_id || tenantId)
      .catch((_scErr1) => logBestEffortError('reservation_archive.customer_recalculateCustomerLtv', _scErr1));

    // 6. Log audit
    await auditService.logAdminAction({
      apiKey: apiKey || 'ADMIN',
      adminIdentity: actor || 'ADMIN_MANUAL',
      tenantId: resData.tenant_id || tenantId,
      action: 'RESTORE_RESERVATION_FROM_ARCHIVE',
      targetId: resData.id,
      payload: {
        archiveId: archive.id,
        reservationId: resData.id,
        customerId: resData.customer_id,
        restoredBy: actor,
      },
      ipAddress,
    });

    return {
      success: true,
      reservationId: resData.id,
      message: 'Reservasi berhasil dipulihkan dari arsip.',
    };
  }

  /**
   * Mengambil daftar arsip reservasi berdasarkan tenant dan parameter filter.
   */
  public async listArchives(params: ListArchivesParams) {
    const limit = Math.min(100, Math.max(1, params.limit || 20));
    const offset = Math.max(0, params.offset || 0);

    const where: any = {
      tenant_id: params.tenantId || DEFAULT_TENANT_ID,
    };

    if (!params.includeRestored) {
      where.restored_at = null;
    }

    if (params.search && params.search.trim()) {
      const q = params.search.trim();
      where.OR = [
        { customer_name: { contains: q, mode: 'insensitive' } },
        { customer_phone: { contains: q } },
        { treatment_detail: { contains: q, mode: 'insensitive' } },
        { reason: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [total, items] = await Promise.all([
      prisma.reservationArchive.count({ where }),
      prisma.reservationArchive.findMany({
        where,
        orderBy: { archived_at: 'desc' },
        skip: offset,
        take: limit,
      }),
    ]);

    return {
      total,
      items,
      limit,
      offset,
    };
  }

  /**
   * Menghapus arsip yang telah melewati tanggal restore_until (retensi habis).
   * Dijalankan secara otomatis oleh cron harian.
   */
  public async purgeExpired(tenantId?: string): Promise<number> {
    const where: any = {
      restore_until: { lt: new Date() },
      restored_at: null,
    };

    if (tenantId) {
      where.tenant_id = tenantId;
    }

    let totalPurged = 0;
    while (true) {
      const expiredBatch = await prisma.reservationArchive.findMany({
        where,
        select: { id: true },
        take: 500,
      });

      if (expiredBatch.length === 0) break;

      const ids = expiredBatch.map((r) => r.id);
      const res = await prisma.reservationArchive.deleteMany({
        where: { id: { in: ids } },
      });

      totalPurged += res.count;
      if (res.count < 500) break;
    }

    if (totalPurged > 0) {
      await auditService
        .logAdminAction({
          apiKey: 'SYSTEM_CRON',
          adminIdentity: 'SYSTEM_CRON',
          tenantId: tenantId || DEFAULT_TENANT_ID,
          action: 'PURGE_RESERVATION_ARCHIVE',
          targetId: 'reservation_archives',
          payload: { purgedCount: totalPurged, tenantId: tenantId || 'ALL' },
        })
        .catch((_scErr1) => logBestEffortError('reservation_archive.audit_log', _scErr1));
    }

    return totalPurged;
  }
}

export const reservationArchiveService = new ReservationArchiveService();
