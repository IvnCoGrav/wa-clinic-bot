import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  mapChildrenToBabyInputs,
  isChildSelected,
  toggleChildSelection,
  resolveBabiesOnCustomerSelect,
  shouldApplyHydratedBabies,
  claimCustomerDetailFetch,
  releaseCustomerDetailFetch,
} from '../../packages/admin-dashboard/src/utils/reservationChildPrefill';

const children = [
  { name: 'Audrey', current_age: '11 bulan 21 hari', raw_age_text: '11 bln' },
  { name: '  Ahan  ', raw_age_text: '3 bulan' },
  { name: '', current_age: '2 bulan' },
];

describe('reservationChildPrefill — data anak reusable (KNOWN #340)', () => {
  it('memetakan children menjadi input nama + usia, mengabaikan nama kosong', () => {
    const out = mapChildrenToBabyInputs(children as any);
    expect(out).toEqual([
      { name: 'Audrey', ageText: '11 bulan 21 hari' },
      { name: 'Ahan', ageText: '3 bulan' },
    ]);
  });

  it('children kosong / bukan array → array kosong', () => {
    expect(mapChildrenToBabyInputs(null)).toEqual([]);
    expect(mapChildrenToBabyInputs(undefined)).toEqual([]);
    expect(mapChildrenToBabyInputs({} as any)).toEqual([]);
  });

  it('isChildSelected tidak sensitif huruf & spasi', () => {
    expect(isChildSelected([{ name: 'audrey', ageText: 'x' }], children[0] as any)).toBe(true);
    expect(isChildSelected([{ name: 'Ahan', ageText: 'x' }], children[1] as any)).toBe(true);
    expect(isChildSelected([{ name: 'Budi', ageText: 'x' }], children[0] as any)).toBe(false);
  });

  it('toggle menambah anak yang belum dipilih', () => {
    const out = toggleChildSelection([], children[0] as any);
    expect(out).toEqual([{ name: 'Audrey', ageText: '11 bulan 21 hari' }]);
  });

  it('toggle menghapus anak yang sudah dipilih', () => {
    const out = toggleChildSelection([{ name: 'Audrey', ageText: 'x' }], children[0] as any);
    expect(out).toEqual([]);
  });
});

describe('[ISU-1B] pemilihan customer langsung mengisi babies dari payload daftar', () => {
  const listChildren = [
    { name: 'Audrey', current_age: '11 bulan 21 hari', raw_age_text: '11 bln' },
    { name: 'Ahan', raw_age_text: '3 bulan' },
  ];

  it('c.children ada → babies terisi dari daftar dan touched=true', () => {
    const out = resolveBabiesOnCustomerSelect(listChildren as any, null);
    expect(out).toEqual({
      babies: [
        { name: 'Audrey', ageText: '11 bulan 21 hari' },
        { name: 'Ahan', ageText: '3 bulan' },
      ],
      touched: true,
    });
  });

  it('c.children kosong → prefill awal (initialBabies) dipakai', () => {
    const out = resolveBabiesOnCustomerSelect([], [{ name: 'Chat Anak', ageText: '5 bulan' }]);
    expect(out).toEqual({ babies: [{ name: 'Chat Anak', ageText: '5 bulan' }], touched: true });
  });

  it('keduanya kosong/tidak ada → null (efek hidrasi yang mengisi)', () => {
    expect(resolveBabiesOnCustomerSelect(undefined, undefined)).toBeNull();
    expect(resolveBabiesOnCustomerSelect([], [])).toBeNull();
    expect(resolveBabiesOnCustomerSelect([{ name: '  ' } as any], null)).toBeNull();
  });
});

describe('[ISU-1B] hidrasi deterministik: touched menang, gagal boleh retry', () => {
  const mapped = [{ name: 'Audrey', ageText: '11 bulan' }];

  it('belum disentuh + mapped ada → terapkan', () => {
    expect(shouldApplyHydratedBabies(false, mapped)).toBe(true);
  });

  it('sudah disentuh user → jangan timpa (termasuk saat user mengosongkan daftar)', () => {
    expect(shouldApplyHydratedBabies(true, mapped)).toBe(false);
  });

  it('mapped kosong → tidak ada yang diterapkan', () => {
    expect(shouldApplyHydratedBabies(false, [])).toBe(false);
  });

  it('guard fetch: klaim sekali per customer; release yang salah tidak melepas klaim lain', () => {
    const ref: { current: string | null } = { current: null };
    expect(claimCustomerDetailFetch(ref, 'cust-a')).toBe(true);
    expect(claimCustomerDetailFetch(ref, 'cust-a')).toBe(false);
    releaseCustomerDetailFetch(ref, 'cust-b');
    expect(ref.current).toBe('cust-a');
    expect(claimCustomerDetailFetch(ref, 'cust-a')).toBe(false);
  });

  it('hidrasi gagal lalu retry berhasil: release melepas klaim sehingga klaim ulang diterima', () => {
    const ref: { current: string | null } = { current: null };
    // Percobaan 1: klaim, fetch gagal → release (perilaku .catch modal).
    expect(claimCustomerDetailFetch(ref, 'cust-a')).toBe(true);
    releaseCustomerDetailFetch(ref, 'cust-a');
    // Percobaan 2 (retry): klaim diterima lagi.
    expect(claimCustomerDetailFetch(ref, 'cust-a')).toBe(true);
    // Customer berikutnya tetap bisa diklaim bergantian.
    expect(claimCustomerDetailFetch(ref, 'cust-b')).toBe(true);
  });
});

describe('[ISU-1B] kontrak sumber CreateReservationModal (pola repo untuk UI tanpa render-test)', () => {
  const content = readFileSync(
    join(process.cwd(), 'packages/admin-dashboard/src/components/calendar/CreateReservationModal.tsx'),
    'utf8'
  ).replace(/\r\n/g, '\n');

  it('memakai babiesTouchedRef + helper hidrasi/seleksi, bukan guard prev.length', () => {
    expect(content).toContain('const babiesTouchedRef = useRef(false);');
    expect(content).toContain('shouldApplyHydratedBabies(babiesTouchedRef.current, mapped)');
    expect(content).toContain('resolveBabiesOnCustomerSelect(c.children, initialBabies)');
    expect(content).not.toContain('prev.length > 0 ? prev : mapped');
  });

  it('catch fetch detail melepas guard agar boleh retry', () => {
    expect(content).toContain('releaseCustomerDetailFetch(customerDetailFetchRef, customerId)');
  });

  it('edit/tambah anak manual menandai touched', () => {
    expect(content).toContain('const handleAddBaby = () => {\n    babiesTouchedRef.current = true;');
    expect(content).toContain('const handleUpdateBaby = (idx: number, field: \'name\' | \'ageText\', val: string) => {\n    babiesTouchedRef.current = true;');
  });

  it('dropdown pencarian memakai pageSize 20 + teks batas hasil', () => {
    expect(content).toContain("pageSize: '20'");
    expect(content).toContain('Menampilkan 20 hasil pertama — ketik lebih spesifik');
    expect(content).toContain('customerResults.length >= 20');
  });
});
