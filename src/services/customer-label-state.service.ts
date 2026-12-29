import { prisma } from '../db/client';
import { logBestEffortError } from '../utils/safe-catch';
import { resolveSystemFlagTargets, type LabelNameRow } from '../domain/label-flags';

type ApplyLabelAssociationRowChangeArgs = {
  customerId: string;
  labelId: string;
  added: boolean;
};

type SyncFlagsToRowsArgs = {
  tenantId: string;
  customerId: string;
  isHoldLabeled?: boolean;
  isAdminLabeled?: boolean;
  holdLabelId?: string | null;
  adminLabelId?: string | null;
};

class CustomerLabelStateService {
  private labelStateLocks = new Map<string, Promise<unknown>>();

  async runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.labelStateLocks.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(fn);
    const settled = run.catch(() => undefined);
    this.labelStateLocks.set(key, settled);
    try {
      return await run;
    } finally {
      if (this.labelStateLocks.get(key) === settled) {
        this.labelStateLocks.delete(key);
      }
    }
  }

  async applyLabelAssociationRowChange({
    customerId,
    labelId,
    added,
  }: ApplyLabelAssociationRowChangeArgs): Promise<void> {
    if (added) {
      await prisma.customerLabel.upsert({
        where: {
          customer_id_label_id: {
            customer_id: customerId,
            label_id: labelId,
          },
        },
        update: {},
        create: {
          customer_id: customerId,
          label_id: labelId,
        },
      });
      return;
    }

    await prisma.customerLabel.deleteMany({
      where: {
        customer_id: customerId,
        label_id: labelId,
      },
    });
  }

  async syncFlagsToRows({
    tenantId,
    customerId,
    isHoldLabeled,
    isAdminLabeled,
    holdLabelId,
    adminLabelId,
  }: SyncFlagsToRowsArgs): Promise<void> {
    try {
      const labels = (await prisma.label.findMany({
        where: { tenant_id: tenantId },
        select: { id: true, name: true },
      })) as LabelNameRow[];

      const targets = resolveSystemFlagTargets(labels, {
        holdLabelId,
        adminLabelId,
      });

      if (isHoldLabeled !== undefined) {
        if (isHoldLabeled) {
          if (!targets.holdTargetId) {
            console.warn(
              `[LABEL STATE] label Hold tidak ditemukan untuk tenant ${tenantId}, skip upsert row hold (customer=${customerId})`
            );
          } else {
            try {
              await this.applyLabelAssociationRowChange({
                customerId,
                labelId: targets.holdTargetId,
                added: true,
              });
            } catch (err) {
              logBestEffortError('customerLabelState.syncFlagsToRows.upsertHold', err, {
                tenantId,
                customerId,
                labelId: targets.holdTargetId,
              });
            }
          }
        } else if (targets.holdLabelIds.length > 0) {
          try {
            await prisma.customerLabel.deleteMany({
              where: {
                customer_id: customerId,
                label_id: { in: targets.holdLabelIds },
              },
            });
          } catch (err) {
            logBestEffortError('customerLabelState.syncFlagsToRows.deleteHold', err, {
              tenantId,
              customerId,
              labelIds: targets.holdLabelIds,
            });
          }
        }
      }

      if (isAdminLabeled !== undefined) {
        if (isAdminLabeled) {
          if (!targets.adminTargetId) {
            console.warn(
              `[LABEL STATE] label Admin tidak ditemukan untuk tenant ${tenantId}, skip upsert row admin (customer=${customerId})`
            );
          } else {
            try {
              await this.applyLabelAssociationRowChange({
                customerId,
                labelId: targets.adminTargetId,
                added: true,
              });
            } catch (err) {
              logBestEffortError('customerLabelState.syncFlagsToRows.upsertAdmin', err, {
                tenantId,
                customerId,
                labelId: targets.adminTargetId,
              });
            }
          }
        } else if (targets.adminLabelIds.length > 0) {
          try {
            await prisma.customerLabel.deleteMany({
              where: {
                customer_id: customerId,
                label_id: { in: targets.adminLabelIds },
              },
            });
          } catch (err) {
            logBestEffortError('customerLabelState.syncFlagsToRows.deleteAdmin', err, {
              tenantId,
              customerId,
              labelIds: targets.adminLabelIds,
            });
          }
        }
      }
    } catch (err) {
      logBestEffortError('customerLabelState.syncFlagsToRows', err, {
        tenantId,
        customerId,
        isHoldLabeled,
        isAdminLabeled,
      });
    }
  }
}

export const customerLabelStateService = new CustomerLabelStateService();
