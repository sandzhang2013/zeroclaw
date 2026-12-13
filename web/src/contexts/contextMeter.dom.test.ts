import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import React, { act, createElement } from 'react';
import { Window } from 'happy-dom';
import type { AgentContextValue, AgentSessionRuntime, SessionSocket } from './AgentContext.tsx';
import type { WsMessage } from '../types/api.ts';

// Mount the actual chat page in a DOM: this exercises the socket receiver,
// context provider, and final meter element rather than a helper snapshot.
const dom = new Window({ url: 'http://localhost/' });
for (const key of [
  'window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'HTMLInputElement',
  'HTMLTextAreaElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent',
  'Text', 'MutationObserver', 'ResizeObserver', 'DOMRect', 'Range',
] as const) {
  Object.defineProperty(globalThis, key, {
    configurable: true, writable: true,
    value: key === 'window' ? dom : dom[key as keyof Window],
  });
}
Object.assign(globalThis, {
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
});
globalThis.fetch = async (input) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  let body: unknown;
  if (url.includes('/api/config/catalog')) body = { providers: [] };
  else if (url.includes('/api/status')) body = { model: 'fixture-model' };
  else if (url.includes('/api/config/prop')) body = { path: '', value: '<unset>' };
  else if (url.includes('/api/config/list')) body = { entries: [] };
  else if (url.endsWith('/api/sessions')) body = { sessions: [] };
  else return new Response('{"error":"not found"}', { status: 404 });
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
};

const { createRoot } = await import('react-dom/client');
const { MemoryRouter } = await import('react-router-dom');
const { AgentProvider, useAgent } = await import('./AgentContext.tsx');
const { AgentChatInner } = await import('../pages/AgentChat.tsx');
const { DraftContext } = await import('../hooks/useDraft.ts');

class MeterSocket implements SessionSocket {
  onMessage: ((msg: WsMessage) => void) | null = null;
  onOpen: (() => void) | null = null;
  onClose: ((ev: CloseEvent) => void) | null = null;
  onError: ((ev: Event) => void) | null = null;
  connected = false;
  connect(): void { this.connected = true; this.onOpen?.(); }
  disconnect(): void { this.connected = false; }
  sendMessage(): void {}
  sendApprovalResponse(): void {}
}

async function mountMeter() {
  localStorage.clear();
  localStorage.setItem('zeroclaw_active_session.ops', 'meter-session');
  const socket = new MeterSocket();
  const runtime: AgentSessionRuntime = {
    createSocket: () => socket,
    getMessages: async (sessionId) => ({ session_id: sessionId, session_persistence: true, messages: [] }),
    getState: async (sessionId) => ({ session_id: sessionId, state: 'idle' }),
    delete: async () => ({ deleted: true }),
    rename: async (sessionId, name) => ({ session_id: sessionId, name }),
    mintId: () => 'meter-session',
  };
  const drafts = new Map<string, string>();
  let current: AgentContextValue | undefined;
  function Probe() { current = useAgent(); return null; }
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(MemoryRouter, null,
      createElement(AgentProvider, {
        agentAlias: 'ops', sessionRuntime: runtime,
        children: createElement(React.Fragment, null,
          createElement(Probe),
          createElement(DraftContext.Provider, { value: {
            getDraft: (key: string) => drafts.get(key) ?? '',
            setDraft: (key: string, value: string) => { drafts.set(key, value); },
            clearDraft: (key: string) => { drafts.delete(key); },
          } }, createElement(AgentChatInner, { agentAlias: 'ops' }))),
      })));
  });
  assert.ok(socket.onMessage, 'the real AgentProvider installs the receiving callback');
  assert.ok(current?.hydrated, 'chat hydration completes before events are delivered');
  return {
    async receive(frame: WsMessage) {
      await act(async () => { socket.onMessage?.(frame); });
    },
    async receiveBatch(frames: WsMessage[]) {
      await act(async () => { for (const frame of frames) socket.onMessage?.(frame); });
    },
    async switchSession() {
      await act(async () => { assert.equal(current?.goToSession('next-meter-session'), true); });
    },
    markdown(): Element | null {
      return container.querySelector('.chat-markdown');
    },
    meter(): string | null {
      return container.querySelector('[data-context-meter]')?.getAttribute('aria-label') ?? null;
    },
    meterVisible(): string | null {
      return container.querySelector('[data-context-meter]')?.textContent ?? null;
    },
    trimMarker(): string | null {
      // The bar draws its trim threshold as a CSS divider, not a text glyph.
      return container.querySelector('[data-context-bar-trim]')
        ?.getAttribute('data-context-bar-trim') ?? null;
    },
    async send(text: string) {
      await act(async () => { current?.sendMessage(text); });
    },
    async unmount() { await act(async () => { root.unmount(); }); container.remove(); },
  };
}

function done(overrides: Partial<WsMessage> = {}): WsMessage {
  return {
    type: 'done', full_response: 'fixture answer', last_input_tokens: 180_000,
    input_tokens: 180_000, max_context_tokens: 160_000, model_context_window: 200_000,
    ...overrides,
  };
}
function trim(overrides: Partial<WsMessage> = {}): WsMessage {
  return {
    type: 'history_trimmed', dropped_messages: 4, dropped_turns: 1, kept_turns: 1,
    reason: 'context token budget exceeded', token_budget: 200_000,
    tokens_before: 180_000, tokens_after: 90_000, tokens_after_source: 'calibrated',
    unsatisfiable_floor: true, ...overrides,
  };
}
function assertCount(text: string | null, count: number, denominator = 200_000) {
  assert.ok(text, 'the actual chat meter is present');
  assert.ok(text.includes(`${count.toLocaleString()} / ${denominator.toLocaleString()}`), text);
}

// One mounted page receives each sequence so stale state and final-frame
// overwrites are observable at the user's actual meter.
test('actual web meter retains a real terminal trim and canonical limits', async () => {
  const mounted = await mountMeter();
  try {
    await mounted.receive(done());
    assertCount(mounted.meter(), 180_000);
    assert.equal(mounted.meterVisible(), '90%');
    assert.equal(mounted.meter()?.includes('['), false, 'the composer meter does not draw a cell bar');
    assert.ok(document.querySelector('[data-composer] [data-context-meter]'), 'the meter sits in the composer');
    const before = mounted.meter();
    await mounted.receive(trim({ dropped_messages: 0 }));
    assert.equal(mounted.meter(), before, 'a zero-drop floor notice must not change the meter');
    await mounted.receive(trim({ tokens_after: undefined }));
    assert.equal(mounted.meter(), before, 'message-only trimming has no count');

    await mounted.receive(trim());
    assertCount(mounted.meter(), 90_000);
    assert.ok(mounted.trimMarker(), 'the emergency event threshold cannot erase the canonical trim marker');
    const after = mounted.meter();
    await mounted.receive(done({ context_input_tokens: 90_000, context_input_tokens_source: 'calibrated' }));
    assert.equal(mounted.meter(), after, 'done cannot restore the old measured prompt');

    await mounted.receive(done({ last_input_tokens: 70_000 }));
    assertCount(mounted.meter(), 70_000);
    await mounted.receive(done({ last_input_tokens: null }));
    assertCount(mounted.meter(), 0);
    await mounted.receive(done({ last_input_tokens: undefined, input_tokens: 42_000 }));
    assertCount(mounted.meter(), 42_000);
    await mounted.receive(done({ last_input_tokens: undefined, input_tokens: undefined }));
    assertCount(mounted.meter(), 42_000);
    await mounted.receive(done({ last_input_tokens: null, context_input_tokens: 6_000 }));
    assertCount(mounted.meter(), 6_000);

    // With no configured capacity, disabled/unknown budgets remain hidden.
    for (const max_context_tokens of [0, undefined]) {
      await mounted.receive(done({ max_context_tokens, model_context_window: undefined }));
      assert.equal(mounted.meter(), null);
      await mounted.receive(trim());
      assert.equal(mounted.meter(), null, 'a trim must not invent a configured denominator');
    }
    // Known capacity remains visible when proactive trimming is disabled.
    await mounted.receive(done({ max_context_tokens: 0 }));
    await mounted.receive(trim());
    assertCount(mounted.meter(), 90_000);
    assert.equal(mounted.trimMarker(), null, 'disabled trimming has no threshold marker');
  } finally { await mounted.unmount(); }
});

test('actual web meter does not restore pre-trim usage on done', async () => {
  const mounted = await mountMeter();
  try {
    await mounted.receive(done());
    await mounted.receive(trim({ token_budget: 160_000, unsatisfiable_floor: undefined }));
    assertCount(mounted.meter(), 90_000);
    await mounted.receive(done({ context_input_tokens: 90_000, context_input_tokens_source: 'calibrated' }));
    assertCount(mounted.meter(), 90_000);
  } finally { await mounted.unmount(); }
});

test('actual web meter labels derived counts and clears provenance with measured or absent usage', async () => {
  const mounted = await mountMeter();
  try {
    await mounted.receive(done());
    const measured = mounted.meter();
    assert.ok(measured && !measured.includes('~'), measured ?? 'missing meter');
    for (const source of ['calibrated', 'estimate']) {
      await mounted.receive(trim({ tokens_after_source: source }));
      const derived = mounted.meter();
      assert.ok(derived, 'derived meter is present');
      assert.ok(derived.includes('~90,000 / 200,000'), derived);
      assert.ok(derived.includes('~45%'), derived);
      assert.equal(mounted.meterVisible(), '~45%', 'the composer shows only the approximate percent');
      await mounted.receive(trim({ dropped_messages: 0, tokens_after_source: 'provider' }));
      assert.equal(mounted.meter(), derived);
      await mounted.receive(trim({ tokens_after: undefined, tokens_after_source: 'provider' }));
      assert.equal(mounted.meter(), derived);
      await mounted.receive(done({ context_input_tokens: 90_000, context_input_tokens_source: source }));
      assert.equal(mounted.meter(), derived, 'done preserves both derived count and source');
      await mounted.receive(done({ last_input_tokens: 90_000 }));
      assert.ok(!mounted.meter()?.includes('~'), 'same count with measured provenance clears the marker');
    }
    await mounted.receiveBatch([done(), trim()]);
    assert.ok(mounted.meter()?.includes('~45%'), 'batched frames retain count and source together');
    await mounted.receive(done({ last_input_tokens: null }));
    assertCount(mounted.meter(), 0);
    assert.ok(!mounted.meter()?.includes('~'), 'absent usage clears provenance');
    await mounted.receive(trim());
    await mounted.switchSession();
    assertCount(mounted.meter(), 0);
    assert.ok(!mounted.meter()?.includes('~'), 'session reset clears provenance with count');
  } finally { await mounted.unmount(); }
});

// Recorded from websocket_terminal_trim_survives_done_without_changing_usage_or_next_turn.
// Override with a fresh capture to prove both ends on the same revision.
const capturedFrames = process.env.ZEROCLAW_CONTEXT_METER_TEST_FRAMES_PATH
  ?? new URL('./fixtures/context-meter-ws-frames.json', import.meta.url);
test('real gateway terminal frames reach the actual web meter unchanged', async () => {
  const frames = JSON.parse(await readFile(capturedFrames, 'utf8')) as WsMessage[];
  const terminal = [...frames].reverse().find((frame) => frame.type === 'done');
  const lastTrim = [...frames].reverse().find((frame) => frame.type === 'history_trimmed');
  assert.ok(terminal && lastTrim && typeof lastTrim.tokens_after === 'number');
  assert.notEqual(terminal.last_input_tokens, lastTrim.tokens_after);
  const mounted = await mountMeter();
  try {
    // The first completed turn provides the canonical route snapshot. The
    // captured trim/done sequence then updates the same mounted chat page.
    await mounted.receive(done({ ...terminal, context_input_tokens: undefined, context_input_tokens_source: undefined }));
    for (const frame of frames) await mounted.receive(frame);
    assertCount(mounted.meter(), lastTrim.tokens_after, terminal.model_context_window ?? terminal.max_context_tokens);
    assert.equal(terminal.context_input_tokens, lastTrim.tokens_after);
    assert.equal(terminal.context_input_tokens_source, lastTrim.tokens_after_source);
    const denominator = terminal.model_context_window ?? terminal.max_context_tokens;
    assert.ok(denominator);
    const approximatePercent = `~${(100 * lastTrim.tokens_after / denominator).toFixed(0)}%`;
    assert.ok(mounted.meter()?.includes(approximatePercent), 'captured calibrated count remains approximate');
  } finally { await mounted.unmount(); }
});

test('a finished answer keeps the markdown node that was already on screen', async () => {
  const mounted = await mountMeter();
  try {
    const reply = 'Hello **there**';
    await mounted.receive({ type: 'chunk', content: reply });
    const node = mounted.markdown();
    assert.ok(node, 'streaming answer is already markdown');
    assert.equal(node.textContent, 'Hello there');
    const bubble = node.closest('.group');
    assert.ok(bubble);
    assert.equal(bubble.className.includes('animate-slide-in'), false, 'the live bubble does not slide in');
    assert.equal(bubble.className.includes('animate-chat-arrive'), false, 'the live bubble does not fade in again');
    await mounted.receive(done({ full_response: reply }));
    assert.equal(mounted.markdown(), node, 'ending the turn must not remount the answer');
    assert.equal(node.textContent, 'Hello there');
    assert.equal(node.isConnected, true);
    assert.equal(node.closest('.group'), bubble, 'ending the turn must not remount the bubble');
    assert.equal(bubble.className.includes('animate-slide-in'), false, 'the settled bubble does not replay its entrance');
    assert.equal(bubble.className.includes('animate-chat-arrive'), false, 'ending the turn does not fade the bubble');
  } finally { await mounted.unmount(); }
});

test('the answer keeps the thinking text and a click folds it', async () => {
  const mounted = await mountMeter();
  try {
    const reasoning = '先把原因想清楚。';
    await mounted.receive({ type: 'thinking', content: reasoning });
    const widget = document.querySelector('[data-thinking-transcript]');
    assert.ok(widget, 'thinking stays in one disclosure while the answer is still empty');
    assert.equal(widget.querySelector('details'), null, 'the disclosure is not a native details element');
    const body = widget.querySelector('[data-thinking-body]');
    assert.ok(body, 'live thinking still shows inside its box');
    assert.equal(body.className.includes('max-h-60'), true, 'live thinking stays height-capped');
    const summary = widget.querySelector('button');
    assert.ok(summary);
    await act(async () => {
      widget.dispatchEvent(new Event('toggle', { bubbles: true }));
      summary.click();
    });
    assert.equal(widget.querySelector('[data-thinking-body]'), null, 'a click folds the live reasoning');
    await act(async () => { summary.click(); });
    assert.equal(widget.querySelector('[data-thinking-body]')?.textContent, reasoning, 'a click opens it again');
    await mounted.receive({ type: 'chunk', content: '结论在这里。' });
    const duringAnswer = widget.querySelector('[data-thinking-body]');
    assert.ok(duringAnswer, 'the answer does not hide the reasoning');
    assert.equal(duringAnswer.className.includes('max-h-60'), true, 'the reasoning stays inside its box');
    assert.equal(duringAnswer.textContent, reasoning);
    await mounted.receive(done({ full_response: '结论在这里。' }));
    const settled = document.querySelector('[data-thinking-transcript]');
    assert.equal(settled, widget, 'the transcript stays mounted');
    const settledBody = settled.querySelector('[data-thinking-body]');
    assert.ok(settledBody, 'finished thinking stays readable');
    assert.equal(settledBody.className.includes('max-h-60'), true, 'finishing the turn does not drop the cap');
    assert.equal(settledBody.textContent, reasoning);
    await act(async () => {
      await new Promise((resolve) => { setTimeout(resolve, 0); });
      settled.dispatchEvent(new Event('toggle', { bubbles: true }));
      if (settled.tagName === 'DETAILS') Reflect.set(settled, 'open', true);
    });
    assert.equal(settled.querySelector('[data-thinking-body]'), settledBody, 'a queued toggle cannot fold the transcript');
    await act(async () => { summary.click(); });
    assert.equal(settled.querySelector('[data-thinking-body]'), null, 'a click folds finished thinking');
    await act(async () => { summary.click(); });
    const opened = settled.querySelector('[data-thinking-body]');
    assert.ok(opened, 'a click opens it again');
    assert.equal(opened.textContent, reasoning);
    assert.equal(opened.className.includes('max-h-60'), true, 'reopening a live turn does not spill the box');
  } finally { await mounted.unmount(); }
});

test('a follow-up keeps the thinking bubble when the answer starts', async () => {
  const mounted = await mountMeter();
  try {
    await mounted.receive(done({ full_response: '全省暂时没有可用数据。' }));
    await mounted.send('流感');
    await mounted.receive({ type: 'thinking', content: '先核对流感数据。' });
    const bubble = document.querySelector('[data-thinking-transcript]')?.closest('.group');
    assert.ok(bubble, 'thinking is already a bubble');
    assert.equal(bubble.className.includes('animate-chat-arrive'), false, 'the live bubble does not fade in');
    await mounted.receive({ type: 'tool_call', name: 'search', id: 'flu', args: {} });
    await mounted.receive({ type: 'tool_result', name: 'search', id: 'flu', output: 'none' });
    await mounted.receive({ type: 'chunk', content: '流感近期没有新的数字。' });
    assert.equal(bubble.isConnected, true, 'the answer must not replace the thinking bubble');
    assert.equal(document.querySelector('[data-thinking-transcript]')?.closest('.group'), bubble);
    assert.equal(bubble.querySelector('[data-thinking-body]')?.textContent, '先核对流感数据。', 'the answer keeps the reasoning on screen');
    assert.equal(bubble.className.includes('animate-chat-arrive'), false, 'starting the answer must not replay the entrance');
    await mounted.receive(trim({ tokens_before: 40233, tokens_after: 31409, token_budget: 32000, dropped_turns: 2, kept_turns: 1, tokens_before_source: 'calibrated', tokens_after_source: 'calibrated' }));
    assert.equal(bubble.isConnected, true, 'a trim notice must not replace the thinking bubble');
    await mounted.receive(done({ full_response: '流感近期没有新的数字。' }));
    assert.equal(bubble.isConnected, true, 'ending the turn must not replace the bubble');
    assert.equal(bubble.className.includes('animate-chat-arrive'), false, 'ending the turn must not fade the bubble');
  } finally { await mounted.unmount(); }
});

test('a restored thinking transcript shows its text', async () => {
  const { ThinkingTranscript } = await import('../components/ThinkingTranscript.tsx');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const reasoning = '先把原因想清楚。';
  try {
    await act(async () => {
      root.render(createElement(ThinkingTranscript, { text: reasoning, seconds: 2 }));
    });
    const body = container.querySelector('[data-thinking-body]');
    assert.ok(body, 'reloaded thinking is open');
    assert.equal(body.textContent, reasoning);
    assert.equal(body.className.includes('max-h-60'), false);
    const summary = container.querySelector('button');
    assert.ok(summary);
    await act(async () => { summary.click(); });
    assert.equal(container.querySelector('[data-thinking-body]'), null, 'a click folds restored thinking');
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

test.after(async () => { await dom.happyDOM.close(); });
