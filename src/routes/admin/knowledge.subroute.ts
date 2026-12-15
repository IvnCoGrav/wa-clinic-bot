import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../../db/client';
import { DEFAULT_TENANT_ID } from '../../config/tenant';
import { knowledgeBaseService } from '../../services/knowledge.service';
import { auditService } from '../../services/audit.service';
import { resolveSessionTenantId } from './route-helpers';
import { logRouteError } from '../shared/route-error-logger';
import { logBestEffortError } from '../../utils/safe-catch';

export async function knowledgeAdminRoutes(fastify: FastifyInstance) {
  /**
   * GET /api/admin/knowledge/chunks
   * Get all knowledge base chunks for the tenant
   */
  fastify.get(
    '/api/admin/knowledge/chunks',
    async (
      request: FastifyRequest<{ Querystring: { page?: string; pageSize?: string } }>,
      reply: FastifyReply
    ) => {
      try {
        const tenantId = resolveSessionTenantId(request);
        const page = Math.max(1, parseInt(request.query?.page || '1', 10) || 1);
        const pageSize = Math.min(500, Math.max(1, parseInt(request.query?.pageSize || '200', 10) || 200));
        const where = { tenant_id: tenantId };
        const { isMissingKeywordsColumnError } = await import('../../services/knowledge.service');
        let rows: any[];
        try {
          rows = await prisma.knowledgeChunk.findMany({
            where,
            orderBy: { created_at: 'desc' },
            skip: (page - 1) * pageSize,
            take: pageSize,
          });
        } catch (findErr: any) {
          // Skema lama tanpa kolom keywords (P2022): baca ulang tanpa kolom tersebut
          // agar dashboard tetap menampilkan data sambil menunggu migrasi.
          if (!isMissingKeywordsColumnError(findErr)) throw findErr;
          const legacyRows = await prisma.knowledgeChunk.findMany({
            where,
            orderBy: { created_at: 'desc' },
            skip: (page - 1) * pageSize,
            take: pageSize,
            select: {
              id: true,
              tenant_id: true,
              source_type: true,
              title: true,
              content: true,
              document_name: true,
              created_at: true,
            },
          });
          rows = legacyRows.map((r: any) => ({ ...r, keywords: null }));
        }
        const total = await prisma.knowledgeChunk.count({ where });
        return reply.status(200).send({
          success: true,
          data: rows,
          total,
          page,
          pageSize,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        });
      } catch (err: any) {
        // Ar-005: jangan 200 + data kosong saat DB gagal di produksi.
        if (process.env.NODE_ENV === 'production') {
          return reply.status(503).send({ success: false, code: 'DATABASE_UNAVAILABLE', error: 'Daftar knowledge tidak dapat dimuat.' });
        }
        return reply.status(200).send({ success: true, degraded: true, data: [], total: 0, page: 1, pageSize: 200, totalPages: 1 });
      }
    }
  );

  /**
   * GET /api/admin/knowledge/unanswered
   * Fetch all active human-handling conversations with unresolved_faq reason
   */
  fastify.get('/api/admin/knowledge/unanswered', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const tenantId = resolveSessionTenantId(request);
      const unanswered = await prisma.conversation.findMany({
        where: {
          tenant_id: tenantId,
          is_human_handling: true,
          escalation_reason: { in: ['unresolved_faq', 'out_of_domain'] },
        },
        include: {
          customer: true,
          messages: {
            orderBy: { created_at: 'desc' },
            take: 1,
          },
        },
        orderBy: { last_message_at: 'desc' },
      });

      const data = unanswered.map((c) => ({
        id: c.id,
        phone: c.customer.phone,
        name: c.customer.name || 'Bunda',
        question: c.messages[0]?.content || 'Pertanyaan tidak ditemukan',
        createdAt: c.messages[0]?.created_at || c.updated_at,
      }));

      return reply.status(200).send({ success: true, data });
    } catch (err: any) {
      if (process.env.NODE_ENV === 'production') {
        return reply.status(503).send({ success: false, code: 'DATABASE_UNAVAILABLE', error: 'Daftar pertanyaan belum terjawab tidak dapat dimuat.' });
      }
      return reply.status(200).send({ success: true, degraded: true, data: [] });
    }
  });

  /**
   * POST /api/admin/knowledge/unanswered/:id/resolve
   * Resolve an unanswered question by answering it, saving to live FAQ, and replying to the customer.
   */
  fastify.post(
    '/api/admin/knowledge/unanswered/:id/resolve',
    {
      config: {
        rateLimit: {
          max: 100,
          timeWindow: '1 minute',
        },
      },
    },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { answer: string; category?: string };
      }>,
      reply: FastifyReply
    ) => {
      const tenantIdResolve = resolveSessionTenantId(request);
      const { id } = request.params;
      const { answer, category = 'general' } = request.body || {};

      if (!answer) {
        return reply.status(400).send({ success: false, error: 'Answer is required' });
      }

      try {
        const conversation = await prisma.conversation.findFirst({
          where: { id, tenant_id: tenantIdResolve },
          include: { customer: true, messages: { orderBy: { created_at: 'desc' }, take: 1 } },
        });

        if (!conversation) {
          return reply.status(404).send({ success: false, error: 'Conversation not found' });
        }

        const rawQuestion = conversation.messages[0]?.content || 'Pertanyaan';

        await knowledgeBaseService.addFaqItem({
          tenantId: tenantIdResolve,
          category,
          question: rawQuestion,
          answer,
          status: 'APPROVED',
        });

        // F4.1/F4.3: lepas via pintu TUNGGAL (pulihkan previous_state + clear hold),
        // JANGAN reset manual yang menghancurkan previous_state.
        const { conversationService } = await import('../../services/conversation.service');
        await conversationService.releaseToBot(id, tenantIdResolve);
        // Beri makna pada antrean sebelumnya agar loop ditutup.
        await prisma.conversation
          .update({ where: { id }, data: { review_flagged: false } as any })
          .catch((_scErr3) => logBestEffortError('knowledge.db_undefined', _scErr3));

        const { resolveGatewayForTenant } = await import('../../integrations/whatsapp/factory');
        const gateway = await resolveGatewayForTenant(tenantIdResolve);
        await gateway.sendTextMessage(conversation.customer.phone, answer);

        const { messageService } = await import('../../services/message.service');
        await messageService.logMessage({
          conversationId: id,
          direction: 'OUTBOUND',
          content: answer,
          tenantId: tenantIdResolve,
          senderType: 'ADMIN',
          senderName: 'Admin (Kurasi FAQ)',
        });

        return reply.status(200).send({ success: true, message: 'Pertanyaan berhasil dijawab dan disimpan ke FAQ.' });
      } catch (err: any) {
        logRouteError(request, err, 'admin.knowledge');
        return reply.status(500).send({ success: false, error: err.message });
      }
    }
  );

  /**
   * PUT /api/admin/knowledge/chunks/:id
   * REST Endpoint to edit a single knowledge base chunk
   */
  fastify.put(
    '/api/admin/knowledge/chunks/:id',
    async (
      request: FastifyRequest<{ Params: { id: string }; Body: { title: string; content: string; keywords?: string } }>,
      reply: FastifyReply
    ) => {
      const tenantId = resolveSessionTenantId(request);
      const { id } = request.params;
      const { title, content, keywords } = request.body || {};

      if (!title || !content) {
        return reply.status(400).send({ error: 'Title and content are required' });
      }
      const cleanKeywords = typeof keywords === 'string' && keywords.trim() ? keywords.trim() : null;

      try {
        const existing = await prisma.knowledgeChunk.findFirst({
          where: { id, tenant_id: tenantId },
        });

        if (!existing) {
          return reply.status(404).send({ error: 'Knowledge chunk not found' });
        }

        const { isMissingKeywordsColumnError } = await import('../../services/knowledge.service');
        let updated: any;
        try {
          updated = await prisma.knowledgeChunk.update({
            where: { id: existing.id },
            data: {
              title,
              content,
              keywords: cleanKeywords,
            },
          });
        } catch (updateErr: any) {
          // Skema lama tanpa kolom keywords (P2022): update tanpa keywords + peringatan.
          if (!isMissingKeywordsColumnError(updateErr)) throw updateErr;
          updated = await prisma.knowledgeChunk.update({
            where: { id: existing.id },
            data: { title, content },
          });
          updated = { ...updated, keywords: null };
          console.warn(
            '[KNOWLEDGE ADMIN] Kolom keywords belum ada di DB — update disimpan tanpa keywords. Jalankan: npx prisma migrate deploy'
          );
        }

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: 'EDIT_KNOWLEDGE_CHUNK',
          targetId: id,
          payload: { title },
          ipAddress: request.ip,
          tenantId,
        });

        try {
          const { faqCacheService } = await import('../../services/faq-cache.service');
          await faqCacheService.invalidateAll(updated?.tenant_id || tenantId).catch((_scErr4) => logBestEffortError('knowledge.cache_invalidate', _scErr4));
        } catch (_) { logBestEffortError('knowledge.cache_invalidate', _); }

        return reply.status(200).send({
          success: true,
          message: 'Knowledge chunk updated successfully',
          data: updated,
        });
      } catch (err: any) {
        // C-012: memori BUKAN penyimpanan durable. Produksi wajib 503.
        if (process.env.NODE_ENV === 'production') {
          return reply.status(503).send({
            success: false,
            code: 'DATABASE_UNAVAILABLE',
            error: 'Perubahan tidak tersimpan ke database. Coba lagi.',
          });
        }
        const updatedInMemory = knowledgeBaseService.updateInMemoryChunk(id, title, content, cleanKeywords);

        if (updatedInMemory) {
          try {
            const { faqCacheService } = await import('../../services/faq-cache.service');
            await faqCacheService.invalidateAll(tenantId).catch((_scErr4) => logBestEffortError('knowledge.cache_invalidate', _scErr4));
          } catch (_) { logBestEffortError('knowledge.cache_invalidate', _); }

          return reply.status(200).send({
            success: true,
            degraded: true,
            message: 'Knowledge chunk updated in memory fallback',
            data: { id, title, content },
          });
        }

        logRouteError(request, err, 'admin.knowledge.update');
        return reply.status(500).send({ error: err.message });
      }
    }
  );

  /**
   * DELETE /api/admin/knowledge/chunks/:id
   * REST Endpoint to delete a single knowledge base chunk
   */
  fastify.delete(
    '/api/admin/knowledge/chunks/:id',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const tenantId = resolveSessionTenantId(request);
      const { id } = request.params;
      try {
        const existing = await prisma.knowledgeChunk.findFirst({
          where: { id, tenant_id: tenantId },
        });

        if (!existing) {
          return reply.status(404).send({ error: 'Knowledge chunk not found' });
        }

        await prisma.knowledgeChunk.delete({ where: { id: existing.id } });
        try {
          const { faqCacheService } = await import('../../services/faq-cache.service');
          await faqCacheService.invalidateAll(tenantId).catch((_scErr4) => logBestEffortError('knowledge.cache_invalidate', _scErr4));
        } catch (_) { logBestEffortError('knowledge.cache_invalidate', _); }

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: 'DELETE_KNOWLEDGE_CHUNK',
          targetId: id,
          ipAddress: request.ip,
          tenantId,
        });
        return reply.status(200).send({ success: true, message: 'Knowledge chunk deleted successfully' });
      } catch (err: any) {
        logRouteError(request, err, 'admin.knowledge.update');
        return reply.status(500).send({ error: err.message });
      }
    }
  );

  /**
   * POST /api/admin/knowledge/faq
   * REST Endpoint untuk bulk import FAQ (JSON Array of { question, answer }).
   */
  fastify.post(
    '/api/admin/knowledge/faq',
    async (
      request: FastifyRequest<{ Body: { faqs: Array<{ question: string; answer: string; keywords?: string }> } }>,
      reply: FastifyReply
    ) => {
      const tenantId = resolveSessionTenantId(request);
      const { faqs } = request.body || {};
      if (!faqs || !Array.isArray(faqs) || faqs.length === 0) {
        return reply.status(400).send({ error: 'Body must contain non-empty faqs array [{question, answer}]' });
      }

      const importResult = await knowledgeBaseService.importFaqsDetailed(faqs, tenantId);
      // C-012: produksi DILARANG melaporkan sukses bila data tidak durable.
      if (importResult.degraded && process.env.NODE_ENV === 'production') {
        return reply.status(503).send({
          success: false,
          code: 'DATABASE_UNAVAILABLE',
          error: 'Import FAQ gagal disimpan ke database. Tidak ada data yang dianggap tersimpan. Coba lagi.',
        });
      }
      const importedCount = importResult.imported;
      try {
        const { faqCacheService } = await import('../../services/faq-cache.service');
        await faqCacheService.invalidateAll(tenantId).catch((_scErr3) => logBestEffortError('knowledge.cache_invalidate', _scErr3));
      } catch (_) { logBestEffortError('knowledge.cache_invalidate', _); }

      await auditService.logAdminAction({
        apiKey: (request as any).adminKeyUsed,
        adminIdentity: (request as any).adminIdentity,
        action: 'IMPORT_FAQS',
        payload: { count: faqs.length },
        ipAddress: request.ip,
        tenantId,
      });
      return reply.status(200).send({
        success: true,
        degraded: importResult.degraded,
        message: importResult.degraded
          ? `Imported ${importedCount} FAQ (mode memori — TIDAK tersimpan ke database)`
          : `Successfully imported ${importedCount} FAQ pairs into Knowledge Base`,
      });
    }
  );

  /**
   * POST /api/admin/knowledge/document
   * REST Endpoint untuk upload/import file dokumen (auto-extract & chunk per ~500-800 char).
   */
  fastify.post(
    '/api/admin/knowledge/document',
    async (
      request: FastifyRequest<{ Body: { documentName: string; textContent: string } }>,
      reply: FastifyReply
    ) => {
      const tenantId = resolveSessionTenantId(request);
      const { documentName, textContent } = request.body || {};
      if (!documentName || !textContent) {
        return reply.status(400).send({ error: 'documentName and textContent are required' });
      }

      const chunkCount = await knowledgeBaseService.importDocument(documentName, textContent, tenantId);
      try {
        const { faqCacheService } = await import('../../services/faq-cache.service');
        await faqCacheService.invalidateAll(tenantId).catch((_scErr3) => logBestEffortError('knowledge.cache_invalidate', _scErr3));
      } catch (_) { logBestEffortError('knowledge.cache_invalidate', _); }

      await auditService.logAdminAction({
        apiKey: (request as any).adminKeyUsed,
        adminIdentity: (request as any).adminIdentity,
        action: 'IMPORT_DOCUMENT',
        targetId: documentName,
        payload: { length: textContent.length },
        ipAddress: request.ip,
        tenantId,
      });
      return reply.status(200).send({
        success: true,
        message: `Successfully imported document "${documentName}" into ${chunkCount} knowledge chunks`,
      });
    }
  );
}
