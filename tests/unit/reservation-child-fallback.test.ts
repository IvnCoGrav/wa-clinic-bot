import { describe, it, expect, beforeEach } from 'vitest';
import {
  SheetsSyncService,
  SheetsSyncStore,
  SheetsConfigRow,
  ReservationForSheets,
  OutboxRow,
} from '../../src/services/sheets/sheets-sync.service';
import {
  SheetsGateway,
  EnsureMonthlyTabParams,
  EnsureMonthlyTabResult,
  AppendRowParams,
  AppendRowResult,
  UpdateCellsParams,
} from '../../src/services/sheets/sheets-client';
import { selectTaskChildren } from '../../src/domain/child-display';
import { selectTaskChildren as selectTaskChildrenViaService } from '../../src/services/staff-reservation.service';

/**
 * [ISU-1B] Fallback baca anak untuk Sheets: anak reservasi adalah kebenaran,
 * anak profil customer hanya dipakai bila reservasi lama belum mengaitkan
 * anak. Adversarial: prioritas, ghost, dan duplikat case-insensitive.
 */

class FakeGateway implements SheetsGateway {
  public appended: AppendRowParams[] = [];
  private nextRow = 2;

  async ensureMonthlyTab(p: EnsureMonthlyTabParams): Promise<EnsureMonthlyTabResult> {
    return { tabName: p.tabName, created: true };
  }
  async appendRow(p: AppendRowParams): Promise<AppendRowResult> {
    this.appended.push(p);
    return { rowIndex: this.nextRow++ };
  }
  async updateCells(_p: UpdateCellsParams): Promise<void> {}
  async setCellNote(_p: any): Promise<void> {}
}

class MemoryStore implements SheetsSyncStore {
  public config: SheetsConfigRow | null = null;
  public reservations = new Map<string, ReservationForSheets>();

  async getConfig(): Promise<SheetsConfigRow | null> { return this.config; }
  async getReservation(id: string): Promise<ReservationForSheets | null> {
    return this.reservations.get(id) ?? null;
  }
  async saveRowRef(): Promise<void> {}
  async upsertOutbox(): Promise<void> {}
  async listPending(): Promise<OutboxRow[]> { return []; }
  async markDone(): Promise<void> {}
  async markFailed(): Promise<void> {}
  async reschedule(): Promise<void> {}
  async incrementAttempt(): Promise<void> {}
}

const TENANT = 'default-tenant';

function makeConfig(): SheetsConfigRow {
  return {
    tenant_id: TENANT,
    is_enabled: true,
    file_base_name: 'Rekapan Pasien',
    master_spreadsheet_id: 'sheet-2026',
    yearly_file_ids: { '2026': 'sheet-2026' },
    month_tab_names: ['Jan', 'Feb', 'Mar', 'April', 'Mei', 'Juni', 'Juli', 'Aug', 'Sept', 'okt', 'Nov', 'Des'],
    template_sheet_name: '_TEMPLATE',
  };
}

type ChildRow = { name: string | null; raw_age_text: string | null; age_months_at_registration: number | null };

function makeReservation(over: Partial<ReservationForSheets> = {}): ReservationForSheets {
  return {
    id: 'res-1',
    tenant_id: TENANT,
    booking_date: new Date('2026-10-01T03:00:00Z'),
    treatment_detail: 'Pijat Pulih Ceria',
    treatment_category: 'BABY',
    purchase_value: 135000,
    delivery_fee: 15000,
    discount_amount: 0,
    payment_method: null,
    is_repeat_order: false,
    status: 'completed',
    raw_text: 'Batuk pilek',
    sheets_spreadsheet_id: null,
    sheets_tab_name: null,
    sheets_row_index: null,
    customer: { name: 'Bunda Tere', kelurahan: 'tenggilis', kecamatan: 'tenggilis', kota: 'surabaya', ongkir: 15000, children: [] },
    children: [],
    assigned_staff: null,
    ...over,
  };
}

describe('[ISU-1B] Sheets — fallback anak: reservasi kosong → pakai anak profil customer', () => {
  let svc: SheetsSyncService;
  let gw: FakeGateway;
  let store: MemoryStore;

  beforeEach(() => {
    svc = new SheetsSyncService();
    gw = new FakeGateway();
    store = new MemoryStore();
    store.config = makeConfig();
    svc.setGateway(gw);
    svc.setStore(store);
  });

  const custChild = (name: string): ChildRow => ({ name, raw_age_text: '2 tahun', age_months_at_registration: 24 });

  it('reservation.children kosong + customer.children ada → kolom Bayi (E) memakai nama anak customer', async () => {
    store.reservations.set('res-1', makeReservation({
      children: [],
      customer: { name: 'Bunda Tere', kelurahan: 'tenggilis', kecamatan: 'tenggilis', kota: 'surabaya', ongkir: 15000, children: [custChild('Budi')] },
    }));
    await svc.syncReservation('res-1', TENANT);
    expect(gw.appended).toHaveLength(1);
    expect(gw.appended[0].row[4]).toBe('Budi');
  });

  it('children reservation ada → prioritas reservation, anak profil lain tidak bocor', async () => {
    store.reservations.set('res-1', makeReservation({
      children: [{ name: 'Ani', raw_age_text: '6 bulan', age_months_at_registration: 6 }],
      customer: { name: 'Bunda Tere', kelurahan: 'tenggilis', kecamatan: 'tenggilis', kota: 'surabaya', ongkir: 15000, children: [custChild('Budi'), custChild('Ani')] },
    }));
    await svc.syncReservation('res-1', TENANT);
    expect(gw.appended[0].row[4]).toBe('Ani');
  });

  it('nama ghost ("Bayi 1") difilter formatter → kolom Bayi kosong', async () => {
    store.reservations.set('res-1', makeReservation({
      children: [{ name: 'Bayi 1', raw_age_text: '6 bulan', age_months_at_registration: 6 }],
    }));
    await svc.syncReservation('res-1', TENANT);
    // Formatter memakai '-' sebagai sel kosong kanonis.
    expect(gw.appended[0].row[4]).toBe('-');
  });

  it('duplikat case-insensitive di profil customer → satu nama (pertama menang)', async () => {
    store.reservations.set('res-1', makeReservation({
      children: [],
      customer: { name: 'Bunda Tere', kelurahan: 'tenggilis', kecamatan: 'tenggilis', kota: 'surabaya', ongkir: 15000, children: [custChild('Budi'), custChild('budi'), custChild('  BUDI ')] },
    }));
    await svc.syncReservation('res-1', TENANT);
    expect(gw.appended[0].row[4]).toBe('Budi');
  });

  it('kedua sumber kosong → kolom Bayi kosong (tidak throw)', async () => {
    store.reservations.set('res-1', makeReservation({ children: [] }));
    await svc.syncReservation('res-1', TENANT);
    expect(gw.appended[0].row[4]).toBe('-');
  });
});

describe('[ISU-1B] selectTaskChildren — seam domain & re-export service identik', () => {
  it('ekspor lama dari staff-reservation.service adalah fungsi yang sama', () => {
    expect(selectTaskChildrenViaService).toBe(selectTaskChildren);
  });

  it('dedupe case-insensitive + collapse spasi', () => {
    const out = selectTaskChildren(
      [{ name: '  Ani  Saputra ' }, { name: 'ani saputra' }],
      [{ name: 'Budi' }]
    );
    expect(out.map((c) => c.name)).toEqual(['Ani  Saputra']);
  });

  it('reservasi hanya berisi nama kosong → fallback ke anak customer', () => {
    const out = selectTaskChildren([{ name: '   ' }], [{ name: 'Budi' }]);
    expect(out.map((c) => c.name)).toEqual(['Budi']);
  });
});
