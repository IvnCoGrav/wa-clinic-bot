import { describe, it, expect } from 'vitest';
import { serializeLiveChatConversation } from '../../src/services/live-chat.serializer';

function baseConversation(overrides: any = {}) {
  return {
    id: 'conv-1',
    customer_id: 'cust-1',
    current_state: 'active',
    is_human_handling: false,
    human_handling_since: null,
    escalation_reason: null,
    last_message_at: new Date('2026-01-01T00:00:00Z'),
    updated_at: new Date('2026-01-01T00:00:00Z'),
    created_at: new Date('2026-01-01T00:00:00Z'),
    is_manual_unread: false,
    is_pinned: false,
    pinned_at: null,
    is_frustrated: false,
    frustrated_at: null,
    frustrated_reason: null,
    messages: [],
    customer: {
      id: 'cust-1',
      name: 'Bunda',
      phone: '6281234567890',
      labels: [],
      reservations: [],
      preferences: {},
    },
    ...overrides,
  };
}

describe('serializeLiveChatConversation - isFavorite', () => {
  it('label Favorites -> isFavorite true dan customerLabels ikut terisi', () => {
    const c = baseConversation({
      customer: {
        id: 'cust-1',
        name: 'Bunda',
        phone: '6281234567890',
        preferences: {},
        reservations: [],
        labels: [{ label: { id: 'x', name: 'Favorites', color: '#f00' } }],
      },
    });

    const dto = serializeLiveChatConversation(c);
    expect(dto.isFavorite).toBe(true);
    expect(dto.customerLabels).toEqual([{ id: 'x', name: 'Favorites', color: '#f00' }]);
    expect(dto.isPinned).toBe(false);
  });

  it('tanpa label Favorites -> isFavorite false', () => {
    const dto = serializeLiveChatConversation(baseConversation());
    expect(dto.isFavorite).toBe(false);
  });

  it('label Favorites dengan LRM/zero-width -> isFavorite true', () => {
    const c = baseConversation({
      customer: {
        id: 'cust-1',
        name: 'Bunda',
        phone: '6281234567890',
        preferences: {},
        reservations: [],
        labels: [{ label: { id: 'x', name: '\u200eFavorites\u200f', color: '#f00' } }],
      },
    });

    const dto = serializeLiveChatConversation(c);
    expect(dto.isFavorite).toBe(true);
  });

  it('label lain (Hold) tidak dianggap favorite', () => {
    const c = baseConversation({
      customer: {
        id: 'cust-1',
        name: 'Bunda',
        phone: '6281234567890',
        preferences: {},
        reservations: [],
        labels: [{ label: { id: 'h', name: 'Hold', color: '#0f0' } }],
      },
    });

    const dto = serializeLiveChatConversation(c);
    expect(dto.isFavorite).toBe(false);
    expect(dto.isPinned).toBe(false);
  });

  it('tidak mengubah isPinned', () => {
    const c = baseConversation({
      is_pinned: true,
      pinned_at: new Date('2026-01-02T00:00:00Z'),
      customer: {
        id: 'cust-1',
        name: 'Bunda',
        phone: '6281234567890',
        preferences: {},
        reservations: [],
        labels: [{ label: { id: 'x', name: 'Favorites', color: '#f00' } }],
      },
    });

    const dto = serializeLiveChatConversation(c);
    expect(dto.isFavorite).toBe(true);
    expect(dto.isPinned).toBe(true);
  });
});
