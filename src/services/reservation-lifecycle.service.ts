import { prisma } from '../db/client';
import { normalizeAddressText } from '../domain/customer-address/matching';
import { BabyDetail, classifyPatientEntity } from '../utils/reservation-text-parser';
import { isGenericCustomerName } from '../utils/name-sanitizer';
import { extractGestationalWeeksFromRawText } from './maternal-state.service';
import { TreatmentCategory, ConversationState, LocationSource } from '@prisma/client';
import { logBestEffortError } from '../utils/safe-catch';

/**
 * Kanonis nama label lifecycle di DB internal (tabel `Label`, tenant-scoped).
 * Dipetakan dari nama label WAHA historis: 'new customer' → 'New Customer',
 * 'pending payment' → 'Pending Payment', 'repeat' → 'Repeat Order'.
 * Sesuai DEFAULT_SYSTEM_LABELS di labels.subroute (seed-defaults); upsert di
 * bawah memakai update:{} agar kustomisasi warna/deskripsi oleh admin (via
 * /api/admin/labels) TIDAK pernah tertimpa.
 */
const LIFECYCLE_LABEL_NEW_CUSTOMER = 'New Customer';
const LIFECYCLE_LABEL_PENDING_PAYMENT = 'Pending Payment';
const LIFECYCLE_LABEL_REPEAT_ORDER = 'Repeat Order';

/**
 * ReservationLifecycleService — fungsi sentral untuk side-effect pasca-create reservasi.
 *
 * Mengumpulkan SEMUA aksi yang harus terjadi setelah sebuah reservasi berhasil dibuat
 * (dari chat customer, parse admin, maupun create manual admin):
 *   1. followUpService.onReservationCreated — scheduling/penjadwalan follow-up
 *   2. childService.upsertChildrenFromBabies — persist entitas bayi/anak
 *   3. Label lifecycle (Task 4) — 'pending payment' / 'repeat' / hapus 'new customer'
 *
 * Setiap efek bersifat best-effort: kegagalan salah satu tidak membatalkan yang lain,
 * dan tidak pernah melempar error ke pemanggil (agar operasi inti tetap sukses).
 */
export interface OnReservationCreatedParams {
  customerId: string;
  reservationId: string;
  tenantId: string;
  chatId: string; // format phone@c.us
  babies?: BabyDetail[];
  customerName?: string;
  kecamatan?: string;
  kota?: string;
  kelurahan?: string;
  address?: string;
}

export class ReservationLifecycleService {
  public async onReservationCreated(params: OnReservationCreatedParams): Promise<void> {
    const { customerId, reservationId, tenantId, chatId, babies = [], customerName, kecamatan, kota, kelurahan, address } = params;

    // 0. Update nama customer & alamat dari form reservasi ke database (agar sinkron ke Google Contacts & CAPI)
    try {
      const { customerService } = await import('./customer.service');
      const targetName = (customerName || '').trim();
      if (targetName && targetName.length > 1 && !isGenericCustomerName(targetName)) {
        const isMale = /^(?:ayah|pak|bapak|mas)\s+/i.test(targetName);
        const cleanName = targetName.replace(/^(?:ayah|pak|bapak|bunda|ibu|mama|mom|mbak|mas|kak|kakak|ny|ny\.)\s+/i, '').trim();
        if (cleanName && !['bunda', 'ibu', 'mama', 'mom', 'mbak', 'mas', 'kak', 'kakak', 'pasien', 'customer', '-'].includes(cleanName.toLowerCase())) {
          // Integritas penamaan: kecamatan hidup di kolom kecamatan (dipakai
          // formatter Google Contacts dari DB), DILARANG ditempel ke Customer.name.
          const contactFormattedName = isMale ? `Ayah ${cleanName}`.trim() : `Bunda ${cleanName}`.trim();
          await customerService.updateCustomerName(customerId, contactFormattedName, tenantId, { source: 'reservation' }).catch((_scErr2) => logBestEffortError('reservation_lifecycle.customer_updateCustomerName', _scErr2));
        }
      }

      // Baca SEKALI status kartu reservasi. Jika kartu sudah ada, seluruh
      // penulisan root + auto-distance DILARANG berjalan: kartu adalah
      // kesepakatan booking, root bukan sumber alamat jadwal ini.
      let reservationHasAddressCard = false;
      if (reservationId) {
        try {
          const existingRes = await prisma.reservation.findUnique({
            where: { id: reservationId },
            select: {
              customer_address_id: true,
              customer_address: { select: { id: true, lat: true, lng: true } },
            },
          });
          reservationHasAddressCard = Boolean(existingRes?.customer_address_id);
        } catch (_) { logBestEffortError('reservation_lifecycle.reservation_findUnique', _); }
      }

      if (kecamatan || kota || kelurahan || address) {
        // Jika reservasi sudah memiliki customer_address_id yang valid (diselesaikan oleh reservationCoreService),
        // hindari sequential double-write yang memanggil ulang upsert dengan parameter parsial (anti split-brain).
        if (!reservationHasAddressCard) {
          const currentCust = await customerService.getCustomerById(customerId, tenantId);
        const hasExistingPrimary = Boolean(
          currentCust &&
          (currentCust.kelurahan || currentCust.kecamatan || (currentCust.preferences as any)?.address || (currentCust.preferences as any)?.saved_addresses?.length)
        );

        if (hasExistingPrimary) {
          // Guard anti kartu duplikat/parsial (KNOWN #339):
          // 1) Teks alamat SAMA dengan alamat profil root → root sudah memegang alamat
          //    itu; membuat kartu baru hanya menghasilkan duplikat.
          // 2) Teks alamat ada tetapi wilayah kosong → kartu parsial (jarak/ongkir 0).
          //    Form reservasi wajib memakai kartu (AddressBook) untuk rumah baru.
          const normalizedAddress = normalizeAddressText(address);
          const rootAddress = normalizeAddressText((currentCust.preferences as any)?.address);
          const sameAsRootAddress = Boolean(normalizedAddress) && normalizedAddress === rootAddress;
          const hasRegionEvidence = Boolean(
            (kecamatan && kecamatan.trim()) ||
            (kelurahan && kelurahan.trim()) ||
            (kota && kota.trim())
          );

          if (sameAsRootAddress) {
            console.log(
              '[RESERVATION LIFECYCLE] alamat teks sama dengan profil root — tidak membuat kartu baru (anti duplikat).'
            );
          } else if (!hasRegionEvidence) {
            console.warn(
              '[RESERVATION LIFECYCLE] tolak kartu parsial tanpa wilayah — gunakan + Tambah Alamat di form reservasi.'
            );
          } else {
          // Bila customer sudah punya primary → panggil customerService.upsertSavedAddress (secondary, root TIDAK disentuh)
          try {
            const upserted = await customerService.upsertSavedAddress(customerId, {
              address: address?.trim() || undefined,
              kelurahan: kelurahan?.trim() || null,
              kecamatan: kecamatan?.trim() || null,
              kota: kota?.trim() || null,
              locationSource: 'manual_staff',
              isPrimary: false,
            }, tenantId);

            // Setelah upsert, PATCH reservation.customer_address_id ke ID hasil upsert (tutup lubang urutan)
            if (upserted?.id && reservationId) {
              await prisma.reservation.update({
                where: { id: reservationId },
                data: { customer_address_id: upserted.id },
              }).catch((_scErr3) => logBestEffortError('reservation_lifecycle.reservation_update', _scErr3));
            }
          } catch (e: any) {
            console.warn('[RESERVATION LIFECYCLE] upsertSavedAddress failed:', e?.message);
          }
          }
        } else {
          // Root hanya ditulis bila customer belum punya alamat sama sekali.
          // Seam tunggal: sertakan address langsung ke updateCustomerLocation agar
          // dual-write ke customer_addresses menyimpan teks jalan lengkap sejak kartu pertama.
          await customerService.updateCustomerLocation(customerId, {
            address: address?.trim() || undefined,
            kecamatan: kecamatan?.trim() || undefined,
            kota: kota?.trim() || undefined,
            kelurahan: kelurahan?.trim() || undefined,
          }, tenantId).catch((e: any) => {
            console.warn('[RESERVATION LIFECYCLE] updateCustomerLocation failed (wilayah):', e?.message);
          });
        }
        }

        // Isi zipcode non-destruktif dari wilayah reservasi (kolom + gazetteer).
        // Ini menutup kasus form yang hanya memuat "Kec: Waru" tanpa kolom zip.
        // HANYA untuk reservasi tanpa kartu — reservasi ber-kartu dilarang menulis root
        // (invarian dfefc613: kartu adalah kesepakatan booking, bukan profil root).
        if (!reservationHasAddressCard) {
          try {
            const { resolveZipcode } = await import('../utils/gazetteer-zipcode-resolver');
            const zip = resolveZipcode({
              kelurahan: kelurahan?.trim() || undefined,
              kecamatan: kecamatan?.trim() || undefined,
              kota: kota?.trim() || undefined,
              text: [address, kelurahan, kecamatan, kota].filter(Boolean).join(' '),
            });
            if (zip) {
              await customerService.updateCustomerZipcodeIfEmpty(customerId, zip, tenantId);
            }
          } catch (zipErr: any) {
            console.warn('[RESERVATION LIFECYCLE] zipcode enrichment failed:', zipErr?.message);
          }
        }

        // Background Auto-Distance Calculation HANYA untuk reservasi tanpa kartu.
        // Reservasi ber-kartu tidak boleh menulis root (anti ghost card + relink A-015).
        const custForDistance = reservationHasAddressCard
          ? null
          : await customerService.getCustomerById(customerId, tenantId);
        if (custForDistance && (custForDistance.distance_km == null || custForDistance.lat == null)) {
          void (async () => {
            try {
              const fullAddressStr = [kelurahan, address, kecamatan, kota].filter(Boolean).join(', ');
              const { resolveFirstLocationEvidenceInText } = await import('./location-resolver.service');
              let resolvedLat: number | undefined;
              let resolvedLng: number | undefined;
              let resolvedKel = kelurahan?.trim();
              let resolvedKec = kecamatan?.trim();
              let resolvedKota = kota?.trim();
              let resolvedZip: string | undefined;
              // Provenance koordinat: true hanya bila berasal dari bukti GPS presisi
              // (URL Maps / geo: URI / pin teks). Dipakai Fase 6C.4 untuk locationSource.
              let resolvedViaGpsEvidence = false;
              // Jenis bukti GPS untuk provenance pin (preferences.location_pin_source).
              let resolvedEvidenceKind: 'url_coords' | 'geo_coords' | 'pin_text' = 'url_coords';
              // True bila koordinat berasal dari sentroid gazetteer (estimasi wilayah).
              let isGazetteer = false;

              const evidenceRes = await resolveFirstLocationEvidenceInText(fullAddressStr, tenantId);
              if (
                evidenceRes?.success &&
                evidenceRes.lat != null &&
                evidenceRes.lng != null &&
                (evidenceRes.source === 'url_coords' || evidenceRes.source === 'geo_coords' || evidenceRes.source === 'pin_coords')
              ) {
                resolvedLat = evidenceRes.lat;
                resolvedLng = evidenceRes.lng;
                resolvedViaGpsEvidence = true;
                resolvedEvidenceKind =
                  evidenceRes.source === 'geo_coords'
                    ? 'geo_coords'
                    : evidenceRes.source === 'pin_coords'
                      ? 'pin_text'
                      : 'url_coords';
              }

              if (!resolvedLat || !resolvedLng) {
                const { geocodingService } = await import('../integrations/google-maps/geocoding');
                const geo = await geocodingService.geocodeText(fullAddressStr, tenantId);
                if (geo.isPrecise && geo.lat != null && geo.lng != null) {
                  resolvedLat = geo.lat;
                  resolvedLng = geo.lng;
                  resolvedKel = resolvedKel || geo.kelurahan;
                  resolvedKec = resolvedKec || geo.kecamatan;
                  resolvedKota = resolvedKota || geo.kota;
                  resolvedZip = geo.zipcode;
                }
              }

              // Fallback fondasional: Jika geocoding Maps tidak presisi, gunakan kamus Gazetteer internal
              if (!resolvedLat || !resolvedLng) {
                const { getGazetteerCoordinates, isCityHomonymKecamatan } = await import('../utils/gazetteer');
                // Gerbang placeholder generik (tanpa daftar kata hafalan): buang nilai
                // kosong / terlalu pendek / hanya simbol. Nama orang (customerName)
                // DILARANG menjadi query wilayah — bukan entitas administratif.
                const isBlankWilayah = (v: unknown): boolean => {
                  const s = String(v ?? '').trim();
                  if (s.length < 2) return true;
                  if (/^[^a-z0-9]+$/i.test(s)) return true;
                  return false;
                };
                const gzSearchQueries = [fullAddressStr, kecamatan, kota].filter(
                  (q): q is string => !!q && !isBlankWilayah(q)
                );
                for (const q of gzSearchQueries) {
                  const gz = getGazetteerCoordinates(String(q));
                  if (!gz || !gz.lat || !gz.lng) continue;
                  // Homonym Safety Gate (fondasional, berbasis dataset): hasil hanya
                  // selevel kecamatan yang namanya sekadar HOMONIM nama kota (mis.
                  // "Sidoarjo", "Surabaya") → customer hanya menyebut kota luas,
                  // BUKAN kecamatan tersebut. DILARANG mengunci koordinat ke sentroid
                  // desa-pertamanya (kasus Suko). Lanjut ke query berikutnya.
                  if (isCityHomonymKecamatan(gz)) continue;
                  resolvedLat = gz.lat;
                  resolvedLng = gz.lng;
                  isGazetteer = true;
                  // Anti-fabrikasi wilayah: sentroid kecamatan dapat mengembalikan
                  // nama desa-pertama (mis. "buduran" → "Sidokerto") yang TIDAK
                  // disebut customer. Nama desa hanya dipersist bila benar-benar
                  // muncul di alamat/query; selain itu cukup koordinat estimasi +
                  // kecamatan/kota (jangan mengarang kelurahan).
                  const kelFromGaz = (gz.kelurahan || '').trim();
                  const kelMentioned =
                    !!kelFromGaz && String(q).toLowerCase().includes(kelFromGaz.toLowerCase());
                  resolvedKel = resolvedKel || (kelMentioned ? kelFromGaz : undefined);
                  resolvedKec = resolvedKec || gz.kecamatan;
                  resolvedKota = resolvedKota || gz.kota;
                  resolvedZip = resolvedZip || gz.zipcode;
                  break;
                }
              }

              if (resolvedLat && resolvedLng) {
                if (!resolvedZip) {
                  try {
                    const { resolveZipcode } = await import('../utils/gazetteer-zipcode-resolver');
                    resolvedZip = resolveZipcode({
                      kelurahan: resolvedKel,
                      kecamatan: resolvedKec,
                      kota: resolvedKota,
                      text: fullAddressStr,
                    }) || undefined;
                  } catch (_scErr5) { logBestEffortError('reservation_lifecycle.best_effort', _scErr5); }
                }
                const { deliveryService } = await import('./delivery.service');
                const delivery = await deliveryService.calculateDelivery({ lat: resolvedLat, lng: resolvedLng }, undefined, tenantId);
                await customerService.updateCustomerLocation(customerId, {
                  address: address?.trim() || undefined,
                  kelurahan: resolvedKel,
                  kecamatan: resolvedKec,
                  kota: resolvedKota,
                  lat: resolvedLat,
                  lng: resolvedLng,
                  distanceKm: delivery.distanceKm,
                  ongkir: delivery.ongkir,
                  isOutOfCoverage: delivery.isOutOfCoverage,
                  zipcode: resolvedZip,
                  // Provenance (Fase 6C.4): koordinat dari bukti GPS presisi TIDAK
                  // boleh diturunkan menjadi estimated_area; gazetteer tetap estimasi.
                  // Jalur ini TIDAK memanggil markShareLocationSent (keputusan eksplisit).
                  ...(resolvedViaGpsEvidence
                    ? {
                        isNativePin: true,
                        locationSource: LocationSource.gps_pin,
                        pinMeta: { kind: resolvedEvidenceKind },
                      }
                    : isGazetteer
                      ? {
                          isEstimatedCentroid: true,
                          labelSource: 'centroid' as const,
                          locationSource: LocationSource.estimated_area,
                        }
                      : { locationSource: LocationSource.estimated_area }),
                }, tenantId);
                console.log(`[RESERVATION LIFECYCLE] Auto-resolved distance for customer ${customerId}: ${delivery.distanceKm} km, ongkir: ${delivery.ongkir} (provenance: ${resolvedViaGpsEvidence ? 'gps_evidence' : 'geocode'})`);
              }
            } catch (err: any) {
              console.warn('[RESERVATION LIFECYCLE] Distance resolution failed:', err?.message || err);
            }
          })();
        }
      }
    } catch (err: any) {
      console.warn('[RESERVATION LIFECYCLE] updateCustomerName/Location failed:', err.message);
    }

    // 1. Follow-Up scheduling
    try {
      const { followUpService } = await import('./follow-up.service');
      await followUpService.onReservationCreated(customerId, reservationId, tenantId);
    } catch (err: any) {
      console.warn('[RESERVATION LIFECYCLE] followUp.onReservationCreated failed:', err.message);
    }

    // Phase 4: Sync ltv_cache on new reservation
    try {
      const { customerService } = await import('./customer.service');
      await customerService.recalculateCustomerLtv(customerId, tenantId);
    } catch (err: any) {
      console.warn('[RESERVATION LIFECYCLE] recalculateCustomerLtv failed:', err.message);
    }

    // 2. Persist child/baby entities (best-effort)
    // Gerbang entitas: usia gestasional (hamil/nifas) DILARANG masuk tabel children.
    // Single seam — semua jalur (create, merge, upgrade hold, admin) lewat sini.
    try {
      let treatmentCategory: string | null = null;
      try {
        const dbRes = await prisma.reservation.findUnique({ where: { id: reservationId }, select: { treatment_category: true } });
        treatmentCategory = (dbRes as any)?.treatment_category || null;
      } catch (_scErr3) { logBestEffortError('reservation_lifecycle.reservation_findUnique', _scErr3); }
      const childBabies = (babies || []).filter(
        (b) => classifyPatientEntity({ name: (b as any).name, ageText: (b as any).age ?? (b as any).ageText, treatmentCategory: (b as any).treatmentCategory || treatmentCategory }) === 'CHILD'
      );
      if (childBabies.length > 0) {
        const { childService } = await import('./child.service');
        await childService.upsertChildrenFromBabies({
          customerId,
          reservationId,
          tenantId,
          babies: childBabies,
        });
      }
    } catch (err: any) {
      console.warn('[RESERVATION LIFECYCLE] childService.upsertChildrenFromBabies failed:', err.message);
    }

    // 3. Label lifecycle (Task 4) — hanya jika flag aktif
    if (process.env.ENABLE_LIFECYCLE_LABELS === 'true' && chatId) {
      await this.applyLifecycleLabels({ customerId, tenantId, chatId, reservationId });
    }

    // 4. Google Contacts auto-sync (best-effort dengan log jujur, jangan telan error).
    try {
      const { googleContactsService } = await import('./google-contacts.service');
      await googleContactsService.syncCustomer(tenantId, customerId, { trigger: 'reservation' }).catch((e: any) => {
        console.warn('[RESERVATION LIFECYCLE] googleContacts sync async failed:', e?.message);
      });
    } catch (err: any) {
      console.warn('[RESERVATION LIFECYCLE] googleContactsService.syncCustomer failed:', err?.message);
    }
  }

  /**
   * Dipanggil saat reservasi berstatus completed (treatment selesai).
   * Deep seam terpusat — SEMUA transisi completed WAJIB lewat sini (anti-spray).
   * Best-effort: tidak pernah throw ke pemanggil; setiap efek guarded try/catch.
   * Efek:
   *  1. Jadwalkan reminder/review H-1/H+1 dengan guard backdate (skip REVIEW lampau)
   *  2. Jadwalkan NEXT_TREATMENT +1/+2/+3 bulan per-stage (skip lampau, SENT-aware, PENDING)
   *  3. Reset sesi V3 episodik (cart/booking/komitmen) agar percakapan berikut bersih
   */
  public async onReservationCompleted(params: {
    customerId: string;
    reservationId: string;
    bookingDate: Date | null;
    treatmentCategory?: string | null;
    tenantId: string;
    /** [Fase 6][S-6] Diskon manual dari form (bila ada) agar recompute tidak memakai nilai stale. */
    manualDiscountAmount?: number | null;
    /** Nilai discount_amount SEBELUM mutasi route (untuk evaluasi legacy_manual_override yang benar). */
    existingDiscountAmountBeforeUpdate?: number | null;
  }): Promise<void> {
    const { customerId, reservationId, bookingDate, treatmentCategory, tenantId } = params;
    if (!customerId || !reservationId) return;

    // [AG][Fase 6][S-6] Recompute PENDING dulu (nominal bisa stale bila purchase_value berubah
    // sebelum complete), lalu confirm. Satu jalur kanonis untuk semua route complete/status.
    try {
      const { loyaltyService } = await import('./loyalty.service');
      await loyaltyService.applyAutoLoyaltyForReservation({
        tenantId,
        reservationId,
        manualDiscountAmount: params.manualDiscountAmount,
        existingDiscountAmountBeforeUpdate: params.existingDiscountAmountBeforeUpdate,
        recomputePending: true,
        trigger: 'complete_recompute',
      });
      await loyaltyService.confirmLoyaltyForReservation(tenantId, reservationId);
    } catch (err: any) {
      console.warn('[RESERVATION LIFECYCLE] onReservationCompleted loyalty recompute+confirm failed:', err?.message || err);
    }

    if (!bookingDate) {
      console.warn(
        `[RESERVATION LIFECYCLE] onReservationCompleted: reservasi ${reservationId} completed tanpa booking_date, efek follow-up dilewati`
      );
      return;
    }

    // 1. Review/Reminder (guard backdate ada di follow-up.service)
    try {
      const { followUpService } = await import('./follow-up.service');
      await followUpService.createReservationFollowUps({
        reservationId,
        customerId,
        bookingDate,
        treatmentCategory: treatmentCategory || null,
        tenantId,
      });
    } catch (err: any) {
      console.warn('[RESERVATION LIFECYCLE] onReservationCompleted createReservationFollowUps failed:', err?.message || err);
    }

    // 2. NEXT_TREATMENT (per-stage guard + WIB + SENT-aware ada di follow-up.service)
    // Anti-False Retention: jangan kirim repeat reminder jika reservasi ini bagian dari
    // paket berseri yang masih berjalan (sesi lain belum selesai).
    try {
      let isPartOfActiveSeries = false;
      const resData = await prisma.reservation
        .findUnique({ where: { id: reservationId }, select: { series_id: true } })
        .catch(() => null);

      if (resData?.series_id) {
        const remaining = await prisma.reservation
          .count({
            where: {
              series_id: resData.series_id,
              status: { in: ['pending', 'confirmed', 'en_route', 'paused'] },
            },
          })
          .catch(() => 0);
        if (remaining > 0) isPartOfActiveSeries = true;
      }

      if (!isPartOfActiveSeries) {
        const { followUpService } = await import('./follow-up.service');
        await followUpService.createNextTreatmentFollowUps(customerId, bookingDate, tenantId, reservationId, treatmentCategory);
      }
    } catch (err: any) {
      console.warn('[RESERVATION LIFECYCLE] onReservationCompleted createNextTreatmentFollowUps failed:', err?.message || err);
    }

    // 3. Reset sesi V3 episodik (CG-02 closing)
    try {
      const activeConv = await prisma.conversation.findFirst({
        where: { customer_id: customerId, tenant_id: tenantId },
        orderBy: { updated_at: 'desc' },
        select: { id: true },
      });
      if (activeConv?.id) {
        const { GoalTracker } = await import('../v3/state/goal-tracker');
        await GoalTracker.updateGoalSession(
          activeConv.id,
          {
            cartItems: [],
            selectedTreatment: undefined,
            booking: undefined,
            discussedTreatments: [],
            priceDiscussed: undefined,
            bookingCommitConfirmed: undefined,
            lastCommitment: undefined,
            ongkirStatus: undefined,
            totalPrice: undefined,
          } as any,
          tenantId
        );

        // 3b. Tutup status percakapan (Fase C2 Rencana Perbaikan Opsi C).
        // Sebelumnya tidak ada kode yang menulis COMPLETED ke DB sehingga
        // current_state bisa tertinggal di RESERVATION_SENT berminggu-minggu
        // walau reservasi sudah selesai (drift terbukti di audit). Tutup di
        // pintu yang sama dengan reset sesi agar satu peristiwa = satu status.
        try {
          const { conversationService } = await import('./conversation.service');
          // Baca state lama best-effort (DB offline => null, bukan gagal-total).
          let prevState: any = null;
          try {
            const convRow = await prisma.conversation.findUnique({
              where: { id: activeConv.id },
              select: { current_state: true },
            });
            prevState = (convRow as any)?.current_state ?? null;
          } catch {
            prevState = null;
          }
          await conversationService.updateConversationState(
            activeConv.id,
            {
              currentState: ConversationState.COMPLETED,
              previousState: prevState,
            },
            tenantId
          );
        } catch (stateErr: any) {
          console.warn('[RESERVATION LIFECYCLE] onReservationCompleted set COMPLETED failed:', stateErr?.message || stateErr);
        }
      }
    } catch (err: any) {
      console.warn('[RESERVATION LIFECYCLE] onReservationCompleted reset V3 session failed:', err?.message || err);
    }

    // 4. Rekapan Google Sheets — HANYA enqueue ke outbox untuk reservasi completed (buku rekapan selesai).
    // Non-blocking best-effort: kegagalan Google tidak boleh menggagalkan completion atau follow-up.
    try {
      const { sheetsSyncService } = await import('./sheets/sheets-sync.service');
      await sheetsSyncService.enqueue(reservationId, tenantId);
    } catch (err: any) {
      console.warn('[RESERVATION LIFECYCLE] onReservationCompleted sheetsSync enqueue failed:', err?.message || err);
    }
  }

  /**
   * Terapkan label lifecycle pada customer — DB-ONLY (Mandat Mutlak Anti-Label WAHA).
   * - priorConfirmedCount > 0  → tambah 'Repeat Order', hapus 'New Customer' + 'Pending Payment'
   * - priorConfirmedCount === 0 → tambah 'Pending Payment', hapus 'New Customer'
   * - TIDAK pernah menyentuh label lain (mis. 'legacy') — hanya 3 nama kanonis di atas
   *   yang di-upsert/di-delete via tabel `Label` + `CustomerLabel` (tenant-scoped).
   * - Zero pemanggilan WAHA (dulu: wahaClient.batchUpdateLabels). Best-effort:
   *   DB offline → warn & lanjut, operasi inti reservasi tidak pernah gagal.
   *
   * Riwayat = `confirmed` ATAU `completed` (kanonis patient-lifecycle):
   * pasien yang reservasi sebelumnya sudah `completed` tetap 'Repeat Order'.
   *
   * Sumber otoritatif repeat: kolom `Reservation.is_repeat_order` yang dipersist
   * oleh reservation-core (single source of truth). Fallback ke count DB hanya
   * bila reservasi tak terbaca — mencegah double-count & drift semantik.
   */
  private async applyLifecycleLabels(params: { customerId: string; tenantId: string; chatId: string; reservationId?: string }): Promise<void> {
    const { customerId, tenantId, reservationId } = params;
    // chatId dipertahankan di signature untuk kompatibilitas pemanggil
    // (reservation-core, webhook, script) — tidak dipakai: zero WAHA.

    let priorConfirmedCount = 0;
    let resolvedFromReservation = false;
    if (reservationId) {
      try {
        const res = await prisma.reservation.findUnique({
          where: { id: reservationId },
          select: { is_repeat_order: true },
        });
        if (res && typeof res.is_repeat_order === 'boolean') {
          priorConfirmedCount = res.is_repeat_order ? 1 : 0;
          resolvedFromReservation = true;
        }
      } catch (_scErr2) {
        logBestEffortError('reservation_lifecycle.reservation_findUnique', _scErr2);
      }
    }

    // Fallback (reservasi tak terbaca / non-core path seperti update status webhook).
    if (!resolvedFromReservation) {
      try {
        priorConfirmedCount = await prisma.reservation.count({
          where: {
            customer_id: customerId,
            tenant_id: tenantId,
            status: { in: ['confirmed', 'en_route', 'completed'] },
          },
        });
      } catch (err: any) {
        // DB offline → default 0 (new customer path)
        console.warn('[LIFECYCLE LABEL] Could not count prior confirmed reservations:', err.message);
      }
    }

    const add: string[] =
      priorConfirmedCount > 0 ? [LIFECYCLE_LABEL_REPEAT_ORDER] : [LIFECYCLE_LABEL_PENDING_PAYMENT];
    const remove: string[] =
      priorConfirmedCount > 0
        ? [LIFECYCLE_LABEL_NEW_CUSTOMER, LIFECYCLE_LABEL_PENDING_PAYMENT]
        : [LIFECYCLE_LABEL_NEW_CUSTOMER];

    try {
      const labelIds = new Map<string, string>();
      for (const name of [...add, ...remove]) {
        const label = await prisma.label.upsert({
          where: { tenant_id_name: { tenant_id: tenantId, name } },
          update: {},
          create: { tenant_id: tenantId, name },
        });
        labelIds.set(name, label.id);
      }
      for (const name of add) {
        const labelId = labelIds.get(name);
        if (!labelId) continue;
        await prisma.customerLabel.upsert({
          where: { customer_id_label_id: { customer_id: customerId, label_id: labelId } },
          update: {},
          create: { customer_id: customerId, label_id: labelId },
        });
      }
      const removeIds = remove
        .map((name) => labelIds.get(name))
        .filter((id): id is string => !!id);
      if (removeIds.length > 0) {
        await prisma.customerLabel.deleteMany({
          where: { customer_id: customerId, label_id: { in: removeIds } },
        });
      }

      // Seam opt-in (default OFF). Tanpa flag tenant -> disabled, nol panggilan WAHA.
      const addIds = add
        .map((name) => labelIds.get(name))
        .filter((id): id is string => !!id);
      const { labelSyncService } = await import('./label-sync.service');
      const wahaSync = await labelSyncService.syncCustomerLabelsToWhatsApp({
        tenantId,
        customerId,
        addLabelIds: addIds,
        removeLabelIds: removeIds,
        origin: 'lifecycle_apply',
      });

      console.log(
        `[LIFECYCLE LABEL] DB lifecycle applied for customer ${customerId}: +[${add.join(', ')}] -[${remove.join(', ')}] wahaSync=${wahaSync.status}`
      );
    } catch (err: any) {
      console.warn('[LIFECYCLE LABEL] DB lifecycle tagging failed:', err?.message || err);
    }
    // Catatan: label lain (mis. 'legacy') dibiarkan tak tersentuh.
  }
}

export const reservationLifecycleService = new ReservationLifecycleService();

export interface UpsertReservationFormParams {
  tenantId: string;
  customerId: string;
  chatId: string;
  treatmentCategory?: TreatmentCategory | string | null;
  treatmentDetail?: string | null;
  durationMinutes?: number | null;
  bookingDate?: Date | null;
  rawText?: string;
  purchaseValue?: number;
  babies?: BabyDetail[];
  customerName?: string;
  kecamatan?: string;
  kota?: string;
  kelurahan?: string;
  address?: string;
  source?: string;
}

/**
 * Helper terstandarisasi (DEPRECATED — delegasi ke Canonical Reservation Core).
 * Dipertahankan agar 4 titik auto-capture webhook + tool lama tetap berfungsi
 * sambil mewarisi perbaikan fondasional: pencocokan booking_date (bukan
 * created_at 24 jam naif), idempotent merge, dan auto-konsolidasi duplikat.
 * Kode baru WAJIB memanggil `reservationCoreService.saveReservation()` langsung.
 */
export async function upsertReservationForm(params: UpsertReservationFormParams): Promise<{
  reservation: any;
  isNew: boolean;
  isUpdate: boolean;
}> {
  const { source, ...rest } = params;
  // Auto-capture webhook membawa durasi resmi katalog bila pemanggil tak mengisinya
  // (hanya bila seluruh item dikenali katalog — anti-fabrikasi data).
  if ((rest.durationMinutes == null) && rest.treatmentDetail && rest.treatmentDetail.trim()) {
    try {
      const { treatmentCatalogService } = await import('./treatment-catalog.service');
      const breakdown = treatmentCatalogService.resolveDurationBreakdown(rest.treatmentDetail, rest.tenantId);
      if (breakdown.confident || breakdown.usedExplicitTag) {
        rest.durationMinutes = breakdown.totalMinutes;
      }
    } catch (_scErr2) { logBestEffortError('reservation_lifecycle.best_effort', _scErr2); }
  }
  const { reservationCoreService } = await import('./reservation-core.service');
  // Petakan source lama ke kanal kanonis: admin-outbound & webhook-* → WEBHOOK,
  // V3 tool → AGENT, selain itu → WEBHOOK (idempoten, aman untuk bot).
  const upper = String(source || 'WEBHOOK').toUpperCase();
  const mappedSource = upper.includes('AGENT') || upper.includes('V3_NATIVE')
    ? 'AGENT'
    : upper.includes('ADMIN_PANEL')
      ? 'ADMIN_PANEL'
      : upper.includes('BOT')
        ? 'BOT'
        : 'WEBHOOK';
  const result = await reservationCoreService.saveReservation({
    ...rest,
    source: mappedSource as 'BOT' | 'WEBHOOK' | 'AGENT' | 'ADMIN_PANEL',
    status: 'confirmed',
  });
  return { reservation: result.reservation, isNew: result.isNew, isUpdate: result.isUpdate };
}

/**
 * Helper kanonis (Fase 1.2 audit arsitektur): menangkap form reservasi dari teks mentah
 * webhook inbound. Menggantikan 3 blok duplikat di webhook.route.ts (lines 1280/1354/1465).
 *
 * Alur:
 * 1. Cek apakah raw adalah form reservasi (isReservationFormMessage)
 * 2. Parse struktur (parseReservationText)
 * 3. Cari jam eksplisit dari riwayat (findExplicitTimeFromHistory inline)
 * 4. Resolve nilai treatment untuk CAPI (resolveTreatmentValue)
 * 5. Simpan via reservationCoreService.saveReservation (kanonis, bukan upsertReservationForm DEPRECATED)
 * 6. Fire CAPI InitiateCheckout bila isNew/isUpdate
 */
export interface TryCaptureReservationParams {
  tenantId: string;
  customerId: string;
  chatId: string;
  conversationId?: string;
  raw: string;
  history: Array<{ role: string; content: string }>;
  source: string;
  customer: any;
}

export interface TryCaptureReservationResult {
  captured: boolean;
  isNew?: boolean;
  isUpdate?: boolean;
  parseError?: string;
  missingFields?: string[];
}

export async function tryCaptureReservationFormFromRaw(params: TryCaptureReservationParams): Promise<TryCaptureReservationResult> {
  const { tenantId, customerId, chatId, raw, history, source, customer } = params;
  if (customer?.is_internal_staff) return { captured: false };
  if (!raw || !raw.trim()) return { captured: false };

  const { isReservationFormMessage, parseReservationText } = await import('../utils/reservation-text-parser');
  if (!isReservationFormMessage(raw, { tenantId })) return { captured: false };

  const pr = parseReservationText(raw);
  if (!pr.success || !pr.reservation) {
    return { captured: false, parseError: pr.error, missingFields: pr.missingFields };
  }

  const p = pr.reservation;

  // Cari jam eksplisit dari N pesan terakhir riwayat (inline untuk hindari dep baru)
  const timeRe = /(?:jam|pukul|waktu)\s*(\d{1,2})[.:](\d{2})/g;
  let explicitTime: string | null = null;
  for (let i = history.length - 1; i >= Math.max(0, history.length - 3); i--) {
    const m = timeRe.exec(history[i]?.content || '');
    if (m) { explicitTime = `${m[1].padStart(2, '0')}:${m[2].padStart(2, '0')}:00`; break; }
  }

  // Resolve nilai treatment untuk CAPI (payment > totalPrice > katalog)
  const { resolveTreatmentValue } = await import('./capi.service');
  const initialVal = p.payment?.treatmentPrice || p.payment?.totalPrice || (await resolveTreatmentValue(p.treatmentDetail, tenantId)) || undefined;

  // Hitung bookingDate dengan jam eksplisit WIB (+07:00) jika ada
  const bookingDate = (explicitTime && p.bookingDate)
    ? new Date(p.bookingDate.toISOString().slice(0, 11) + explicitTime + '+07:00')
    : p.bookingDate;

  // Simpan via core kanonis (DEPRECATED upsertReservationForm tidak dipakai lagi)
  const { reservationCoreService } = await import('./reservation-core.service');
  // Map source ke tipe kanonis (sama seperti upsertReservationForm)
  const upper = String(source || 'WEBHOOK').toUpperCase();
  const mappedSource = upper.includes('AGENT') || upper.includes('V3_NATIVE')
    ? 'AGENT'
    : upper.includes('ADMIN_PANEL')
      ? 'ADMIN_PANEL'
      : upper.includes('BOT')
        ? 'BOT'
        : 'WEBHOOK';
  const result = await reservationCoreService.saveReservation({
    tenantId,
    customerId,
    chatId,
    treatmentCategory: p.treatmentCategory,
    treatmentDetail: p.treatmentDetail,
    bookingDate,
    rawText: raw,
    // Fase 1: state maternal dari form WA (usia kehamilan + tahap ibu).
    gestationalWeeks: extractGestationalWeeksFromRawText(p.momProfile?.gestationalWeeks || raw) ?? undefined,
    momStage: p.momProfile?.stage,
    purchaseValue: initialVal,
    babies: p.babies || [],
    customerName: p.name,
    kecamatan: p.kec,
    kota: p.kota,
    // Integritas spasial: p.address = alamat jalan lengkap, DILARANG disalin ke kolom kelurahan.
    kelurahan: undefined,
    address: p.address || undefined,
    source: mappedSource,
  });

  // Fire CAPI InitiateCheckout bila reservasi baru/terupdate
  if (result.isNew || result.isUpdate) {
    try {
      const { fireCapiEvent } = await import('./capi.service');
      fireCapiEvent({
        eventName: 'InitiateCheckout',
        customer,
        tenantId,
        customData: { source, treatment: p.treatmentDetail },
      });
    } catch (_scErr2) { logBestEffortError('reservation_lifecycle.best_effort', _scErr2); }
  }

  // Notifikasi realtime ke Live Chat Dashboard via SSE liveChatHubService
  try {
    const { liveChatHubService } = await import('./live-chat-hub.service');
    const { buildReservationUpdatedPayload } = await import('../domain/livechat-reservation-event');
    let conversationId = params.conversationId || '';
    if (!conversationId) {
      try {
        const { conversationService } = await import('./conversation.service');
        conversationId = (await conversationService.getOrCreateConversation(customerId, tenantId))?.id || '';
      } catch (_scErr3) { logBestEffortError('reservation_lifecycle.best_effort', _scErr3); }
    }
    if (conversationId) {
      await liveChatHubService.publish({
        type: 'conversation.updated',
        tenantId,
        payload: buildReservationUpdatedPayload({
          conversationId,
          customerId,
          reservation: result.reservation ?? null,
          isNew: result.isNew,
          isUpdate: result.isUpdate,
        }),
      });
    }
  } catch (err: any) {
    console.warn('[RESERVATION LIFECYCLE] Failed to publish liveChatHub event:', err?.message);
  }

  return { captured: true, isNew: result.isNew, isUpdate: result.isUpdate };
}