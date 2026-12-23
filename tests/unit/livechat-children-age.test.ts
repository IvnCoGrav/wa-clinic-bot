import { describe, it, expect } from 'vitest';
import { serializeLiveChatConversation } from '../../src/services/live-chat.serializer';
import { computeCurrentAge } from '../../src/utils/age-calculator';
import { pickChildAgeText, mapBabyForInvoice } from '../../packages/admin-dashboard/src/utils/childAge';

function convWithChild(child: any) {
  return {
    id: 'conv-1',
    customer_id: 'cust-1',
    current_state: 'INITIAL',
    updated_at: new Date(),
    messages: [],
    customer: {
      id: 'cust-1',
      name: 'Bunda Syarifa',
      phone: '628993868131',
      kelurahan: 'Tebel',
      kecamatan: 'Gedangan',
      kota: 'Sidoarjo',
      children: [child],
      reservations: [
        {
          id: 'res-1',
          status: 'confirmed',
          booking_date: new Date(Date.now() + 2 * 60 * 60 * 1000),
          treatment_category: 'BABY',
          treatment_detail: 'Kala Baby — Pijat Ceria',
        },
      ],
    },
  };
}

describe('LiveChat children age (ISU-1C / Fase 4)', () => {
  it('birth_date valid → current_age terisi (sumber kebenaran computeCurrentAge)', () => {
    // 2 tahun lalu dari "hari ini" → current_age mengandung "2 tahun"
    const twoYearsAgo = new Date();
    twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);
    twoYearsAgo.setMonth(twoYearsAgo.getMonth() - 1);

    const out: any = serializeLiveChatConversation(convWithChild({
      id: 'ch-1', name: 'Nadira', birth_date: twoYearsAgo, raw_age_text: '2 tahun', created_at: new Date('2025-01-01'),
    }));
    const child = out.activeConfirmedReservation.customer.children[0];
    expect(child.current_age).toBeTruthy();
    // Harus konsisten dengan seam kanonis (bukan angka hardcode rapuh)
    expect(child.current_age).toBe(computeCurrentAge({
      birthDate: twoYearsAgo,
      ageMonthsAtRegistration: null,
      registeredAt: new Date('2025-01-01'),
      rawAgeText: '2 tahun',
    }));
    // Field lama tetap ada
    expect(child.id).toBe('ch-1');
    expect(child.name).toBe('Nadira');
    expect(child.raw_age_text).toBe('2 tahun');
  });

  it('birth_date null + raw_age_text + created_at → usia dari registrasi (bertambah)', () => {
    // Terdaftar 6 bulan lalu dengan usia 2 tahun → sekarang ~2 tahun 6 bulan
    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);

    const out: any = serializeLiveChatConversation(convWithChild({
      id: 'ch-2', name: 'Azzam', birth_date: null, age_months_at_registration: null,
      raw_age_text: '2 tahun', created_at: sixMonthsAgo,
    }));
    const child = out.activeConfirmedReservation.customer.children[0];
    const expected = computeCurrentAge({
      birthDate: null,
      ageMonthsAtRegistration: null,
      registeredAt: sixMonthsAgo,
      rawAgeText: '2 tahun',
    });
    expect(expected).toBeTruthy();
    expect(child.current_age).toBe(expected);
    expect(child.raw_age_text).toBe('2 tahun');
    expect(child.name).toBe('Azzam');
  });

  it('semua null → current_age kosong string, raw_age_text tetap ada (field lama dipertahankan)', () => {
    const out: any = serializeLiveChatConversation(convWithChild({
      id: 'ch-3', name: 'Tanpa Umur', birth_date: null, age_months_at_registration: null,
      raw_age_text: null, created_at: null,
    }));
    const child = out.activeConfirmedReservation.customer.children[0];
    expect(child.current_age).toBe('');
    // field lama tetap ada
    expect(child.raw_age_text).toBeNull();
    expect(child.id).toBe('ch-3');
    expect(child.name).toBe('Tanpa Umur');
  });

  it('serializer mempertahankan field lama (spread) termasuk field ekstra', () => {
    const out: any = serializeLiveChatConversation(convWithChild({
      id: 'ch-4', name: 'Lengkap', birth_date: null, raw_age_text: '6 bulan',
      created_at: new Date('2026-01-01'), age_months_at_registration: 6,
      birth_date_source: 'estimated', custom_flag: 'keep-me',
    }));
    const child = out.activeConfirmedReservation.customer.children[0];
    expect(child.id).toBe('ch-4');
    expect(child.name).toBe('Lengkap');
    expect(child.raw_age_text).toBe('6 bulan');
    expect(child.age_months_at_registration).toBe(6);
    expect(child.birth_date_source).toBe('estimated');
    // field ekstra non-standar tetap dipertahankan (spread)
    expect((child as any).custom_flag).toBe('keep-me');
    expect(typeof child.current_age).toBe('string');
  });

  it('composer memilih current_age saat keduanya berbeda (current_age didahulukan)', () => {
    const baby = {
      name: 'Nadira',
      current_age: '2 tahun 3 bulan',
      age: '1 tahun',
      ageText: '1 tahun 2 bulan',
      raw_age_text: '1 tahun',
    };
    expect(pickChildAgeText(baby)).toBe('2 tahun 3 bulan');
    expect(mapBabyForInvoice(baby)).toEqual({ name: 'Nadira', ageText: '2 tahun 3 bulan' });

    // fallback tetap jalan jika current_age kosong
    expect(pickChildAgeText({ age: '9 bulan', raw_age_text: '8 bulan' })).toBe('9 bulan');
    expect(pickChildAgeText({ raw_age_text: '8 bulan' })).toBe('8 bulan');
    expect(pickChildAgeText({})).toBe('');
  });
});
