import { ACTIVE_HOLD_WINDOW_MS } from '../domain/reservation-status';
import { prisma } from '../db/client';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { TRACKING_CODE_CLAIM_WINDOW_MS } from '../config/tracking-code';
import { followUpService } from './follow-up.service';
import { logBestEffortError } from '../utils/safe-catch';

export class CronService {
  /**
   * Menjalankan pekerjaan pengingat pagi Hari-H & Follow-Up H+1 (biasanya dijalankan jam 06:00)
   */
  public async runMorningJobs(): Promise<void> {
    try {
      console.log('[Cron Service] Starting Morning Jobs...');
      const { getAllTenantIds } = await import('./media.service');
      const tenantIds = await getAllTenantIds();
      const wibNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
      const dateStr = wibNow.toISOString().slice(0, 10);
      for (const tenantId of tenantIds) {
        // V9: idempotensi tahan-restart di level DB (bukan variabel RAM). Klaim via
        // AdminNotificationLog.idempotency_key; bila sudah ada, lewati tenant ini.
        const claimed = await this.tryClaimMorningJobs(tenantId, dateStr);
        if (!claimed) {
          console.log(`[Cron] Morning jobs untuk tenant ${tenantId} sudah dijalankan hari ini. Dilewati (idempoten).`);
          continue;
        }
        try {
          const wb = await followUpService.enqueueDormantWinbackFollowUps(tenantId);
          if (wb > 0) console.log(`[Cron] Queued ${wb} WINBACK_60D follow-ups (tenant ${tenantId}).`);
        } catch (e: any) {
          console.warn('[Cron] enqueueDormantWinbackFollowUps failed:', e?.message);
        }
        // V8: pengiriman follow-up DIPINDAH ke runFollowUpWorker (jendela jam kerja
        // 09:00–17:00 WIB). runMorningJobs TIDAK lagi memanggil processDueFollowUps
        // agar tidak menembak pesan subuh 06:00 WIB.
        try {
          const rec = await followUpService.reconcileOrphanedCompletedFollowUps(tenantId);
          if (rec.reconciledCount > 0) console.log(`[Cron] Reconciled ${rec.reconciledCount} orphaned NEXT_TREATMENT (tenant ${tenantId}).`);
        } catch (e: any) {
          console.warn('[Cron] reconcileOrphanedCompletedFollowUps failed:', e?.message);
        }
        try {
          await followUpService.checkAndSetLostCustomers(tenantId);
          await this.checkPendingPurchaseModerationAlerts(tenantId);
          const { staffNotificationService } = await import('./staff-notification.service');
          await staffNotificationService.sendAllStaffMorningBriefings(tenantId);
        } catch (e: any) {
          // Kegagalan tak terduga → lepas klaim agar jadwal berikutnya bisa retry.
          console.warn(`[Cron] Morning jobs tenant ${tenantId} gagal, klaim dilepas untuk retry:`, e?.message);
          await this.releaseMorningJobsClaim(tenantId, dateStr);
        }
      }
      await this.cleanupOldAdClicks();
      await this.purgeOldLegacyStaging();

      console.log('[Cron Service] Morning Jobs Completed successfully.');
    } catch (err) {
      console.error('[Cron Service] Error running morning jobs:', err);
    }
  }

  /** V9: kunci idempotensi morning jobs per tenant + tanggal WIB. */
  private morningJobsClaimKey(tenantId: string, dateStr: string): string {
    return `${tenantId}:MORNING_JOBS:${dateStr}`;
  }

  /**
   * V9: klaim eksekusi morning jobs hari ini. Mengembalikan true bila klaim baru
   * berhasil (belum pernah jalan); false bila sudah ada (P2002 = idempoten).
   */
  private async tryClaimMorningJobs(tenantId: string, dateStr: string): Promise<boolean> {
    try {
      await prisma.adminNotificationLog.create({
        data: {
          tenant_id: tenantId,
          channel: 'SYSTEM',
          recipient: 'system',
          notification_type: 'MORNING_JOBS',
          report_date: dateStr,
          idempotency_key: this.morningJobsClaimKey(tenantId, dateStr),
          title: 'Morning Jobs',
          message_content: 'Penanda idempotensi eksekusi morning jobs harian (tahan restart).',
          status: 'SENT',
        },
      });
      return true;
    } catch {
      // P2002 unique violation → sudah dijalankan hari ini. DB offline → jangan
      // memblokir operasi (fail-open) agar bot tetap berjalan.
      try {
        const existing = await prisma.adminNotificationLog.findFirst({
          where: { idempotency_key: this.morningJobsClaimKey(tenantId, dateStr) },
        });
        return !existing;
      } catch {
        // DB tetap tidak terbaca: pertahankan perilaku lama (fail-open) agar
        // morning jobs tidak diam total saat DB sempat offline.
        return true;
      }
    }
  }

  /** V9: lepas klaim agar jadwal berikutnya bisa mencoba ulang setelah kegagalan. */
  private async releaseMorningJobsClaim(tenantId: string, dateStr: string): Promise<void> {
    try {
      await prisma.adminNotificationLog.deleteMany({
        where: { idempotency_key: this.morningJobsClaimKey(tenantId, dateStr) },
      });
    } catch (_scErr2) { logBestEffortError('cron.adminNotificationLog_deleteMany', _scErr2); }
  }


  /**
   * Worker periodik (misal 15 menit sekali) untuk memproses antrian Follow-Up PENDING
   */
  public async runFollowUpWorker(): Promise<void> {
    try {
      const { getAllTenantIds } = await import('./media.service');
      const tenantIds = await getAllTenantIds();
      let total = 0;
      for (const tenantId of tenantIds) {
        total += await followUpService.processDueFollowUps(tenantId);
      }
      if (total > 0) console.log(`[Cron Service] FollowUp Worker processed ${total} messages.`);
    } catch (err) {
      console.error('[Cron Service] Error running FollowUp worker:', err);
    }
  }

  /**
   * Worker sinkronisasi Google Sheets (Fase 3): proses antrean outbox per tenant.
   * Dipanggil dari boot app.ts via trackInterval (gated ENABLE_SHEETS_SYNC_CRON).
   * Best-effort: DB/Google offline → tunda, chat tetap jalan.
   */
  public async runSheetsSyncWorker(): Promise<void> {
    try {
      const { sheetsSyncService } = await import('./sheets/sheets-sync.service');
      const { getAllTenantIds } = await import('./media.service');
      const tenantIds = await getAllTenantIds();
      let done = 0;
      for (const tenantId of tenantIds) {
        try {
          const res = await sheetsSyncService.processOutbox(tenantId);
          done += res.succeeded;
          if (res.failed > 0) {
            console.warn(`[Cron] Sheets sync tenant ${tenantId}: ${res.failed} gagal, ${res.deferred} ditunda.`);
          }
        } catch (e: any) {
          console.warn(`[Cron] Sheets sync tenant ${tenantId} skipped:`, e?.message);
        }
      }
      if (done > 0) console.log(`[Cron Service] Sheets sync worker: ${done} baris tersinkron.`);
    } catch (err) {
      console.error('[Cron Service] Error running Sheets sync worker:', (err as Error).message);
    }
  }

  /**
   * Label reconciliation (Task 7) — re-sync label WA vs status DB.
   * Best-effort; dipanggil dari boot app.ts via setInterval (gated oleh
   * ENABLE_LABEL_RECONCILIATION_CRON).
   */
  public async runLabelReconciliation(): Promise<void> {
    try {
      const { labelReconciliationService } = await import('./label-reconciliation.service');
      const { getAllTenantIds } = await import('./media.service');
      const tenantIds = await getAllTenantIds();
      let driftsFound = 0, driftsFixed = 0;
      for (const tenantId of tenantIds) {
        const r = await labelReconciliationService.reconcileLabels(tenantId);
        driftsFound += r.driftsFound || 0;
        driftsFixed += r.driftsFixed || 0;
      }
      console.log(`[Cron Service] Label reconciliation complete (drifts found: ${driftsFound}, fixed: ${driftsFixed}).`);
    } catch (err) {
      console.error('[Cron Service] Error running label reconciliation:', err);
    }
  }

  /**
   * Media Cleanup — hapus file media Live Chat (outbound & inbound) yang umurnya
   * melebihi media_retention_days per tenant (fallback env MEDIA_RETENTION_DAYS).
   * Dipanggil dari boot app.ts via setInterval (gated ENABLE_MEDIA_CLEANUP_CRON).
   */
  public async runMediaCleanup(): Promise<void> {
    try {
      const { mediaService, getAllTenantIds } = await import('./media.service');
      const tenants = await getAllTenantIds();
      let removed = 0;
      for (const tenantId of tenants) {
        const retention = await mediaService.getRetentionDays(tenantId);
        removed += await mediaService.deleteExpiredMedia(tenantId, retention);
      }
      if (removed > 0) {
        console.log(`[Cron Service] Media cleanup selesai (${removed} file kadaluarsa dihapus).`);
      }
    } catch (err) {
      console.error('[Cron Service] Error running media cleanup:', (err as Error).message);
    }
  }

  /**
   * Retensi pesan (teks chat) — hapus record messages yang umurnya melebihi
   * message_retention_days per tenant (fallback env MESSAGE_RETENTION_DAYS).
   * File media (thumb) yang hanya dirujuk pesan terhapus ikut dibersihkan.
   * Customer & conversation (data CRM) tetap dipertahankan.
   */
  public async runMessageRetentionCleanup(): Promise<void> {
    try {
      const { mediaService, getAllTenantIds } = await import('./media.service');
      const tenants = await getAllTenantIds();
      let deleted = 0;
      let mediaFiles = 0;
      for (const tenantId of tenants) {
        const retention = await mediaService.getMessageRetentionDays(tenantId);
        const res = await mediaService.deleteExpiredMessages(tenantId, retention);
        deleted += res.deleted;
        mediaFiles += res.mediaFiles;
      }
      if (deleted > 0 || mediaFiles > 0) {
        console.log(`[Cron Service] Message retention selesai (${deleted} pesan > retensi dihapus, ${mediaFiles} file media dibersihkan).`);
      }
    } catch (err) {
      console.error('[Cron Service] Error running message retention cleanup:', (err as Error).message);
    }
  }

  /**
   * Daily Chat Export — regenerate file markdown `daily-chats-YYYY-MM-DD.md`
   * (percakapan hari ini) untuk analisa AI kualitas balasan bot.
   * Best-effort: DB offline → silent, tidak mengganggu produksi.
   * Di-trigger dari boot app.ts via setInterval (gated ENABLE_CHAT_EXPORT_CRON).
   */
  public async runDailyChatExport(): Promise<void> {
    try {
      const { chatExportService } = await import('./chat-export.service');
      const { getLogDateString } = await import('../utils/log-date');
      const { getAllTenantIds } = await import('./media.service');
      const today = getLogDateString();
      const tenants = await getAllTenantIds();
      let exported = 0;
      let totalConversations = 0;
      let totalMessages = 0;

      // Ar-003: ekspor harian untuk SEMUA tenant, bukan hanya default.
      for (const tenantId of tenants) {
        const result = await chatExportService.saveDayExport(tenantId, today);
        if (result.success) {
          exported++;
          totalConversations += result.stats.totalConversations;
          totalMessages += result.stats.totalMessages;
        } else {
          console.warn(`[Cron Service] Daily chat export gagal (${tenantId}, ${today}): ${result.error}`);
        }
      }

      if (exported > 0) {
        console.log(
          `[Cron Service] Daily chat export selesai (${today}) untuk ${exported}/${tenants.length} tenant: ${totalConversations} percakapan, ${totalMessages} pesan.`
        );
      } else {
        console.warn(`[Cron Service] Daily chat export tidak menghasilkan file untuk tenant mana pun (${today}).`);
      }
    } catch (err) {
      console.error('[Cron Service] Error running daily chat export:', (err as Error).message);
    }
  }


  /**
   * Memeriksa status session WAHA secara berkala. Jika session terputus/down,
   * log warning kritis dan simpan status/kirim notifikasi alert ke slack/telegram.
   */
  public async monitorWahaSession(): Promise<void> {
    try {
      const { wahaClient } = await import('../integrations/waha/client');
      const status = await wahaClient.getSessionStatus();
      console.log(`[Cron Service] WAHA Session Status check: ${status}`);

      if (status !== 'WORKING') {
        console.error(`[CRITICAL ALERT] WAHA Session is offline/down! Status: ${status}`);
        
        // Simulasi pengiriman alert ke Slack/Telegram webhook
        const webhookUrl = process.env.ALERT_WEBHOOK_URL;
        if (webhookUrl) {
          const axios = (await import('axios')).default;
          await axios.post(webhookUrl, {
            text: `⚠️ [CRITICAL ALERT] WAHA Session is offline/down! Status: ${status}. Silakan periksa koneksi WhatsApp Web atau lakukan scan ulang QR code.`,
          }).catch(err => {
            console.error('[Alert Sender] Failed to send webhook alert:', err.message);
          });
        }
      }
    } catch (err: any) {
      console.error('[Cron Service] Error monitoring WAHA session:', err.message);
    }
  }

  /**
/**
   * LLM-as-Judge — evaluasi kualitas balasan bot otomatis untuk SEMUA tenant.
   * Idempoten & best-effort: DB/LLM down → silent, tidak pernah mengganggu produksi.
   * Di-trigger dari boot app.ts via setInterval (gated ENABLE_AI_EVAL_CRON).
   */
  public async runQualityEvaluation(): Promise<void> {
    try {
      const { llmEvaluatorService } = await import('./llm-evaluator.service');
      const { getAllTenantIds } = await import('./media.service');
      const tenants = await getAllTenantIds();
      const samplingPercent = parseInt(process.env.AI_EVAL_SAMPLING_PERCENT || '10', 10);
      let evaluated = 0;
      for (const tenantId of tenants) {
        evaluated += await llmEvaluatorService.sampleAndEvaluate(tenantId, samplingPercent);
      }
      if (evaluated > 0) {
        console.log(`[Cron Service] AI quality evaluation selesai (${evaluated} pesan dievaluasi).`);
      }
    } catch (err) {
      console.error('[Cron Service] Error running AI quality evaluation:', (err as Error).message);
    }
  }

  /**
   * Me-release trackingCode dari record AdClick yang tidak lagi bisa diklaim:
   * (1) klik ditinggalkan berumur > jendela klaim (30 hari, lihat
   * TRACKING_CODE_CLAIM_WINDOW_MS) — kode dilepas, BARIS DIPERTAHANKAN;
   * (2) tiap tanggal 1, record > 100 hari tanpa penjualan / customer lost.
   * CATATAN ARSITEKTUR (REKONSILIASI ROI):
   * Record AdClick TIDAK di-hard-delete agar histori atribusi iklan (fbclid, fbp, fbc, UTMs)
   * tetap tersimpan permanen untuk pelaporan ROI & performa kampanye, dan denominator
   * funnel klik tidak bias ke klik yang selamat. Hanya trackingCode-nya yang
   * di-set ke NULL (released) agar kode alfanumerik 2-4 karakter dapat digunakan kembali.
   * (Sebelum 2026-12-18 klik ditinggalkan di-hard-delete setelah 7 hari — pola
   * lama itu yang membuat snapshot klik tampak "100% terpasang" secara keliru.)
   */
  public async cleanupOldAdClicks(force = false): Promise<void> {
    try {
      // 1. SOFT RELEASE abandonment: klik yang tidak sampai ke WhatsApp dan
      // berumur melewati jendela klaim -> lepas kodenya, pertahankan barisnya.
      const claimWindowAgo = new Date(Date.now() - TRACKING_CODE_CLAIM_WINDOW_MS);

      const releasedAbandoned = await prisma.adClick.updateMany({
        where: {
          createdAt: { lt: claimWindowAgo },
          matchedAt: null,
          customerId: null,
          trackingCode: { not: null },
        },
        data: {
          trackingCode: null,
        },
      });

      if (releasedAbandoned.count > 0) {
        console.log(`[Cron Service] Released ${releasedAbandoned.count} abandoned ad clicks (>30 days old with no WhatsApp chat; rows retained for funnel denominators).`);
      }

      // 2. SOFT RELEASE: Dijalankan tiap tanggal 1 untuk mendaur ulang trackingCode > 100 hari (data atribusi tetap tersimpan)
      const today = new Date();
      if (today.getDate() === 1 || force || process.env.NODE_ENV === 'test') {
        const hundredDaysAgo = new Date();
        hundredDaysAgo.setDate(hundredDaysAgo.getDate() - 100);

        const releaseUnmatched = await prisma.adClick.updateMany({
          where: {
            createdAt: { lt: hundredDaysAgo },
            matchedAt: null,
            trackingCode: { not: null },
          },
          data: {
            trackingCode: null,
          },
        });

        const releaseMatchedLostOrNoSales = await prisma.adClick.updateMany({
          where: {
            createdAt: { lt: hundredDaysAgo },
            matchedAt: { not: null },
            trackingCode: { not: null },
            customer: {
              OR: [
                { status: 'lost' },
                {
                  reservations: {
                    none: {
                      status: 'confirmed',
                    },
                  },
                },
              ],
            },
          },
          data: {
            trackingCode: null,
          },
        });

        const totalReleased = releaseUnmatched.count + releaseMatchedLostOrNoSales.count;
        if (totalReleased > 0) {
          console.log(`[Cron Service] Released ${totalReleased} old tracking codes (>100 days old with no sales/lost status) while preserving ROI attribution history.`);
        }
      }
    } catch (err) {
      console.error('[Cron Service] Failed to cleanup/release old tracking codes:', err);
    }
  }

  /**
   * Purge data histori chat di tabel LegacyStaging yang sudah berstatus COMMITTED atau REJECTED 
   * dan lebih tua dari 30 hari untuk mencegah DB bloat.
   */
  public async purgeOldLegacyStaging(): Promise<void> {
    try {
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      const deleted = await prisma.legacyStaging.deleteMany({
        where: {
          status: { in: ['COMMITTED', 'REJECTED'] },
          createdAt: { lt: thirtyDaysAgo },
        },
      });

      if (deleted.count > 0) {
        console.log(`[Cron Service] Successfully purged ${deleted.count} old committed/rejected legacy staging records (>30 days).`);
      }
    } catch (err: any) {
      console.error('[Cron Service] Failed to purge old legacy staging records:', err.message || err);
    }
  }

  /**
   * P1.4 Auto-Approve Guard — Memeriksa reservasi berstatus `pending` review
   * yang sudah berumur >24 jam dan mengirimkan notifikasi alert Telegram.
   */
  public async checkPendingPurchaseModerationAlerts(tenantId: string = DEFAULT_TENANT_ID): Promise<void> {
    try {
      const twentyFourHoursAgo = new Date();
      twentyFourHoursAgo.setHours(twentyFourHoursAgo.getHours() - 24);

      const pendingCount = await prisma.reservation.count({
        where: {
          tenant_id: tenantId,
          purchase_review_status: 'pending',
          // Fase 2: purchase_occurred_at tidak lagi ditulis oleh jalur moderasi/CAPI.
          // Gunakan created_at agar alert umur antrean moderasi tetap berfungsi.
          created_at: { lt: twentyFourHoursAgo },
        },
      });

      if (pendingCount > 0) {
        const { alertService, AlertType, AlertSeverity } = await import('./alert.service');
        await alertService.notifyAlert({
          type: AlertType.PENDING_PURCHASE_MODERATION,
          severity: AlertSeverity.WARNING,
          message: `[CAPI MODERATION ALERT] Ada ${pendingCount} data Purchase CAPI yang tertahan (pending review >24 jam). Mohon periksa Dashboard Advertiser.`,
          metadata: { pendingCount, thresholdHours: 24 },
        });
      }
    } catch (err: any) {
      console.error('[Cron Service] Failed to check pending purchase moderation alerts:', err.message || err);
    }
  }

  /**
   * Pulse alert (Fase 4): sapuan periodik percakapan yang melewati SLA tanpa balasan
   * admin nyata → tandai is_frustrated. Berbasis STATE/SLA (bukan keyword), mencakup
   * semua provider (WAHA/WABA). Best-effort: DB offline → silent.
   */
  public async runFrustrationSweep(): Promise<void> {
    try {
      const { frustrationSignalService } = await import('./frustration-signal.service');
      const { getAllTenantIds } = await import('./media.service');
      const tenants = await getAllTenantIds();
      let flagged = 0;
      for (const tenantId of tenants) {
        flagged += await frustrationSignalService.sweep(tenantId);
      }
      if (flagged > 0) {
        console.log(`[Cron Service] Frustration sweep: ${flagged} percakapan ditandai butuh respon segera.`);
      }
    } catch (err) {
      console.error('[Cron Service] Error running frustration sweep:', (err as Error).message);
    }
  }

  /**
   * Sapuan periodik pengingat shareloc (titik presisi GPS) untuk booking aktif tanpa pin GPS.
   * Berbasis state DB, jam ramah WIB (08:00-19:59), dan idempoten via AdminNotificationLog.
   * Diatur oleh flag ENABLE_SHARELOC_REMINDER_SWEEP (default false).
   */
  public async runSharelocReminderSweep(): Promise<void> {
    try {
      const { sharelocReminderService } = await import('./shareloc-reminder.service');
      const { getAllTenantIds } = await import('./media.service');
      const tenants = await getAllTenantIds();
      let totalSent = 0;
      for (const tenantId of tenants) {
        const res = await sharelocReminderService.sweep(tenantId);
        totalSent += res.sent;
      }
      if (totalSent > 0) {
        console.log(`[Cron Service] Shareloc reminder sweep: ${totalSent} pesan pengingat terkirim.`);
      }
    } catch (err) {
      console.error('[Cron Service] Error running shareloc reminder sweep:', (err as Error).message);
    }
  }

  /**
   * Fase 5r — Pre-Visit Brief: kirim kartu ringkasan pasien ke bidan H-30 menit.
   * Berbasis jendela waktu (now+20..35 mnt) + idempoten via pre_visit_brief_sent_at.
   */
  public async runPreVisitBriefSweep(): Promise<void> {
    try {
      const { staffNotificationService } = await import('./staff-notification.service');
      const { getAllTenantIds } = await import('./media.service');
      const tenants = await getAllTenantIds();
      let sent = 0;
      for (const tenantId of tenants) {
        sent += await staffNotificationService.sweepPreVisitBriefs(tenantId);
      }
      if (sent > 0) {
        console.log(`[Cron Service] Pre-visit brief terkirim: ${sent} kartu.`);
      }
    } catch (err) {
      console.error('[Cron Service] Error running pre-visit brief sweep:', (err as Error).message);
    }
  }

  /**
   * Auto-expire reservasi `hold` yang telah melewati `ACTIVE_HOLD_WINDOW_MS` (2 jam
   * sejak pembuatan). Berbasis `created_at`, bukan `booking_date`, sehingga hold
   * kedaluwarsa secara adil dan terukur. Tenant-scoped, best-effort: DB offline → silent.
   */
  public async runExpiredHoldSweep(): Promise<void> {
    try {
      const { getAllTenantIds } = await import('./media.service');
      const tenantIds = await getAllTenantIds();
      let expiredCount = 0;
      for (const tenantId of tenantIds) {
        try {
          const cutoff = new Date(Date.now() - ACTIVE_HOLD_WINDOW_MS);
          const expiredRows = await prisma.reservation.findMany({
            where: { tenant_id: tenantId, status: 'hold', created_at: { lt: cutoff } },
            select: { id: true, customer_id: true },
            take: 500,
          });
          if (expiredRows.length > 0) {
            await prisma.reservation.updateMany({
              where: { id: { in: expiredRows.map((r) => r.id) }, tenant_id: tenantId, status: 'hold' },
              data: { status: 'cancelled' },
            });
            for (const row of expiredRows) {
              const { followUpService } = await import('./follow-up.service');
              await followUpService.onReservationCancelled(row.id, tenantId).catch((_scErr3) => logBestEffortError('cron.followup', _scErr3));
              const { customerService } = await import('./customer.service');
              await customerService.recalculateCustomerLtv(row.customer_id, tenantId).catch((_scErr3) => logBestEffortError('cron.customer_recalculateCustomerLtv', _scErr3));
            }
            expiredCount += expiredRows.length;
          }
        } catch (e: any) {
          console.warn(`[Cron Service] Expired hold sweep tenant ${tenantId} skipped:`, e?.message);
        }
      }
      if (expiredCount > 0) console.log(`[Cron Service] Hold kedaluwarsa di-expire: ${expiredCount} reservasi.`);
    } catch (err) {
      console.error('[Cron Service] Error running expired hold sweep:', (err as Error).message);
    }
  }

  /**
   * A5 — Sapuan slot jadwal bertumpuk (double-booked / tumpang waktu).
   * PERINGATAN DINI ke admin (bukan blokir keras). Tenant-scoped,
   * best-effort: DB offline → silent. Mirrors runExpiredHoldSweep.
   */
  /**
   * Pembersihan harian arsip reservasi yang telah melewati masa retensi (default 60 hari).
   * Menghapus permanen baris arsip yang restore_until < now() dan belum pernah dipulihkan.
   */
  public async runReservationArchivePurge(): Promise<number> {
    try {
      const { reservationArchiveService } = await import('./reservation-archive.service');
      const purged = await reservationArchiveService.purgeExpired();
      if (purged > 0) {
        console.log(`[Cron Service] Berhasil membersihkan ${purged} arsip reservasi kedaluwarsa.`);
      }
      return purged;
    } catch (err: any) {
      console.error('[Cron Service] Error running reservation archive purge:', err?.message);
      return 0;
    }
  }

  public async runSlotOverlapSweep(): Promise<void> {
    try {
      const { getAllTenantIds } = await import('./media.service');
      const { sweepOverlappingSlots } = await import('./slot-overlap.service');
      const tenantIds = await getAllTenantIds();
      let groups = 0;
      let reservations = 0;
      let deduped = 0;
      for (const tenantId of tenantIds) {
        try {
          const res = await sweepOverlappingSlots(tenantId);
          groups += res.overlappingGroups;
          reservations += res.reservationCount;
          if (res.deduped) deduped++;
        } catch (e: any) {
          console.warn(`[Cron Service] Slot overlap sweep tenant ${tenantId} skipped:`, e?.message);
        }
      }
      if (groups > 0) {
        console.log(
          `[Cron Service] Slot overlap sweep: ${groups} grup bertumpuk (${reservations} reservasi). Alarm didedup: ${deduped}.`
        );
      }
    } catch (err) {
      console.error('[Cron Service] Error running slot overlap sweep:', (err as Error).message);
    }
  }

  /**
   * #162e: Auto-close sesi perjalanan terapis yang jadwalnya sudah lewat
   * (jadwal + durasi + grace 1 jam). Mencegah sesi "terlupa" tetap aktif sampai TTL.
   * Tenant-scoped; tutup = clearTrip + siarkan `staff.trip_closed`.
   */
  public async runTripAutoCloseSweep(): Promise<void> {
    try {
      const { staffTripTrackingService, isTripScheduleExpired } = await import('./staff-trip-tracking.service');
      const { prisma } = await import('../db/client');
      const { getLiveChatHub } = await import('./live-chat-hub.service');
      // S-03: baca sesi dari store bersama (KV) agar sweep di worker melihat
      // ping yang ditulis proses `app`, bukan hanya memori proses ini.
      const active = await staffTripTrackingService.listActiveTripsAcrossProcesses();
      if (active.length === 0) return;
      let closed = 0;
      for (const trip of active) {
        try {
          const res = await prisma.reservation.findFirst({
            where: { id: trip.reservationId, tenant_id: trip.tenantId },
            select: { booking_date: true, duration_minutes: true },
          });
          if (!res) continue;
          if (!isTripScheduleExpired(res.booking_date, res.duration_minutes)) continue;
          staffTripTrackingService.clearTrip(trip.tenantId, trip.reservationId);
          closed++;
          getLiveChatHub()
            .publish({
              type: 'staff.trip_closed',
              tenantId: trip.tenantId,
              payload: { reservationId: trip.reservationId, staffId: trip.staffId, reason: 'schedule_expired' },
            })
            .catch((_scErr3) => logBestEffortError('cron.livechat_hub', _scErr3));
        } catch (e: any) {
          console.warn(`[Cron Service] Trip auto-close skip ${trip.reservationId}:`, e?.message);
        }
      }
      if (closed > 0) console.log(`[Cron Service] Sesi perjalanan terapis auto-closed: ${closed}.`);
    } catch (err) {
      console.error('[Cron Service] Error running trip auto-close sweep:', (err as Error).message);
    }
  }

  /**
   * Departure Watchdog: peringatan dini keterlambatan keberangkatan bidan.
   * Menghitung potensi keterlambatan seluruh bidan bertugas hari ini dan mempublikasikan
   * SSE `staff.delay_alert` ke Live Chat hub dengan deduplikasi 30 menit di KV.
   */
  public async runDepartureWatchdogSweep(): Promise<void> {
    try {
      const { staffDepartureWatchdogService } = await import('./staff-departure-watchdog.service');
      const { getLiveChatHub } = await import('./live-chat-hub.service');
      const { distributedKv } = await import('../utils/distributed-kv');
      const { getAllTenantIds } = await import('./media.service');
      const { getDelayWatchdogSettings } = await import('../config/delay-watchdog-config');
      const { shouldAutoNotifyDelay } = await import('../domain/delay-watchdog');

      const tenants = await getAllTenantIds();
      let alertCount = 0;

      for (const tenantId of tenants) {
        try {
          const alerts = await staffDepartureWatchdogService.listTodayDelayAlerts(tenantId);
          const watchdogSettings = await getDelayWatchdogSettings(tenantId);
          // Auto-notify hanya jika nomor admin sudah dikonfigurasi (hindari audit
          // kegagalan berulang tiap sweep saat penerima belum diisi).
          const autoNotifyReady = (watchdogSettings.adminRecipients?.length || 0) > 0;

          for (const alert of alerts) {
            // Auto-kirim ke admin saat keterlambatan mencapai ambang toleransi
            // (default 30 menit) — sekali per reservasi lewat `delay_notified_at`.
            if (
              autoNotifyReady &&
              alert.staffId &&
              shouldAutoNotifyDelay({
                delayMinutes: alert.delayMinutes,
                notifiedAt: alert.delayNotifiedAt,
                thresholdMinutes: watchdogSettings.toleranceMinutes,
                missedDeparture: alert.missedDeparture,
              })
            ) {
              const notifyResult = await staffDepartureWatchdogService.notifyDelayToAdmin({
                reservationId: alert.reservationId,
                staffId: alert.staffId,
                tenantId,
                isSupervisor: true,
              });
              if (notifyResult.success) {
                console.log(
                  `[Cron Service] Auto-notify keterlambatan terkirim: ${alert.reservationId} (${alert.delayMinutes}m, ${notifyResult.recipientCount} admin).`
                );
              } else if (notifyResult.code !== 'ALREADY_NOTIFIED') {
                console.warn(
                  `[Cron Service] Auto-notify keterlambatan gagal: ${alert.reservationId} -> ${notifyResult.code}`
                );
              }
            }
            const dedupeKey = `delay:alert:${tenantId}:${alert.reservationId}:${alert.level}`;
            const isFirst = await distributedKv.setNx(dedupeKey, '1', 30 * 60 * 1000);
            if (isFirst) {
              await getLiveChatHub().publish({
                type: 'staff.delay_alert',
                tenantId,
                payload: alert,
              });
              alertCount++;
            }
          }
        } catch (e: any) {
          console.warn(`[Cron Service] Departure watchdog sweep skip tenant ${tenantId}:`, e?.message);
        }
      }

      if (alertCount > 0) {
        console.log(`[Cron Service] Departure watchdog broadcasted ${alertCount} alerts.`);
      }
    } catch (err: any) {
      console.error('[Cron Service] Error running departure watchdog sweep:', err?.message);
    }
  }

  /**
   * Buffer penugasan terapis: kirim notifikasi yang sudah melewati jendela 5 menit.
   * Persisten via kolom assignment_pending_at/assignment_notified_at.
   */
  public async runAssignmentNotificationSweep(): Promise<void> {
    try {
      const { staffNotificationService } = await import('./staff-notification.service');
      const { getAllTenantIds } = await import('./media.service');
      const tenants = await getAllTenantIds();
      let sent = 0;
      for (const tenantId of tenants) {
        sent += await staffNotificationService.sweepPendingAssignmentNotifications(tenantId);
      }
      if (sent > 0) {
        console.log(`[Cron Service] Notifikasi penugasan terapis terkirim: ${sent}.`);
      }
    } catch (err) {
      console.error('[Cron Service] Error running assignment notification sweep:', (err as Error).message);
    }
  }

  /**
   * Auto-Backup Mingguan ke Google Drive (Dijalankan setiap Senin jam 02:00 WIB)
   */
  private weeklyBackupClaimKey(tenantId: string, dateStr: string): string {
    return `${tenantId}:WEEKLY_BACKUP:${dateStr}`;
  }

  private async tryClaimWeeklyBackup(
    tenantId: string,
    dateStr: string
  ): Promise<'claimed' | 'already' | 'unknown'> {
    try {
      await prisma.adminNotificationLog.create({
        data: {
          tenant_id: tenantId,
          channel: 'SYSTEM',
          recipient: 'system',
          notification_type: 'WEEKLY_BACKUP',
          report_date: dateStr,
          idempotency_key: this.weeklyBackupClaimKey(tenantId, dateStr),
          title: 'Weekly Backup',
          message_content: 'Penanda idempotensi eksekusi auto-backup mingguan (tahan restart).',
          status: 'SENT',
        },
      });
      return 'claimed';
    } catch {
      try {
        const existing = await prisma.adminNotificationLog.findFirst({
          where: { idempotency_key: this.weeklyBackupClaimKey(tenantId, dateStr) },
        });
        return existing ? 'already' : 'claimed';
      } catch {
        // Tidak bisa memastikan status klaim → jangan jalan dan jangan anggap sukses.
        return 'unknown';
      }
    }
  }

  private async releaseWeeklyBackupClaim(tenantId: string, dateStr: string): Promise<void> {
    try {
      await prisma.adminNotificationLog.deleteMany({
        where: { idempotency_key: this.weeklyBackupClaimKey(tenantId, dateStr) },
      });
    } catch (_scErr2) { logBestEffortError('cron.adminNotificationLog_deleteMany', _scErr2); }
  }

  /**
   * Auto-Backup Mingguan ke Google Drive (Dijalankan setiap Senin jam 02:00 WIB)
   */
  public async runWeeklyBackup(tenantId?: string): Promise<{ success: boolean; error?: string }> {
    if (tenantId) return this.runWeeklyBackupForTenant(tenantId);

    let tenants: string[] = [DEFAULT_TENANT_ID];
    try {
      const rows = await prisma.tenant.findMany({ select: { id: true } });
      if (rows.length > 0) tenants = rows.map((r: any) => r.id);
    } catch (_scErr2) {
      logBestEffortError('cron.tenant_findMany', _scErr2);
    }

    let allSucceeded = true;
    for (const tid of tenants) {
      const result = await this.runWeeklyBackupForTenant(tid);
      if (!result.success) allSucceeded = false;
    }
    return { success: allSucceeded };
  }

  private async runWeeklyBackupForTenant(tenantId: string): Promise<{ success: boolean; error?: string }> {
    const wibNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const dateStr = wibNow.toISOString().slice(0, 10);
    const claimStatus = await this.tryClaimWeeklyBackup(tenantId, dateStr);
    if (claimStatus === 'already') {
      console.log(`[Cron Service] Auto-Backup untuk tenant ${tenantId} sudah dijalankan hari/minggu ini. Dilewati (idempoten).`);
      return { success: true };
    }
    if (claimStatus === 'unknown') {
      console.warn('[Cron Service] Status klaim backup tidak dapat dipastikan (DB error); backup ditunda untuk dicoba lagi.');
      return { success: false, error: 'BACKUP_CLAIM_UNAVAILABLE' };
    }

    try {
      console.log('[Cron Service] 📦 Starting Weekly Auto-Backup to Google Drive...');
      const { backupService } = await import('./backup.service');
      const dump = await backupService.createDatabaseDump(tenantId);
      const driveFile = await backupService.uploadToGoogleDrive(tenantId, dump.filePath);
      if (driveFile) {
        console.log(`[Cron Service] ☁️ Weekly Auto-Backup uploaded to Google Drive: ${driveFile.name} (${driveFile.id})`);
      } else {
        console.log(`[Cron Service] 💾 Weekly Auto-Backup saved locally: ${dump.fileName} (${dump.sizeBytes} bytes)`);
      }
      return { success: true };
    } catch (err: any) {
      console.error('[Cron Service] ❌ Error running weekly backup:', err?.message);
      await this.releaseWeeklyBackupClaim(tenantId, dateStr);
      try {
        const { alertService, AlertType, AlertSeverity } = await import('./alert.service');
        await alertService.notifyAlert({
          type: AlertType.BACKUP_FAILED,
          severity: AlertSeverity.CRITICAL,
          message: `[BACKUP FAILED ALERT] Auto-Backup mingguan gagal untuk tenant '${tenantId}': ${err?.message}`,
          metadata: { tenantId, error: err?.message },
          tenantId,
        });
      } catch (alertErr: any) {
        console.error('[Cron Service] Failed to send backup failure alert:', alertErr?.message);
      }
      return { success: false, error: err?.message };
    }
  }

  /**
   * Turn Recovery Sweep (Fase 5 / W-001):
   * Replay pesan inbound yang macet (>2 menit) agar tidak ada pesan tertinggal.
   */
  public async runTurnRecoverySweep(): Promise<{ replayed: number }> {
    try {
      const { turnRecoveryService } = await import('./turn-recovery.service');
      const replayed = await turnRecoveryService.replayPendingTurns();
      return { replayed };
    } catch (err: any) {
      console.error('[CRON TURN RECOVERY SWEEP ERROR]', err?.message || err);
      return { replayed: 0 };
    }
  }

  /**
   * Log Retention Sweep (Fase 8 / C-009):
   * Membersihkan berkas log LLM JSONL yang lebih tua dari batas retensi (30 hari).
   */
  public async runLogRetentionSweep(): Promise<{ success: boolean; deletedCount: number }> {
    try {
      const { pruneOldLlmLogs } = await import('../utils/llm-execution-logger');
      const count = await pruneOldLlmLogs(30);
      if (count > 0) {
        console.log(`[Cron Service] 🧹 Log retention sweep: ${count} berkas log LLM usang (>30 hari) dibersihkan.`);
      }
      return { success: true, deletedCount: count };
    } catch (err: any) {
      console.warn('[Cron Service] Log retention sweep warning:', err?.message);
      return { success: false, deletedCount: 0 };
    }
  }
}

export const cronService = new CronService();
