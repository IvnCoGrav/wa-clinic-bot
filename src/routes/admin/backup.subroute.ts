import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DEFAULT_TENANT_ID } from '../../config/tenant';
import { backupService } from '../../services/backup.service';
import { auditService } from '../../services/audit.service';
import {
  sanitizeBackupFileName,
  ensureBackupDirectory,
  BACKUP_STORAGE_DIR,
} from '../../utils/backup-file';
import { resolveSessionTenantId } from './route-helpers';
import { logRouteError } from '../shared/route-error-logger';

export async function backupAdminRoutes(fastify: FastifyInstance) {
  /**
   * GET /api/admin/backup/list
   * Mengambil daftar riwayat backup lokal dan Google Drive
   */
  fastify.get(
    '/api/admin/backup/list',
    async (request: FastifyRequest<{ Querystring: { tenantId?: string } }>, reply: FastifyReply) => {
      try {
        const tenantId = resolveSessionTenantId(request);
        const backups = await backupService.listAllBackups(tenantId);
        return reply.status(200).send({
          success: true,
          data: { backups },
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.backup');
        return reply.status(500).send({ success: false, error: err?.message });
      }
    }
  );

  /**
   * POST /api/admin/backup/create
   * Membuat backup database baru dan opsi upload ke Google Drive
   */
  fastify.post(
    '/api/admin/backup/create',
    async (
      request: FastifyRequest<{
        Body: { uploadToDrive?: boolean; tenantId?: string; scope?: 'tenant' | 'global' };
      }>,
      reply: FastifyReply
    ) => {
      try {
        const tenantId = resolveSessionTenantId(request);
        const uploadToDrive = Boolean(request.body?.uploadToDrive);
        // Dump global hanya untuk operator (API key root/admin session), bukan sesi staf.
        const scope: 'tenant' | 'global' =
          request.body?.scope === 'global' && !(request as any).staffRole ? 'global' : 'tenant';

        const dump = await backupService.createDatabaseDump(tenantId, { scope });
        let driveFile = null;

        if (uploadToDrive) {
          driveFile = await backupService.uploadToGoogleDrive(tenantId, dump.filePath);
        }

        await auditService.logAdminAction({
          apiKey: (request.headers['x-api-key'] as string) || 'admin_session',
          adminIdentity: 'ADMIN',
          action: 'CREATE_DATABASE_BACKUP',
          payload: { fileName: dump.fileName, sizeBytes: dump.sizeBytes, uploadedToDrive: Boolean(driveFile), scope },
          tenantId,
        });

        return reply.status(200).send({
          success: true,
          message: 'Backup database berhasil dibuat.',
          data: {
            fileName: dump.fileName,
            sizeBytes: dump.sizeBytes,
            driveFile,
          },
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.backup');
        return reply.status(500).send({ success: false, error: err?.message });
      }
    }
  );

  /**
   * GET /api/admin/backup/download/:fileName
   * Mengunduh file backup .sql.gz ke laptop/komputer admin
   */
  fastify.get(
    '/api/admin/backup/download/:fileName',
    async (
      request: FastifyRequest<{
        Params: { fileName: string };
      }>,
      reply: FastifyReply
    ) => {
      try {
        const fileName = sanitizeBackupFileName(request.params.fileName);
        const filePath = path.join(BACKUP_STORAGE_DIR, fileName);

        if (!fs.existsSync(filePath)) {
          return reply.status(404).send({
            success: false,
            error: `File backup ${fileName} tidak ditemukan di server.`,
          });
        }

        const stat = fs.statSync(filePath);
        const stream = fs.createReadStream(filePath);

        reply.header('Content-Type', 'application/gzip');
        reply.header('Content-Disposition', `attachment; filename="${fileName}"`);
        reply.header('Content-Length', stat.size);

        return reply.send(stream);
      } catch (err: any) {
        return reply.status(400).send({ success: false, error: err?.message });
      }
    }
  );

  /**
   * POST /api/admin/backup/upload-drive
   * Mengunggah file backup lokal yang ada ke Google Drive
   */
  fastify.post(
    '/api/admin/backup/upload-drive',
    async (
      request: FastifyRequest<{
        Body: { fileName: string; tenantId?: string };
      }>,
      reply: FastifyReply
    ) => {
      try {
        const tenantId = resolveSessionTenantId(request);
        const fileName = sanitizeBackupFileName(request.body?.fileName || '');
        const filePath = path.join(BACKUP_STORAGE_DIR, fileName);

        if (!fs.existsSync(filePath)) {
          return reply.status(404).send({
            success: false,
            error: `File backup ${fileName} tidak ditemukan di server.`,
          });
        }

        const driveFile = await backupService.uploadToGoogleDrive(tenantId, filePath);

        return reply.status(200).send({
          success: true,
          message: `File ${fileName} berhasil diunggah ke Google Drive.`,
          data: { driveFile },
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.backup');
        return reply.status(500).send({ success: false, error: err?.message });
      }
    }
  );

  /**
   * POST /api/admin/backup/upload-file
   * Mengunggah file backup .sql.gz / .sql dari komputer lokal ke server
   */
  fastify.post(
    '/api/admin/backup/upload-file',
    {
      bodyLimit: 50 * 1024 * 1024, // 50MB body limit untuk file dump database
    },
    async (
      request: FastifyRequest<{
        Body: { fileName: string; fileBase64: string; tenantId?: string };
      }>,
      reply: FastifyReply
    ) => {
      try {
        const tenantId = resolveSessionTenantId(request);
        const rawFileName = request.body?.fileName || '';
        const base64Data = request.body?.fileBase64 || '';

        if (!rawFileName || !base64Data) {
          return reply.status(400).send({
            success: false,
            error: 'Nama file dan konten data backup wajib diisi.',
          });
        }

        const fileName = sanitizeBackupFileName(rawFileName);
        ensureBackupDirectory();
        const filePath = path.join(BACKUP_STORAGE_DIR, fileName);

        if (fs.existsSync(filePath)) {
          return reply.status(409).send({ success: false, error: 'File backup dengan nama itu sudah ada.' });
        }

        const cleanB64 = base64Data.replace(/^data:.*?;base64,/, '');
        const fileBuffer = Buffer.from(cleanB64, 'base64');

        const isGzip = fileBuffer.length >= 2 && fileBuffer[0] === 0x1f && fileBuffer[1] === 0x8b;
        const isEncrypted = fileBuffer.length >= 4 && fileBuffer.subarray(0, 4).toString('ascii') === 'ENC1';
        if (!isGzip && !isEncrypted) {
          return reply.status(400).send({
            success: false,
            error: 'File backup harus gzip (.gz) atau terenkripsi ENC1; dump plaintext ditolak.',
          });
        }

        // Tulis atomik: file sementara + rename, agar upload gagal tidak
        // meninggalkan file setengah jadi dengan nama final.
        const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
        fs.writeFileSync(tmpPath, fileBuffer);
        fs.renameSync(tmpPath, filePath);

        await auditService.logAdminAction({
          apiKey: (request.headers['x-api-key'] as string) || 'admin_session',
          adminIdentity: 'ADMIN',
          action: 'CREATE_DATABASE_BACKUP',
          payload: { fileName, sizeBytes: fileBuffer.length, uploadedViaFile: true },
          tenantId,
        });

        return reply.status(200).send({
          success: true,
          message: `File backup ${fileName} berhasil diunggah ke server.`,
          data: {
            fileName,
            sizeBytes: fileBuffer.length,
          },
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.backup');
        return reply.status(500).send({ success: false, error: err?.message });
      }
    }
  );

  /**
   * POST /api/admin/backup/restore
   * Restore database dari file backup .sql.gz
   */
  fastify.post(
    '/api/admin/backup/restore',
    async (
      request: FastifyRequest<{
        Body: { fileName: string; tenantId?: string; force?: boolean };
      }>,
      reply: FastifyReply
    ) => {
      try {
        const tenantId = resolveSessionTenantId(request);
        const force = Boolean(request.body?.force);
        const fileName = sanitizeBackupFileName(request.body?.fileName || '');
        const filePath = path.join(BACKUP_STORAGE_DIR, fileName);

        if (!fs.existsSync(filePath)) {
          return reply.status(404).send({
            success: false,
            error: `File backup ${fileName} tidak ditemukan di server.`,
          });
        }

        const result = await backupService.restoreDatabaseFromDump(filePath, tenantId, { force });

        if (!result.success) {
          return reply.status(422).send({
            success: false,
            message: result.message,
            data: { tablesRestored: result.tablesRestored },
          });
        }

        return reply.status(200).send({
          success: true,
          message: result.message,
          data: { tablesRestored: result.tablesRestored },
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.backup');
        return reply.status(500).send({ success: false, error: err?.message });
      }
    }
  );
}
