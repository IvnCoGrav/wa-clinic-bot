import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ConversationState, Direction } from '@prisma/client';
import { ConversationStateMachine } from '../../src/state-machine/machine';
import { GenerationStage } from '../../src/v3/agent/pipeline/generation-stage';
import { customerService } from '../../src/services/customer.service';
import { conversationService } from '../../src/services/conversation.service';
import { MedicalDetectionService } from '../../src/services/medical-detection.service';
import { memoryMessages } from '../../src/services/message-memory.store';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

/**
 * #396 (2026-12-21): DEPRECATE TOTAL warning medis otomatis.
 *
 * Kontrak baru:
 * - Tidak ada gate medis deterministik pra-V3 di state machine.
 * - Tidak ada balasan safety template otomatis ("perhatian medis segera...").
 * - Tidak ada eskalasi/alert MEDICAL_* otomatis dari deteksi medis.
 * - Pesan (termasuk gejala keras) tetap masuk ke V3 (V3 yang memutuskan).
 */

vi.mock('../../src/integrations/llm/llm-gateway', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/integrations/llm/llm-gateway')>();
  return {
    ...original,
    getLlmEndpointConfig: vi.fn().mockReturnValue({
      baseUrl: 'https://mock.api.openai.com/v1',
      apiKey: 'mock-api-key',
      timeoutMs: 30000,
      fallbackModel: null,
    }),
  };
});

vi.mock('../../src/integrations/llm/model-fallback', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/integrations/llm/model-fallback')>();
  return {
    ...original,
    callChatCompletionsWithFallback: vi.fn().mockResolvedValue({
      data: {
        choices: [{
          message: {
            content: 'Baik Bunda, ada yang bisa kami bantu cek jadwalnya?',
          },
        }],
      },
      usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      latencyMs: 100,
      isPrimaryModel: true,
      modelUsed: 'gpt-4o-mini',
      retryCount: 0,
    }),
  };
});

const SAFETY_TEMPLATE_RE = /perhatian medis segera|tidak bisa ditangani dengan pijat/i;

describe('#396 Medical warning otomatis deprecated total', () => {
  let sentToCustomer: string[] = [];
  let notifyAlertCalls: any[] = [];
  let llmCalledCount = 0;

  const mockTypingService = {
    simulateHumanReply: async (params: any) => {
      sentToCustomer.push(params.replyText);
      return { success: true };
    },
  } as any;

  const testStateMachine = new ConversationStateMachine(mockTypingService);

  beforeEach(async () => {
    process.env.HUMANIZER_ENABLED = 'false';
    process.env.LLM_API_KEY = 'mock_key';
    sentToCustomer = [];
    notifyAlertCalls = [];
    llmCalledCount = 0;

    const { AlertService } = await import('../../src/services/alert.service');
    (AlertService as any).prototype.notifyAlert = async (payload: any) => { notifyAlertCalls.push(payload); };

    vi.spyOn(GenerationStage, 'executeChatCompletion').mockImplementation(async () => {
      llmCalledCount += 1;
      return {
        choices: [{ message: { content: 'Baik Bunda, kami bantu cek ya. Ada yang bisa kami bantu terkait layanan kami?' } }],
      } as any;
    });
  });

  async function runCase(text: string, name = 'Bunda Test') {
    const phone = '62877' + String(Date.now()) + String(Math.floor(Math.random() * 1000));
    const customer = await customerService.getOrCreateCustomer(phone, name, DEFAULT_TENANT_ID);
    const conversation = await conversationService.getOrCreateConversation(customer.id, DEFAULT_TENANT_ID);
    await conversationService.updateConversationState(
      conversation.id,
      { currentState: ConversationState.AWAITING_LOCATION, isHumanHandling: false },
      DEFAULT_TENANT_ID
    );

    const freshConv = await conversationService.getOrCreateConversation(customer.id, DEFAULT_TENANT_ID);
    const before = llmCalledCount;
    const result = await testStateMachine.processMessage({
      tenantId: DEFAULT_TENANT_ID,
      customer,
      conversation: freshConv,
      incomingMessage: {
        id: 'msg_dep_' + Date.now() + '_' + Math.random(),
        from: phone,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text',
        text: { body: text },
      },
    });
    return { result, llmDelta: llmCalledCount - before, freshConv, customer, phone, conversationId: conversation.id };
  }

  function assertNoMedicalWarning(result: any) {
    expect(result.isHumanHandling).not.toBe(true);
    expect(result.nextState).not.toBe(ConversationState.HUMAN_HANDLING);
    expect(String(result.replyText || '')).not.toMatch(SAFETY_TEMPLATE_RE);
    const medicalAlerts = notifyAlertCalls.filter((a) =>
      String(a?.type || '').includes('MEDICAL_EMERGENCY') || String(a?.type || '').includes('MEDICAL_CONCERN')
    );
    expect(medicalAlerts).toHaveLength(0);
    expect(sentToCustomer.some((t) => SAFETY_TEMPLATE_RE.test(t))).toBe(false);
  }

  it('insiden 21 Des: riwayat medis lama tidak memicu warning/eskalasi saat tanya slot kosong', async () => {
    const phone = '62877' + String(Date.now()) + String(Math.floor(Math.random() * 1000));
    const customer = await customerService.getOrCreateCustomer(phone, 'Bunda Ainun', DEFAULT_TENANT_ID);
    const conversation = await conversationService.getOrCreateConversation(customer.id, DEFAULT_TENANT_ID);
    await conversationService.updateConversationState(
      conversation.id,
      { currentState: ConversationState.AWAITING_LOCATION, isHumanHandling: false },
      DEFAULT_TENANT_ID
    );

    // Seed riwayat inbound PERSIS seperti insiden 21 Des 2026 (keluhan 19 Des)
    const riwayatText = "anaknya lagi bapil td malam sempat jatuh dan panas 40,3°";
    memoryMessages.push({
      id: 'hist_insiden_' + Date.now(),
      conversation_id: conversation.id,
      tenant_id: DEFAULT_TENANT_ID,
      direction: Direction.INBOUND,
      content: riwayatText,
      created_at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
      wa_message_id: 'wamid_hist_' + Date.now(),
    });

    // Bukti input valid: detektor medis LAMA memang menganggap kombinasi ini HIGH
    const detection = MedicalDetectionService.detectMedicalConcern('Bu bidan ada yang kosong', [riwayatText]);
    expect(detection.isMedical).toBe(true);
    expect(detection.severity).toBe('HIGH');

    const freshConv = await conversationService.getOrCreateConversation(customer.id, DEFAULT_TENANT_ID);
    const before = llmCalledCount;
    const result = await testStateMachine.processMessage({
      tenantId: DEFAULT_TENANT_ID,
      customer,
      conversation: freshConv,
      incomingMessage: {
        id: 'msg_dep_insiden_' + Date.now(),
        from: phone,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text',
        text: { body: 'Bu bidan ada yang kosong' },
      },
    });

    assertNoMedicalWarning(result);
    expect(llmCalledCount - before).toBeGreaterThan(0); // V3 tetap dipanggil
  });

  it('4 parafrase normal (booking/tanya) tidak memicu warning medis', async () => {
    const paraphrases = [
      'Mau tanya jadwal kosong kak',
      'Ada slot hari ini nggak bidan?',
      'Bisa booking pijat bayi besok pagi?',
      'Saya mau reservasi untuk anak saya',
    ];
    for (const text of paraphrases) {
      const beforeAlerts = notifyAlertCalls.length;
      const { result, llmDelta } = await runCase(text);
      assertNoMedicalWarning(result);
      expect(llmDelta).toBeGreaterThan(0);
      // tidak ada alert medis baru
      const newMedical = notifyAlertCalls.slice(beforeAlerts).filter((a) => String(a?.type || '').includes('MEDICAL'));
      expect(newMedical).toHaveLength(0);
    }
  });

  it('4 gejala keras tetap tidak memicu warning/eskalasi medis otomatis (V3 yang memutuskan)', async () => {
    // Gejala #4: mengandung keyword medis 'pusar bernanah' (src/config/medical-keywords.ts:83) — terdeteksi medis (MEDIUM) oleh detektor.
    const hardSymptoms = [
      'Anak saya demam tinggi banget dan kejang tadi malam',
      'Bayi saya sesak napas dan lemas sekali',
      'Anak saya muntah terus dan diare parah',
      'Bayi saya pusar bernanah dan merah bengkak',
    ];
    // Bukti: gejala #4 memang keyword medis yang terdeteksi detektor lama
    const det4 = MedicalDetectionService.detectMedicalConcern(hardSymptoms[3]);
    expect(det4.isMedical).toBe(true);

    for (const text of hardSymptoms) {
      const beforeAlerts = notifyAlertCalls.length;
      const { result, llmDelta } = await runCase(text);
      assertNoMedicalWarning(result);
      expect(llmDelta).toBeGreaterThan(0); // V3 tetap dipanggil
      const newMedical = notifyAlertCalls.slice(beforeAlerts).filter((a) => String(a?.type || '').includes('MEDICAL'));
      expect(newMedical).toHaveLength(0);
    }
  });
});
