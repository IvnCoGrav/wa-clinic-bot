import { prisma } from '../src/db/client';
import {
  extractProviderTimestampFromPayloadRaw,
  runRepairStaleMessageTimestampsCli,
} from '../src/scripts/repair-stale-message-timestamps';

export { extractProviderTimestampFromPayloadRaw };

const argv1Norm = (process.argv[1] || '').replace(/\\/g, '/');
const isDirectRun =
  argv1Norm.endsWith('scripts/repair-stale-message-timestamps.ts') &&
  !argv1Norm.endsWith('src/scripts/repair-stale-message-timestamps.ts');
if (isDirectRun) {
  runRepairStaleMessageTimestampsCli()
    .catch((e) => {
      console.error('Error repair-stale-message-timestamps:', e);
      process.exit(2);
    })
    .finally(() => prisma.$disconnect());
}
