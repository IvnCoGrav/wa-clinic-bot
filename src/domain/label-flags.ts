import { isBypassLabelName } from '../utils/contact-policy';

export type InternalLabelFlagClass = {
  isHold: boolean;
  isAdmin: boolean;
};

export type LabelNameRow = {
  id: string;
  name: string;
};

export type SystemFlagTargets = {
  holdLabelIds: string[];
  adminLabelIds: string[];
  holdTargetId: string | null;
  adminTargetId: string | null;
};

function normalizeLabelName(name: string): string {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function rankAdminName(name: string): number {
  const norm = normalizeLabelName(name);
  if (norm === 'admin cs') return 0;
  if (norm === 'admin') return 1;
  if (norm.includes('admin')) return 2;
  return 3;
}

function sortIds(ids: string[]): string[] {
  return [...ids].sort((a, b) => a.localeCompare(b));
}

/** Klasifikasi semantik flag dari nama label internal DB (deterministik, pure). */
export function classifyInternalLabelFlags(name: string): InternalLabelFlagClass {
  const norm = normalizeLabelName(name);
  return {
    isHold: norm === 'hold',
    isAdmin: isBypassLabelName(name) || norm.includes('admin'),
  };
}

/** Agregasi OR dari daftar nama label. */
export function deriveLabelFlagsFromNames(names: string[]): InternalLabelFlagClass {
  let isHold = false;
  let isAdmin = false;
  for (const name of names) {
    const flags = classifyInternalLabelFlags(name);
    isHold = isHold || flags.isHold;
    isAdmin = isAdmin || flags.isAdmin;
    if (isHold && isAdmin) break;
  }
  return { isHold, isAdmin };
}

export function resolveSystemFlagTargets(
  labels: LabelNameRow[],
  opts?: { holdLabelId?: string | null; adminLabelId?: string | null }
): SystemFlagTargets {
  const holdLabels = labels.filter((l) => classifyInternalLabelFlags(l.name).isHold);
  const adminLabels = labels.filter((l) => classifyInternalLabelFlags(l.name).isAdmin);

  const holdLabelIds = sortIds(holdLabels.map((l) => l.id));
  const adminLabelIds = sortIds(adminLabels.map((l) => l.id));

  const holdIdSet = new Set(holdLabelIds);
  const adminIdSet = new Set(adminLabelIds);

  let holdTargetId: string | null = null;
  if (opts?.holdLabelId && holdIdSet.has(opts.holdLabelId)) {
    holdTargetId = opts.holdLabelId;
  } else {
    const exact = holdLabels.find((l) => normalizeLabelName(l.name) === 'hold');
    if (exact) {
      holdTargetId = exact.id;
    } else if (holdLabels.length > 0) {
      holdTargetId = [...holdLabels].sort((a, b) => a.id.localeCompare(b.id))[0].id;
    }
  }

  let adminTargetId: string | null = null;
  if (opts?.adminLabelId && adminIdSet.has(opts.adminLabelId)) {
    adminTargetId = opts.adminLabelId;
  } else if (adminLabels.length > 0) {
    const ranked = [...adminLabels].sort((a, b) => {
      const ra = rankAdminName(a.name);
      const rb = rankAdminName(b.name);
      if (ra !== rb) return ra - rb;
      return a.id.localeCompare(b.id);
    });
    adminTargetId = ranked[0].id;
  }

  return { holdLabelIds, adminLabelIds, holdTargetId, adminTargetId };
}
