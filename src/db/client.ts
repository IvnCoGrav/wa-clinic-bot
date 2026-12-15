import { PrismaClient } from '@prisma/client';
import { attachPrismaLogBridge } from './prisma-log-bridge';

// Singleton pattern untuk Prisma Client
const globalForPrisma = global as unknown as { prisma: PrismaClient };

const prismaLogConfig: any[] = [
  { emit: 'event', level: 'error' },
  { emit: 'event', level: 'warn' },
];
if (process.env.NODE_ENV === 'development') {
  prismaLogConfig.push({ emit: 'stdout', level: 'query' });
}

export const prisma =
  globalForPrisma.prisma ||
  new PrismaClient({
    log: prismaLogConfig,
  });

attachPrismaLogBridge(prisma);

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;
