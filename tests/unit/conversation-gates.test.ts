import { describe, it, expect } from 'vitest';
import {
  evaluateDomainGate,
  SILENT_ESCALATE_REASONS,
  silentEscalateState,
} from '../../src/state-machine/conversation-gates';
import { ConversationState } from '@prisma/client';

/**
 * PLAN 8 FASE 3 — otoritas tunggal gerbang domain (snapshot perilaku lama).
 * #396: medical gate deterministik (input+evaluasi) dihapus total.
 */

describe('FASE 3 — conversation gates', () => {
  it('domain: tanpa intent → continue', () => {
    expect(evaluateDomainGate([])).toEqual({ action: 'continue' });
    expect(evaluateDomainGate(undefined)).toEqual({ action: 'continue' });
    expect(evaluateDomainGate(['chitchat'])).toEqual({ action: 'continue' });
  });

  it('domain: out_of_domain → silent_escalate dengan reason tercatat', () => {
    expect(evaluateDomainGate(['chitchat', 'out_of_domain'])).toEqual({
      action: 'silent_escalate',
      reason: 'out_of_domain',
      note: SILENT_ESCALATE_REASONS.out_of_domain.note,
    });
  });

  it('domain: complaint & human_agent → reason masing-masing', () => {
    expect(evaluateDomainGate(['complaint']).reason).toBe('complaint');
    expect(evaluateDomainGate(['human_agent']).reason).toBe('manual_request');
  });

  it('domain: intent tak dikenal → continue (tidak eskalasi buta)', () => {
    expect(evaluateDomainGate(['ask_price', 'provide_location'])).toEqual({ action: 'continue' });
  });

  it('silentEscalateState: kontrak state tunggal', () => {
    expect(silentEscalateState()).toEqual({
      is_human_handling: true,
      current_state: ConversationState.HUMAN_HANDLING,
    });
  });
});
