import { displayMessageText } from '@/lib/chatMessageText';
import BrowserVoiceControls from '@/components/BrowserVoiceControls';
import { memo, useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useId } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { ArrowUp, Square, User, AlertCircle, Copy, Check, X, Trash2, Minimize2, Maximize2, ChevronDown, Wrench, PanelRightClose, PanelRightOpen, Plus, Mic, Loader2, Pencil, FolderOpen, ImagePlus } from 'lucide-react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useAgent, type ChatMessage } from '@/contexts/AgentContext';
import { labelForProviderRef, resolveProviderRefArg } from '@/contexts/modelPicker.logic';
import SessionPicker from '@/components/SessionPicker';
import RouteUsage from '@/components/RouteUsage';
import { useAvailableAgents, useNavAccess } from '@/hooks/useNavAccess';
import { NotAvailable } from '@/components/auth/NotAvailable';
import { Button, Card } from '@/components/ui';
import DashboardChatWorkspace from '@/pages/DashboardChatWorkspace';
import { useDraft } from '@/hooks/useDraft';
import { getLocale, t } from '@/lib/i18n';
import {
  commandsFor,
  helpText,
  isSlashCommand,
  matchCommands,
  parseCommand,
  type CommandSpec,
} from '@/lib/slashCommands';
import { awaitsExplicitSend, holdForExplicitSend, releaseExplicitSend } from '@/pages/chatUrlPrompt.logic';
import { chatInputFocusOwner, nextChatInputRefocus } from '@/pages/chatInputRefocus.logic';
import ToolCallCard from '@/components/ToolCallCard';
import { ArtifactCard } from '@/components/ArtifactCard';
import { OutlineEditModal } from '@/components/OutlineEditModal';
import { ThinkingTranscript } from '@/components/ThinkingTranscript';
import { holdBubbleHeight, thinkingPanelOpen } from '@/lib/thinkingScroll';
import { READER_LEAVE_PX, isNearBottom, shouldPinTranscript } from '@/pages/agentChatScroll';
import { bubbleRests, emptyEntrance, noteRestedMessages, type EntranceMemory } from '@/pages/chatEntrance.logic';
import { collapseChatBlankRuns } from '@/lib/chatDisplay';
import ApprovalBanner from '@/components/ApprovalBanner';
import { AutonomySelect } from '@/components/AutonomySelect';
import { QuickPromptButton, QuickPromptSendHint } from '@/components/QuickPromptButton';
import { DislikeFeedbackDialog, TurnFeedbackButtons } from '@/components/TurnFeedback';
import { turnKeyAt, type DislikeReason, type TurnVerdict } from '@/lib/turnFeedback';
import { saveTurnFeedback, useTurnFeedback } from '@/lib/useTurnFeedback';
import { loadQuickPrompts, resolveQuickPromptSend } from '@/lib/quickPrompts';
import { useQuickPrompts } from '@/lib/useQuickPrompts';
import { CONTEXT_BAR_WIDTH, resolveContextBarState } from '@/lib/contextBar';
import { ApiError, uploadAgentWorkspaceFile, uploadChatImage } from '@/lib/api';
import { generateUUID } from '@/lib/uuid';
import {
  DEFAULT_WORKBENCH_AUTONOMY,
  loadWorkbenchAutonomy,
  saveWorkbenchAutonomy,
  clampWorkbenchAutonomy,
  maxAutonomyForRole,
  type WorkbenchAutonomy,
} from '@/lib/workbenchAutonomy';
import {
  CHAT_UPLOAD_MAX_BYTES,
  CHAT_UPLOAD_MAX_FILES,
  composeUploadMessage,
  cwdRelativeUploadPath,
  displayUploadMessage,
  sessionUploadWorkspacePath,
  uniqueUploadFileName,
} from '@/lib/chatUpload';
import { splitChatHtmlBlocks } from '@/lib/chatHtmlPreview';
import { artifactKind } from '@/lib/artifactKind';
import { groupIllustratedBubbles } from '@/lib/chatIllustrated';
import {
  chatTranscriptClass,
  composerDockClass,
  liveAnswerGroupIndex,
  steerCaptionVisible,
  steerComposer,
} from '@/lib/steerTurn.logic';
import { extractMcpToolText, extractToolImages, stripImageMarkers } from '@/lib/chatImages';
import { ChatImagePreview } from '@/components/ChatImagePreview';
import { sanitizeSessionTitle } from '@/lib/workbenchSession';
import { composeOutlineContinuePrompt, shouldShowOutlineEditButton } from '@/lib/outlineDraft';
import { composeInstalledSkillMessage, parseHomeSkillDisplay, titleFromUserMessage, type HomeSkillRef } from '@/lib/homeSend';
import { stripProvideData } from '@/lib/iframeAsk';
import { canOpenDashboard } from '@/lib/platformUser';
import { HomeSkillChip } from '@/components/HomeSkillChip';
import { InstalledSkillButton, type InstalledSkillPick } from '@/components/InstalledSkillButton';
import { basePath } from '@/lib/basePath';

const DRAFT_KEY_PREFIX = 'agent-chat';

function AgentAvatar({ className }: { className: string }) {
  return (
    <img
      src={`${basePath}/_app/agent-avatar.png`}
      alt=""
      className={`shrink-0 object-contain ${className}`}
    />
  );
}

type PendingAttach = {
  id: string;
  filename: string;
  size: number;
  mime: string;
  cwdRel: string;
  workspacePath: string;
  status: 'uploading' | 'ready' | 'error';
  previewUrl?: string;
};

// Open chat links in a new tab so navigation never replaces the live chat
// page. In-page anchors (e.g. GFM footnote refs) keep default navigation.
const markdownComponents: Components = {
  a: ({ node: _node, href, ...props }) =>
    href?.startsWith('#') ? (
      <a {...props} href={href} />
    ) : (
      <a {...props} href={href} target="_blank" rel="noopener noreferrer" />
    ),
};

/** Grow the message box to fit its text, up to the height at which it scrolls. */
function fitComposerHeight(field: HTMLTextAreaElement): void {
  field.style.height = 'auto';
  field.style.height = `${Math.min(field.scrollHeight, 200)}px`;
}

/** Format token count with commas (e.g., 12345 -> "12,345"). */
function fmtTokens(n: number): string {
  return n.toLocaleString();
}

/** Compact context meter for the composer. Exact counts stay on the tooltip. */
function ContextBar({ contextMaxTokens, contextModelWindow, contextInputTokens, contextInputTokensSource }: {
  contextMaxTokens: number | null;
  contextModelWindow: number | null;
  contextInputTokens: number | null;
  contextInputTokensSource: string | null;
}) {
  const state = resolveContextBarState(
    contextMaxTokens,
    contextModelWindow,
    contextInputTokens,
  );
  if (!state) return null;

  const approximate = contextInputTokensSource === 'estimate' || contextInputTokensSource === 'calibrated';
  const mark = approximate ? '~' : '';
  const percent = `${mark}${state.percent.toFixed(0)}%`;
  const label = `${t('agent.context_usage')} ${mark}${fmtTokens(state.used)} / ${fmtTokens(state.denominator)} ${percent}`;

  return (
    <span
      data-context-meter=""
      title={label}
      aria-label={label}
      className="inline-flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-pc-text-muted"
    >
      <span
        aria-hidden="true"
        data-context-bar-trim={state.trimMarkerIndex ?? undefined}
        className="relative h-1 w-8 overflow-hidden rounded-full"
        style={{ background: 'var(--pc-hover-strong)' }}
      >
        <span
          className="absolute inset-y-0 left-0 rounded-full"
          style={{ width: `${state.percent}%`, background: 'var(--pc-text-secondary)' }}
        />
        {state.trimMarkerIndex != null && (
          <span
            className="absolute inset-y-0 w-px"
            style={{
              left: `${(state.trimMarkerIndex / CONTEXT_BAR_WIDTH) * 100}%`,
              background: 'var(--pc-text-primary)',
            }}
          />
        )}
      </span>
      <span aria-hidden="true">{percent}</span>
    </span>
  );
}

/**
 * Dashboard chat at `/agent/:alias`. Stays inside the ops Layout.
 * The CDC workbench (`/workbench/:alias`) is a separate full-viewport surface.
 */
export default function AgentChat() {
  const { alias } = useParams<{ alias: string }>();
  const access = useNavAccess();
  if (!alias) {
    return <Navigate to="/agents" replace />;
  }
  const agentAlias = decodeURIComponent(alias);
  // Operators keep the durable dashboard chat. A signed-in account without
  // the operator pages may open only the agents the gateway lists for them.
  if (!access.operatorPages) {
    return <ScopedChatWorkspace alias={agentAlias} />;
  }
  return <DashboardChatWorkspace initialAlias={agentAlias} />;
}

function ScopedChatWorkspace({ alias }: { alias: string }) {
  const { loading, agents, error, retry } = useAvailableAgents(true);
  const allowed = useMemo(
    () => new Set(agents.filter((agent) => agent.enabled).map((agent) => agent.alias)),
    [agents],
  );
  if (loading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="h-8 w-8 border-2 rounded-full animate-spin border-pc-border border-t-pc-accent" />
      </div>
    );
  }
  if (error !== null) {
    return <AvailabilityLoadError error={error} onRetry={retry} />;
  }
  if (!allowed.has(alias)) {
    return <NotAvailable access="not-available" />;
  }
  return <DashboardChatWorkspace initialAlias={alias} allowedAliases={allowed} />;
}

function AvailabilityLoadError({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div className="p-6">
      <Card padded={false} className="p-6 w-full max-w-lg" data-agents-load-error="">
        <div className="flex items-center gap-2 mb-2">
          <AlertCircle className="h-5 w-5 shrink-0 text-status-error" />
          <h2 className="text-lg font-semibold" style={{ color: 'var(--pc-text-primary)' }}>
            {t('agent.availability_load_failed')}
          </h2>
        </div>
        {error && (
          <p className="text-sm mb-4 break-words" style={{ color: 'var(--pc-text-muted)' }}>
            {error}
          </p>
        )}
        <Button size="sm" onClick={onRetry} data-agents-retry="">
          {t('common.retry')}
        </Button>
      </Card>
    </div>
  );
}

/** Status snapshot a chat pane pushes up to the workbench sidebar. */
export interface AgentChatStatus {
  typing: boolean;
  messageCount: number;
  /** First user-message preview, used as the session label. */
  preview?: string;
}

interface ChatUrlRequest {
  fresh: boolean;
  prompt: string | null;
  finish: () => void;
}

/**
 * Full chat view for a single agent. Must be rendered inside an
 * `<AgentProvider>` (it calls `useAgent()` internally). Exported so the
 * multi-agent `ChatWorkspace` can mount one instance per open chat and keep
 * them all alive simultaneously.
 *
 * `onStatus` lets the host (the workbench) observe live typing / message-count
 * changes per pane without itself subscribing to the agent context — used to
 * drive the streaming and unread indicators in the left sidebar.
 */
export function AgentChatInner({
  agentAlias,
  onStatus,
  sessionTitle,
  onRenameSession,
  rightPanelCollapsed,
  onToggleRightPanel,
  initialPrompt,
  onInitialPromptConsumed,
  initialAutonomy,
  initialFiles,
  autonomyScope,
  userRole,
  userId,
  sessionSkill,
  urlRequest,
}: {
  agentAlias: string;
  onStatus?: (s: AgentChatStatus) => void;
  sessionTitle?: string;
  onRenameSession?: (name: string) => void;
  rightPanelCollapsed?: boolean;
  onToggleRightPanel?: () => void;
  initialPrompt?: string;
  onInitialPromptConsumed?: () => void;
  initialAutonomy?: WorkbenchAutonomy;
  initialFiles?: File[];
  autonomyScope?: string;
  userRole?: string;
  userId?: string;
  sessionSkill?: HomeSkillRef;
  urlRequest?: ChatUrlRequest;
}) {
  const {
    messages,
    sendMessage,
    connected,
    error,
    typing,
    streamingContent,
    streamingThinking,
    streamingThinkingStartedAt,
    streamingThinkingSeconds,
    followUpAnswer,
    currentModel,
    availableModels,
    modelLabels,
    switchModel,
    modelLoading,
    deleteMessage,
    clearAllMessages,
    startNewSession,
    hydrated,
    addLocalMessage,
    abortSession,
    pendingApproval,
    respondToApproval,
    contextMaxTokens,
    contextModelWindow,
    contextInputTokens,
    contextInputTokensSource,
    sessionId,
    conversationLimited,
    retryConnection,
    conversationPerSocket,
    startsConversationOnSend,
    unsentMessage,
    takeUnsentMessage,
    checkCodexUsage,
    codexUsageAvailable,
    routeReady,
    activeRoute,
    liveConversationUsage,
    modelInfoVersion,
  } = useAgent();
  // A signed-in account without the operator dashboard cannot switch the
  // model, upload, or open the workspace. The workbench has no OIDC session,
  // so this stays open there; the platform role gate is separate.
  // The workbench passes the account role and has no dashboard session, so
  // `useNavAccess()` would treat that account as a paired operator. A role
  // wins; the dashboard chat still follows the session.
  const operator = userRole !== undefined
    ? canOpenDashboard(userRole)
    : useNavAccess().operatorPages;
  // Every workbench role may switch the agent model. Dashboard accounts still
  // follow the operator-pages gate.
  const canSwitchModel = userRole !== undefined || operator;
  const commands = useMemo(() => commandsFor(operator, canSwitchModel), [operator, canSwitchModel]);
  // The command popover shows while the box holds only a command token (a
  // single leading '/' with no space yet) that matches at least one command.
  const commandHintFor = useCallback((value: string): boolean => (
    /^\/[^/\s]*$/.test(value) && matchCommands(value.slice(1), commands).length > 0
  ), [commands]);
  // With one conversation per socket, no socket is open between
  // conversations, and a message is what opens the next one.
  const canSend = connected || startsConversationOnSend;
  // Nothing can be typed while the conversation is connecting, still loading,
  // or mid-turn.
  const composerDisabled = !canSend || typing || !hydrated;

  // Keyed by conversation, not just alias: with the same agent open in two
  // panes an alias-only key would make both share one draft.
  const draftKey = `${DRAFT_KEY_PREFIX}.${agentAlias}.${sessionId}`;
  const { draft, saveDraft, clearDraft } = useDraft(draftKey);
  const [input, setInput] = useState(draft);
  const inputValueRef = useRef(input);
  const writeInput = useCallback((value: string) => {
    inputValueRef.current = value;
    setInput(value);
  }, []);
  const saveDraftRef = useRef(saveDraft);
  saveDraftRef.current = saveDraft;
  const applyInput = useCallback((next: string | ((prev: string) => string)) => {
    const value = typeof next === 'function' ? next(inputValueRef.current) : next;
    writeInput(value);
    saveDraftRef.current(value);
  }, [writeInput]);
  useEffect(() => {
    if (unsentMessage === null) return;
    applyInput((typed) => (typed ? `${unsentMessage}\n${typed}` : unsentMessage));
    takeUnsentMessage();
  }, [unsentMessage, applyInput, takeUnsentMessage]);
  const quickPrompts = useQuickPrompts(userId);
  const isWorkbench = Boolean(onRenameSession || onToggleRightPanel || autonomyScope);
  const [outlineDraft, setOutlineDraft] = useState<string | null>(null);
  const feedbackEntries = useTurnFeedback();
  const [dislikeKey, setDislikeKey] = useState<string | null>(null);
  const [feedbackSaving, setFeedbackSaving] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const likeTurn = useCallback((key: string, verdict?: TurnVerdict) => {
    void saveTurnFeedback({
      sessionId,
      messageKey: key,
      verdict: verdict === 'like' ? null : 'like',
    });
  }, [sessionId]);
  const persistAutonomyScope = autonomyScope ?? sessionId;
  const maxAutonomy = maxAutonomyForRole(userRole);
  const [autonomy, setAutonomy] = useState<WorkbenchAutonomy>(() =>
    clampWorkbenchAutonomy(
      initialAutonomy
        ?? loadWorkbenchAutonomy(persistAutonomyScope)
        ?? DEFAULT_WORKBENCH_AUTONOMY,
      maxAutonomy,
    ),
  );
  const [showModelDropdown, setShowModelDropdown] = useState(false);
  // Slash-command autocomplete popover. Shown while the input begins
  // with a single '/' and the token still matches at least one command.
  const [showCommandHint, setShowCommandHint] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const allowSessionTools = userRole === undefined || canOpenDashboard(userRole);
  const [compact, setCompact] = useState(() => {
    if (!allowSessionTools) return false;
    try { return localStorage.getItem('zeroclaw_chat_compact') === '1'; } catch { return false; }
  });
  // Tool execution is plumbing, not chat. Default off so tool_call /
  // tool_result frames do not surface inline in the conversation transcript.
  // Toggleable from the chat toolbar (Wrench button). The WebSocket lives in
  // AgentContext, which always pushes tool cards into messages; this toggle
  // filters them at render time so toggling on retroactively reveals prior
  // tool activity.
  const [showToolActivity, setShowToolActivity] = useState(() => {
    if (!allowSessionTools) return false;
    try { return localStorage.getItem('zeroclaw_show_tool_activity') === '1'; } catch { return false; }
  });

  const transcriptRef = useRef<HTMLDivElement>(null);
  // Stick to the latest line only while the reader is already there.
  // Assigning scrollTop on every token, or scrolling an ancestor with
  // scrollIntoView, reads as jitter. The flag ignores the assignment's own event.
  const followTranscriptRef = useRef(true);
  const pinningTranscriptRef = useRef(false);
  const pinGenerationRef = useRef(0);
  // The ids on screen when this session finished loading. They must not fade in again.
  const entranceRef = useRef<EntranceMemory>(emptyEntrance);
  entranceRef.current = noteRestedMessages(entranceRef.current, hydrated, sessionId, messages);
  const wasTypingRef = useRef(false);
  if (typing && !wasTypingRef.current) followTranscriptRef.current = true;
  wasTypingRef.current = typing;
  // The live bubble and the committed reply share one React key, so the
  // markdown tree stays mounted when the turn ends.
  const streamKeyRef = useRef<string | null>(null);
  const streamSerialRef = useRef(0);
  const settledKeysRef = useRef<Map<string, string>>(new Map());
  const liveStampRef = useRef<Date | null>(null);
  if (typing) {
    if (!liveStampRef.current) liveStampRef.current = new Date();
  } else {
    liveStampRef.current = null;
  }
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const modelMenuId = useId();
  const modelMenuOpen = showModelDropdown && availableModels.length > 0;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modelDropdownRef = useRef<HTMLDivElement>(null);
  const consumedInitialRef = useRef(false);
  const [attachments, setAttachments] = useState<PendingAttach[]>([]);
  const [installedSkill, setInstalledSkill] = useState<InstalledSkillPick | null>(null);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const [dragOver, setDragOver] = useState(false);
  const [renamingTitle, setRenamingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [attachHint, setAttachHint] = useState<string | null>(null);

  useEffect(() => {
    if (renamingTitle) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }
  }, [renamingTitle]);

  useEffect(() => {
    writeInput(draft);
  }, [draftKey, draft, writeInput]);

  const prependToComposer = useCallback((text: string) => {
    applyInput((typed) => (typed ? `${text}\n${typed}` : text));
  }, [applyInput]);

  const [caretPendingFor, setCaretPendingFor] = useState<string | null>(null);
  const urlProgress = useRef<{ request: ChatUrlRequest; outgoingSession: string | null } | null>(null);
  useEffect(() => {
    if (!urlRequest) {
      urlProgress.current = null;
      return;
    }
    const progress = urlProgress.current;
    if (progress?.request === urlRequest) {
      if (progress.outgoingSession === null || progress.outgoingSession === sessionId) return;
    } else if (urlRequest.fresh && !conversationPerSocket) {
      if (!hydrated) return;
      if (startNewSession({ keepRunningTurn: true })) {
        urlProgress.current = { request: urlRequest, outgoingSession: sessionId };
        return;
      }
    }
    urlProgress.current = { request: urlRequest, outgoingSession: null };
    if (urlRequest.prompt) {
      prependToComposer(urlRequest.prompt);
      holdForExplicitSend(draftKey, urlRequest.prompt);
      setCaretPendingFor(draftKey);
    }
    urlRequest.finish();
  }, [urlRequest, conversationPerSocket, hydrated, startNewSession, sessionId, draftKey, prependToComposer]);

  useEffect(() => {
    if (caretPendingFor === null) return;
    const field = inputRef.current;
    if (caretPendingFor !== draftKey || !field) {
      setCaretPendingFor(null);
      return;
    }
    fitComposerHeight(field);
    if (composerDisabled) return;
    setCaretPendingFor(null);
    setShowCommandHint(commandHintFor(field.value));
    const focused = document.activeElement;
    if (focused && focused !== document.body && focused !== field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [caretPendingFor, draftKey, composerDisabled, commandHintFor]);

  function startTitleRename() {
    if (!onRenameSession) return;
    setTitleDraft(sanitizeSessionTitle(sessionTitle) ?? (sessionTitle?.trim() || ''));
    setRenamingTitle(true);
  }

  function submitTitleRename() {
    if (!renamingTitle) return;
    const next = sanitizeSessionTitle(titleDraft);
    setRenamingTitle(false);
    if (next && onRenameSession) onRenameSession(next);
  }

  // Report live status up to the workbench (sidebar indicators + session title).
  useEffect(() => {
    const first = messages.find((m) => m.role === 'user' && !m.ephemeral && !m.notice);
    const preview = first
      ? (sanitizeSessionTitle(titleFromUserMessage(first.content, sessionSkill?.label)) ?? undefined)
      : undefined;
    onStatus?.({ typing, messageCount: messages.length, preview });
  }, [typing, messages, onStatus, sessionSkill?.label]);

  const headingTitle =
    sanitizeSessionTitle(sessionTitle)
    ?? sanitizeSessionTitle(sessionSkill?.label)
    ?? (sessionTitle?.trim() || agentAlias);
  // Scroll to bottom on new messages / streaming.
  // Note: WebSocket lifecycle, hydration, and tool_call/tool_result handling
  // moved to AgentContext. Tool activity is filtered at render
  // time below using `showToolActivity`, not at the message-handler layer.
  useLayoutEffect(() => {
    const pane = transcriptRef.current;
    if (!pane || !shouldPinTranscript(followTranscriptRef.current, pane)) return;
    // The scroll event is delivered after this effect. Leave the flag set
    // until that event, or the pin is read as the reader leaving and the
    // next token yanks the thread back.
    const generation = pinGenerationRef.current + 1;
    pinGenerationRef.current = generation;
    pinningTranscriptRef.current = true;
    pane.scrollTop = pane.scrollHeight;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (pinGenerationRef.current !== generation) return;
        pinningTranscriptRef.current = false;
      });
    });
  }, [messages, typing, streamingContent, streamingThinking]);

  const refocusArmedRef = useRef(false);
  useEffect(() => {
    const el = inputRef.current;
    const action = nextChatInputRefocus({
      armed: refocusArmedRef.current,
      typing,
      inputEnabled: canSend && hydrated,
      inputVisible: el !== null && el.getClientRects().length > 0,
      focusOwner: chatInputFocusOwner(document.activeElement, document.body, el, null),
    });
    if (action === 'arm') refocusArmedRef.current = true;
    if (action === 'focus' || action === 'skip') refocusArmedRef.current = false;
    if (action === 'focus') el?.focus();
  }, [typing, canSend, hydrated]);

  // Close model dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target as Node)) {
        setShowModelDropdown(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Escape closes the model menu, as it does the conversation picker's, so
  // keyboard users can dismiss it. An Escape that a React handler or an
  // earlier `document` listener already took (`preventDefault`), or one that
  // ends an IME composition, is left alone; dialogs listen on `window`, which
  // runs after this. Focus goes back to the button only if it was in the
  // picker (or nowhere), so Escape in the composer doesn't pull focus away.
  useEffect(() => {
    if (!modelMenuOpen) return;
    function handleEscape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      setShowModelDropdown(false);
      const active = document.activeElement;
      if (!active || active === document.body || modelDropdownRef.current?.contains(active)) {
        modelButtonRef.current?.focus();
      }
    }
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [modelMenuOpen]);

  /**
   * Slash-command dispatcher. Returns true when `trimmed` was handled
   * as a command (and therefore must NOT be sent to the model as a prompt).
   * Commands drive existing session primitives — clear/reset and model switch —
   * and surface their feedback as local info messages, never to the gateway.
   */
  const runCommand = useCallback((trimmed: string): boolean => {
    if (!isSlashCommand(trimmed)) return false;

    const { command, args } = parseCommand(trimmed);
    switch (command) {
      case 'help':
        addLocalMessage(helpText());
        return true;

      case 'clear':
        clearAllMessages();
        addLocalMessage(t('agent.cmd_cleared'));
        return true;

      // Was an alias for /clear, which deleted the conversation. Now that an
      // agent can hold several, "new" means what it says: start another one and
      // leave this one on the gateway.
      case 'new':
        if (!startNewSession()) {
          addLocalMessage(t('agent.sessions_unavailable'));
        }
        return true;

      case 'upload':
        if (!operator) {
          addLocalMessage(t('auth.not_available'));
          return true;
        }
        // Same picker as the attach button — the input click is allowed here
        // because runCommand fires from the user's Enter keypress, keeping
        // the browser's user-activation requirement satisfied.
        fileInputRef.current?.click();
        return true;

      case 'model': {
        if (!canSwitchModel) {
          addLocalMessage(t('auth.not_available'));
          return true;
        }
        const name = args.trim();
        const currentLabel = currentModel
          ? labelForProviderRef(currentModel, modelLabels)
          : null;
        if (!name) {
          const current = currentLabel
            ? t('agent.cmd_model_current').replace('{model}', currentLabel)
            : t('agent.cmd_model_none');
          const list = availableModels.length > 0
            ? `\n${t('agent.cmd_model_available').replace('{models}', availableModels.map((ref) => labelForProviderRef(ref, modelLabels)).join(', '))}`
            : '';
          addLocalMessage(`${current}${list}`);
          return true;
        }
        if (name === currentModel || name === currentLabel) {
          addLocalMessage(t('agent.cmd_model_current').replace('{model}', currentLabel ?? name));
          return true;
        }
        const target = resolveProviderRefArg(name, availableModels, modelLabels);
        if (availableModels.length > 0 && !target) {
          addLocalMessage(
            t('agent.cmd_model_unknown')
              .replace('{model}', name)
              .replace('{models}', availableModels.map((ref) => labelForProviderRef(ref, modelLabels)).join(', ')),
          );
          return true;
        }
        const ref = target ?? name;
        // switchModel silently no-ops while another switch is in flight, which
        // looks like the command was ignored. Surface that state explicitly.
        if (modelLoading) {
          addLocalMessage(t('agent.cmd_model_busy'));
          return true;
        }
        addLocalMessage(
          t('agent.cmd_model_switching').replace('{model}', labelForProviderRef(ref, modelLabels)),
        );
        void switchModel(ref).catch(() => {
          addLocalMessage(
            t('agent.cmd_model_failed').replace('{model}', labelForProviderRef(ref, modelLabels)),
          );
        });
        return true;
      }

      default:
        addLocalMessage(t('agent.cmd_unknown').replace('{cmd}', `/${command}`));
        return true;
    }
  }, [addLocalMessage, clearAllMessages, startNewSession, currentModel, availableModels, modelLabels, switchModel, modelLoading, operator, canSwitchModel]);

  const [voiceSubmitRequested, setVoiceSubmitRequested] = useState<string | null>(null);
  const cancelVoiceCapture = useRef<(() => void) | null>(null);
  const cancelVoiceAutoSend = useRef<(() => void) | null>(null);
  const handleSend = () => {
    const trimmed = input.trim();
    const ready = attachments.filter((a) => a.status === 'ready');
    if (attachments.some((a) => a.status === 'uploading')) return;

    if (isSlashCommand(trimmed)) {
      runCommand(trimmed);
      setShowCommandHint(false);
      writeInput('');
      clearDraft();
      if (inputRef.current) {
        inputRef.current.style.height = 'auto';
        inputRef.current.focus();
      }
      return;
    }

    if (!connected && !startsConversationOnSend) return;
    if (!trimmed && ready.length === 0 && !installedSkill) return;

    const literal = trimmed.startsWith('//');
    const typed = literal
      ? trimmed.slice(1)
      : resolveQuickPromptSend(trimmed, loadQuickPrompts(userId)).text;
    const text = composeInstalledSkillMessage({
      userText: typed,
      skill: installedSkill ? { id: installedSkill.id, title: installedSkill.title } : null,
      locale: getLocale(),
    });
    const payload = ready.length
      ? composeUploadMessage(
          text,
          ready.map((a) => ({ cwdRel: a.cwdRel, filename: a.filename, mime: a.mime })),
        )
      : text;
    sendMessage(payload, isWorkbench ? clampWorkbenchAutonomy(autonomy, maxAutonomy) : undefined);
    setInstalledSkill(null);
    setAttachments((prev) => {
      for (const a of prev) {
        if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
      }
      return [];
    });
    setAttachHint(null);
    setShowCommandHint(false);
    writeInput('');
    clearDraft();
    releaseExplicitSend(draftKey, input);
    if (inputRef.current) {
      inputRef.current.style.height = 'auto';
      inputRef.current.focus();
    }
  };

  useEffect(() => {
    if (!voiceSubmitRequested) return;
    setVoiceSubmitRequested(null);
    if (
      voiceSubmitRequested === draftKey
      && !awaitsExplicitSend(draftKey, input)
      && canSend
      && (hydrated || startsConversationOnSend)
      && !typing
      && input.trim()
      && !isSlashCommand(input.trim())
    ) handleSend();
  });

  const addFiles = useCallback(
    async (fileList: File[]): Promise<Array<{ cwdRel: string; filename: string; mime: string }>> => {
      if (fileList.length === 0) return [];
      setAttachHint(null);
      const prev = attachmentsRef.current;
      let room = Math.max(0, CHAT_UPLOAD_MAX_FILES - prev.length);
      if (fileList.length > room) setAttachHint(t('workbench.attach_too_many'));
      const jobs: Array<{ id: string; file: File; filename: string; path: string }> = [];
      const extras: PendingAttach[] = [];
      const used = prev.map((a) => a.filename);
      for (const file of fileList) {
        if (room <= 0) break;
        if (file.size > CHAT_UPLOAD_MAX_BYTES) {
          setAttachHint(t('workbench.attach_too_large').replace('{name}', file.name));
          continue;
        }
        const filename = uniqueUploadFileName(used, file.name);
        used.push(filename);
        const id = generateUUID();
        const path = sessionUploadWorkspacePath(sessionId, filename);
        jobs.push({ id, file, filename, path });
        extras.push({
          id,
          filename,
          size: file.size,
          mime: file.type,
          cwdRel: cwdRelativeUploadPath(filename),
          workspacePath: path,
          status: 'uploading',
          previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
        });
        room -= 1;
      }
      if (extras.length === 0) return [];
      setAttachments((cur) => [...cur, ...extras]);
      const uploaded: Array<{ cwdRel: string; filename: string; mime: string }> = [];
      for (const job of jobs) {
        try {
          await uploadAgentWorkspaceFile(agentAlias, job.path, job.file);
          setAttachments((cur) =>
            cur.map((a) => (a.id === job.id ? { ...a, status: 'ready' } : a)),
          );
          uploaded.push({
            cwdRel: cwdRelativeUploadPath(job.filename),
            filename: job.filename,
            mime: job.file.type,
          });
        } catch {
          setAttachments((cur) =>
            cur.map((a) => (a.id === job.id ? { ...a, status: 'error' } : a)),
          );
          setAttachHint(t('workbench.attach_failed').replace('{name}', job.file.name));
        }
      }
      return uploaded;
    },
    [agentAlias, sessionId],
  );

  useEffect(() => {
    if (consumedInitialRef.current) return;
    const trimmed = (initialPrompt ?? '').trim();
    const files = initialFiles ?? [];
    const bootstrapping = initialPrompt !== undefined || files.length > 0;
    if (!bootstrapping) return;
    if (!trimmed && files.length === 0) {
      consumedInitialRef.current = true;
      onInitialPromptConsumed?.();
      return;
    }
    if (isSlashCommand(trimmed) && files.length === 0) {
      consumedInitialRef.current = true;
      runCommand(trimmed);
      onInitialPromptConsumed?.();
      return;
    }
    if (!connected && !startsConversationOnSend) return;
    consumedInitialRef.current = true;
    void (async () => {
      const ready = files.length > 0 ? await addFiles(files) : [];
      const text = trimmed.startsWith('//') ? trimmed.slice(1) : trimmed;
      if (!text && ready.length === 0) {
        onInitialPromptConsumed?.();
        return;
      }
      const payload = ready.length ? composeUploadMessage(text, ready) : text;
      sendMessage(payload, isWorkbench ? clampWorkbenchAutonomy(autonomy, maxAutonomy) : undefined);
      setAttachments((prev) => {
        for (const a of prev) {
          if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
        }
        return [];
      });
      onInitialPromptConsumed?.();
    })();
  }, [initialPrompt, initialFiles, connected, runCommand, sendMessage, onInitialPromptConsumed, autonomy, addFiles]);

  const removeAttachment = (id: string) => {
    setAttachments((prev) => {
      const target = prev.find((a) => a.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((a) => a.id !== id);
    });
  };

  const isComposingRef = useRef(false);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && showCommandHint) {
      // Taken here, so the same Escape doesn't also close the model menu.
      e.preventDefault();
      setShowCommandHint(false);
      return;
    }
    if (e.key === 'Tab' && !e.shiftKey && !e.nativeEvent.isComposing && !isComposingRef.current) {
      const expanded = resolveQuickPromptSend(input, loadQuickPrompts(userId));
      if (expanded.text !== input.trim()) {
        e.preventDefault();
        applyInput(expanded.text);
        requestAnimationFrame(() => {
          const el = inputRef.current;
          if (!el) return;
          el.style.height = 'auto';
          el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
          el.focus();
          el.setSelectionRange(expanded.text.length, expanded.text.length);
        });
      }
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !isComposingRef.current) {
      e.preventDefault();
      handleSend();
    }
  };

  const [uploading, setUploading] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const uploadImages = useCallback(async (files: Iterable<File>) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    setUploading(true);
    try {
      for (const file of list) {
        if (file.type && !file.type.startsWith('image/')) {
          addLocalMessage(t('agent.upload_not_image').replace('{name}', file.name));
          continue;
        }
        try {
          const res = await uploadChatImage(agentAlias, file);
          applyInput((prev) => `${prev && !prev.endsWith(' ') ? `${prev} ` : prev}${res.marker} `);
        } catch (err) {
          const message = err instanceof ApiError
            ? err.envelope.message
            : err instanceof Error ? err.message : String(err);
          addLocalMessage(t('agent.upload_failed').replace('{error}', message));
        }
      }
    } finally {
      setUploading(false);
      inputRef.current?.focus();
    }
  }, [agentAlias, addLocalMessage, applyInput]);

  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    // Typing takes the draft back from dictation; it must not be sent without a click.
    cancelVoiceAutoSend.current?.();
    applyInput(value);
    // Show the command popover while typing the command token (a single
    // leading '/' with no space yet). Hide once the user moves to arguments or
    // the token no longer matches any command.
    const showHint = /^\/[^/\s]*$/.test(value) && matchCommands(value.slice(1)).length > 0;
    setShowCommandHint(showHint);
    e.target.style.height = 'auto';
    e.target.style.height = `${Math.min(e.target.scrollHeight, 200)}px`;
  };

  // Apply a command from the autocomplete popover: fill the input with the
  // command and a trailing space (for arg-taking commands) or dispatch it
  // immediately when it takes no further input.
  const applyCommandHint = useCallback((spec: CommandSpec) => {
    setShowCommandHint(false);
    const takesArgs = spec.usage.includes('[');
    applyInput(`/${spec.name}${takesArgs ? ' ' : ''}`);
    inputRef.current?.focus();
  }, [applyInput]);

  const matchedCommands: CommandSpec[] = /^\/[^/\s]*$/.test(input)
    ? matchCommands(input.slice(1), commands)
    : [...commands];

  const handleEditOutline = useCallback((content: string) => {
    const text = content.trim();
    if (!text) return;
    setOutlineDraft(text);
  }, []);

  const handleCopy = useCallback((msgId: string, content: string) => {
    const onSuccess = () => {
      setCopiedId(msgId);
      setTimeout(() => setCopiedId((prev) => (prev === msgId ? null : prev)), 2000);
    };

    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(content).then(onSuccess).catch(() => {
        fallbackCopy(content) && onSuccess();
      });
    } else {
      fallbackCopy(content) && onSuccess();
    }
  }, []);

  const handleDeleteMessage = useCallback((msgId: string) => {
    deleteMessage(msgId);
  }, [deleteMessage]);

  const handleClearAll = useCallback(() => {
    clearAllMessages();
  }, [clearAllMessages]);

  // Stop button: POST /api/sessions/{id}/abort. The gateway cancels the
  // in-flight turn, the WS handler sends an `error` frame which our
  // onMessage handler already maps to typing=false.
  const handleAbort = useCallback(async () => {
    try {
      await abortSession();
    } catch {
      // Best-effort: surface nothing if the abort itself fails. The
      // user can retry, and any leaked typing state clears on the next
      // server frame.
    }
  }, [abortSession]);

  const toggleCompact = useCallback(() => {
    setCompact((prev) => {
      const next = !prev;
      try { localStorage.setItem('zeroclaw_chat_compact', next ? '1' : '0'); } catch { /* noop */ }
      return next;
    });
  }, []);

  const toggleToolActivity = useCallback(() => {
    setShowToolActivity((prev) => {
      const next = !prev;
      try { localStorage.setItem('zeroclaw_show_tool_activity', next ? '1' : '0'); } catch { /* noop */ }
      return next;
    });
  }, []);

  /**
   * Fallback copy using a temporary textarea for HTTP contexts
   * where navigator.clipboard is unavailable.
   */
  function fallbackCopy(text: string): boolean {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
      return true;
    } catch {
      return false;
    } finally {
      document.body.removeChild(textarea);
    }
  }

  const handleModelSwitch = async (model: string) => {
    setShowModelDropdown(false);
    if (model === currentModel) return;
    try {
      await switchModel(model);
    } catch {
      // Error is already set by switchModel internally
    }
  };

  const composer = steerComposer({
    connected: connected || startsConversationOnSend,
    hydrated,
    typing,
    draft: input,
    uploading: attachments.some((file) => file.status === 'uploading'),
    hasSendPayload: Boolean(installedSkill) || attachments.some((file) => file.status === 'ready'),
    modelLoading,
    modelUnavailable: availableModels.length === 0 && currentModel === null,
  });

  return (
    /* translate="no" / notranslate: browser auto-translation (e.g.
       Chrome → Google Translate) rewrites text nodes into <font> wrappers.
       React reconciliation then trips "Failed to execute 'removeChild' on
       'Node'" and unmounts the view. The crash repro surface spans every
       dynamic-text region on this page: streaming output, ReactMarkdown
       message bodies, the {error} banner above the toolbar, and
       ApprovalBanner (whose <pre>{argumentsSummary}</pre> and per-second
       remainingSec re-render are at least as crash-prone as streaming).
       Hoisting the opt-out to the outermost container covers all of them
       with a single ancestor. Static UI chrome here localizes through
       t() i18n, so losing browser translation on it is intentional. */
    <div
      translate="no"
      className="notranslate relative flex h-full min-h-0 flex-col bg-pc-surface"
      onDragEnter={(e) => {
        if (!operator) return;
        e.preventDefault();
        if (e.dataTransfer.types.includes('Files')) setDragOver(true);
      }}
      onDragOver={(e) => {
        if (!operator) return;
        e.preventDefault();
        if (e.dataTransfer.types.includes('Files')) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (!operator) return;
        void addFiles([...e.dataTransfer.files]);
      }}
    >
      {dislikeKey && (
        <DislikeFeedbackDialog
          reason={feedbackEntries.find((entry) => entry.message_key === dislikeKey)?.reason}
          comment={feedbackEntries.find((entry) => entry.message_key === dislikeKey)?.comment ?? ''}
          saving={feedbackSaving}
          error={feedbackError}
          onClose={() => {
            if (feedbackSaving) return;
            setDislikeKey(null);
            setFeedbackError(null);
          }}
          onSubmit={(reason: DislikeReason | null, comment: string) => {
            setFeedbackSaving(true);
            setFeedbackError(null);
            void saveTurnFeedback({
              sessionId,
              messageKey: dislikeKey,
              verdict: 'dislike',
              reason,
              comment,
            }).then(() => {
              setDislikeKey(null);
            }).catch(() => {
              setFeedbackError(t('workbench.feedback_save_failed'));
            }).finally(() => {
              setFeedbackSaving(false);
            });
          }}
        />
      )}
      <OutlineEditModal
        open={outlineDraft != null}
        value={outlineDraft ?? ''}
        onChange={(text) => setOutlineDraft(text)}
        onClose={() => setOutlineDraft(null)}
        onContinue={() => {
          if (!outlineDraft?.trim()) return;
          sendMessage(composeOutlineContinuePrompt(outlineDraft));
          setOutlineDraft(null);
        }}
        busy={!connected || typing}
      />
      {dragOver && (
        <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-xl border-2 border-dashed border-pc-accent bg-pc-accent/10">
          <p className="text-sm font-medium text-pc-accent">{t('workbench.attach_drop')}</p>
        </div>
      )}
      <div className="flex w-full min-w-0 items-center justify-between border-b border-pc-border px-4 py-3 overflow-hidden shrink-0">
        <div className="flex items-center gap-3 flex-1 min-w-0 overflow-hidden">
          <AgentAvatar className="h-9 w-9" />
          <div className="flex flex-col min-w-0 flex-1 overflow-hidden">
            {renamingTitle ? (
              <input
                ref={titleInputRef}
                value={titleDraft}
                aria-label={t('workbench.rename_session')}
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    submitTitleRename();
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setRenamingTitle(false);
                  }
                }}
                onBlur={submitTitleRename}
                placeholder={t('workbench.session_name_placeholder')}
                className="h-7 w-full max-w-md rounded-md border border-pc-border bg-pc-input px-2 text-sm font-semibold text-pc-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pc-focus)]"
              />
            ) : (
              <div className="flex min-w-0 items-center gap-1">
                <h2 className="text-sm font-semibold min-w-0 truncate text-pc-text" title={headingTitle}>
                  {headingTitle}
                </h2>
                {onRenameSession && (
                  <button
                    type="button"
                    onClick={startTitleRename}
                    aria-label={t('workbench.rename_session')}
                    title={t('workbench.rename_session')}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-pc-text-muted hover:bg-[var(--pc-hover)] hover:text-pc-text"
                  >
                    <Pencil className="size-3.5" />
                  </button>
                )}
              </div>
            )}
            {headingTitle !== agentAlias && (
              <p className="text-xs text-pc-text-muted truncate">{agentAlias}</p>
            )}
          </div>
        </div>
        <div className="flex items-center shrink-0 ml-2 gap-0.5">
          {!isWorkbench && operator && !conversationPerSocket && (
            <>
              <SessionPicker agentAlias={agentAlias} />
              <RouteUsage
                key={sessionId}
                activeRoute={activeRoute}
                currentModel={currentModel}
                codexUsageAvailable={codexUsageAvailable}
                routeReady={routeReady}
                liveUsage={liveConversationUsage}
                agentAlias={agentAlias}
                modelInfoVersion={modelInfoVersion}
                switching={modelLoading}
                connected={connected}
                busy={typing}
                sessionId={sessionId}
                fetchUsage={checkCodexUsage}
              />
              <Link
                to={`/agent/${encodeURIComponent(agentAlias)}/workspace`}
                className="inline-flex items-center gap-1 px-2 h-6 rounded-[var(--radius-md)] text-xs font-medium text-pc-text-secondary transition-colors hover:text-pc-text hover:bg-[var(--pc-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pc-focus)]"
                title={t('agentchat.open_workspace')}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {t('agentchat.files')}
              </Link>
            </>
          )}
          {allowSessionTools && (
            <>
              <button
                type="button"
                onClick={toggleCompact}
                aria-label={t('agent.compact_mode')}
                title={t('agent.compact_mode')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-pc-text-muted hover:bg-[var(--pc-hover)] hover:text-pc-text"
              >
                {compact ? <Maximize2 className="h-4 w-4" /> : <Minimize2 className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={toggleToolActivity}
                aria-label={showToolActivity ? t('agent.tool_activity_hide') : t('agent.tool_activity_show')}
                aria-pressed={showToolActivity}
                title={showToolActivity ? t('agent.tool_activity_hide') : t('agent.tool_activity_show')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-pc-text-muted hover:bg-[var(--pc-hover)] hover:text-pc-text"
              >
                <Wrench className="h-4 w-4" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleClearAll}
            disabled={messages.length === 0}
            aria-label={t('agent.clear_all')}
            title={t('agent.clear_all')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-pc-text-muted hover:bg-status-error/15 hover:text-status-error disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-pc-text-muted"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          {onToggleRightPanel && (
            <button
              type="button"
              onClick={onToggleRightPanel}
              aria-label={rightPanelCollapsed ? t('workbench.expand_right') : t('workbench.collapse_right')}
              title={rightPanelCollapsed ? t('workbench.expand_right') : t('workbench.collapse_right')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-pc-text-muted hover:bg-[var(--pc-hover)] hover:text-pc-text"
            >
              {rightPanelCollapsed ? <PanelRightOpen className="h-4 w-4" /> : <PanelRightClose className="h-4 w-4" />}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="px-4 py-2 border-b border-status-error/20 bg-status-error/10 text-status-error flex items-center gap-2 text-sm animate-fade-in">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      )}
      {conversationLimited && (
        <div
          data-conversation-limit=""
          className="px-4 py-2 border-b border-pc-border bg-pc-surface text-pc-text-secondary flex items-center gap-2 text-sm animate-fade-in"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span className="flex-1">{t('agent.conversation_limit')}</span>
          <button type="button" onClick={retryConnection} className="text-sm font-medium text-pc-accent">
            {t('common.retry')}
          </button>
        </div>
      )}
      {/* Messages area. */}
      <div
        ref={transcriptRef}
        className={chatTranscriptClass(compact)}
        onScroll={(event) => {
          const near = isNearBottom(event.currentTarget, READER_LEAVE_PX);
          if (pinningTranscriptRef.current) {
            pinningTranscriptRef.current = false;
            if (near) return;
          }
          followTranscriptRef.current = near;
        }}
      >
        {messages.length === 0 && !initialPrompt && (
          <div className="flex flex-col items-center justify-center h-full text-center animate-fade-in text-pc-text-muted">
            <AgentAvatar className="mb-4 h-14 w-14" />
            {hydrated ? (
              <>
                <p className="text-base font-semibold mb-1 text-pc-text">{isWorkbench ? t('workbench.brand') : t('agentchat.empty_title')}</p>
                <p className="text-sm text-pc-text-muted">{t('agent.start_conversation')}</p>
                {conversationPerSocket && (
                  <p data-conversation-scope-note="" className="text-xs mt-2 text-pc-text-faint">
                    {t('agent.conversation_ends_with_page')}
                  </p>
                )}
              </>
            ) : (
              <p className="text-sm text-pc-text-muted">{t('agent.session_loading')}</p>
            )}
          </div>
        )}

        {(() => {
          const bubbles = groupIllustratedBubbles(messages, showToolActivity);
          const streamIndex = liveAnswerGroupIndex(typing, followUpAnswer, bubbles);
          const showLive = typing && streamIndex < 0;
          if (showLive) {
            if (!streamKeyRef.current) {
              streamSerialRef.current += 1;
              streamKeyRef.current = `live-${streamSerialRef.current}`;
            }
          } else if (!typing && streamKeyRef.current) {
            const last = messages.at(-1);
            if (
              last
              && last.role === 'agent'
              && !last.toolCall
              && !last.notice
              && (last.content.trim() || last.thinking)
            ) {
              settledKeysRef.current.set(last.id, streamKeyRef.current);
            }
            streamKeyRef.current = null;
          }
          const liveKey = streamKeyRef.current;
          const liveItem: ChatMessage | null = showLive ? {
            id: liveKey ?? 'live-answer',
            role: 'agent',
            content: '',
            timestamp: liveStampRef.current ?? new Date(),
          } : null;
          const groups = liveItem ? [...bubbles, [liveItem]] : bubbles;
          const prose = messages.filter((row) => (
            row.role === 'agent' && !row.toolCall && !row.notice && !row.ephemeral && row.content.trim()
          ));
          const proseTexts = prose.map((row) => row.content);
          const proseIndex = new Map(prose.map((row, index) => [row.id, index]));
          return (
            <>
              {groups.map((items, idx) => {
                const prev = groups[idx - 1];
                const previousUserText = prev?.[0]?.role === 'user'
                  ? messageModelText(prev[0])
                  : '';
                const streamingHere = showLive ? idx === groups.length - 1 : idx === streamIndex;
                const head = items[0];
                const pinnedKey = items.length === 1 && head
                  ? settledKeysRef.current.get(head.id)
                  : undefined;
                const rowKey = pinnedKey
                  ?? (liveKey && head?.id === liveKey ? liveKey : items.map((m) => m.id).join(':'));
                const anchor = [...items].reverse().find((row) => proseIndex.has(row.id));
                const anchorIndex = anchor ? proseIndex.get(anchor.id) : undefined;
                const feedbackKey = streamingHere || anchorIndex == null
                  ? null
                  : turnKeyAt(sessionId, proseTexts, anchorIndex);
                const feedback = feedbackKey
                  ? feedbackEntries.find((entry) => entry.session_id === sessionId && entry.message_key === feedbackKey)
                  : undefined;
                return (
                <MessageItem
                  key={rowKey}
                  items={items}
                  compact={compact}
                  showToolActivity={showToolActivity}
                  isCopied={items.some((m) => copiedId === m.id)}
                  previousUserText={previousUserText}
                  onCopy={handleCopy}
                  onEditOutline={handleEditOutline}
                  onDelete={handleDeleteMessage}
                  feedbackKey={feedbackKey}
                  feedbackVerdict={feedback?.verdict}
                  onLike={likeTurn}
                  onDislike={setDislikeKey}
                  showSteerHint={steerCaptionVisible(typing, items.some((row) => row.steersNextStep))}
                  settle={bubbleRests(
                    entranceRef.current.rested,
                    items.map((row) => row.id),
                    Boolean(pinnedKey) || head?.id === liveKey,
                  )}
                  streaming={streamingHere
                    ? {
                        content: streamingContent,
                        thinking: streamingThinking,
                        startedAt: streamingThinkingStartedAt ?? undefined,
                        seconds: streamingThinkingSeconds,
                      }
                    : null}
                />
                );
              })}
            </>
          );
        })()}

      </div>

      {/* Tool approval banner — supervised-mode consent prompt. */}
      {pendingApproval && (
        <ApprovalBanner pending={pendingApproval} onRespond={respondToApproval} />
      )}

      {/* Input area */}
      <div className={composerDockClass()}>
        {showCommandHint && matchedCommands.length > 0 && (
          <div className="relative max-w-4xl mx-auto">
            <div
              className="absolute bottom-1 left-0 rounded-lg border shadow-md z-50 py-1 min-w-[260px] overflow-hidden"
              style={{ background: 'var(--pc-bg-elevated)', borderColor: 'var(--pc-border)' }}
            >
              <div
                className="px-3 py-1 text-[10px] uppercase tracking-wide"
                style={{ color: 'var(--pc-text-faint)' }}
              >
                {t('agent.cmd_hint_title')}
              </div>
              {matchedCommands.map((spec) => (
                <button
                  key={spec.name}
                  type="button"
                  onMouseDown={(e) => { e.preventDefault(); applyCommandHint(spec); }}
                  className="w-full text-left px-3 py-2 text-xs transition-colors flex items-center gap-2"
                  style={{ color: 'var(--pc-text-primary)' }}
                  onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--pc-bg-surface)'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                >
                  <span className="font-mono font-medium" style={{ color: 'var(--pc-accent)' }}>{spec.usage}</span>
                  <span className="truncate" style={{ color: 'var(--pc-text-muted)' }}>{t(spec.descriptionKey)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="max-w-4xl mx-auto">
          {operator && (
          <>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void addFiles([...(e.target.files ?? [])]);
              e.target.value = '';
            }}
          />
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) void uploadImages(e.target.files);
              e.target.value = '';
            }}
          />
          </>
          )}
          <div data-composer="" className="relative flex w-full min-w-0 flex-col rounded-2xl border border-pc-border bg-pc-elevated px-3 pt-3 pb-2">
            {installedSkill ? (
              <div className="mb-2">
                <HomeSkillChip label={installedSkill.title} onClear={() => setInstalledSkill(null)} />
              </div>
            ) : null}
            {attachments.length > 0 && (
              <ul className="mb-2 flex flex-wrap gap-1.5">
                {attachments.map((file) => (
                  <li
                    key={file.id}
                    className="flex max-w-full items-center gap-1.5 rounded-md border border-pc-border bg-pc-surface px-2 py-1 text-xs text-pc-text"
                  >
                    {file.previewUrl ? (
                      <img src={file.previewUrl} alt="" className="size-6 rounded object-cover" />
                    ) : null}
                    {file.status === 'uploading' ? (
                      <Loader2 className="size-3.5 shrink-0 animate-spin text-pc-text-muted" />
                    ) : null}
                    <span className="min-w-0 truncate" title={file.filename}>
                      {file.filename}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeAttachment(file.id)}
                      className="inline-flex size-5 items-center justify-center rounded text-pc-text-muted hover:bg-[var(--pc-hover)] hover:text-pc-text"
                      aria-label={t('workbench.attach_remove')}
                      title={t('workbench.attach_remove')}
                    >
                      <X className="size-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <BrowserVoiceControls
              key={draftKey}
              captureRef={cancelVoiceCapture}
              autoSendCancelRef={cancelVoiceAutoSend}
              onSilence={() => setVoiceSubmitRequested(draftKey)}
              messages={messages}
              hydrated={hydrated}
              typing={typing}
              onTranscript={(text) => applyInput((prev) => `${prev}${prev && !/\s$/.test(prev) ? ' ' : ''}${text}`)}
            />
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              onChange={handleTextareaChange}
              onKeyDown={handleKeyDown}
              onPaste={(e) => {
                if (!operator) return;
                const files = [...e.clipboardData.files];
                if (files.length === 0) return;
                e.preventDefault();
                void addFiles(files);
              }}
              onCompositionStart={() => { isComposingRef.current = true; }}
              onCompositionEnd={() => { isComposingRef.current = false; }}
              placeholder={t(composer.placeholderKey)}
              disabled={isWorkbench ? composer.textareaDisabled : composerDisabled}
              className="min-w-0 w-full bg-transparent text-sm resize-none text-pc-text placeholder:text-pc-text-muted outline-none focus:outline-none focus-visible:outline-none disabled:opacity-40"
              style={{ minHeight: '2.5rem', maxHeight: '10rem', paddingTop: '2px', paddingBottom: '8px' }}
            />
            <QuickPromptSendHint text={input} prompts={quickPrompts} />
            <div className="flex w-full min-w-0 items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-0.5">
                {operator && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!connected || !hydrated}
                  className="flex-shrink-0 inline-flex size-8 items-center justify-center rounded-md text-pc-text-muted hover:bg-[var(--pc-hover)] hover:text-pc-text disabled:opacity-40"
                  aria-label={t('workbench.attach_file')}
                  title={t('workbench.attach_file')}
                >
                  <Plus className="h-4 w-4" />
                </button>
                )}
                <InstalledSkillButton
                  agent={agentAlias}
                  disabled={!connected || !hydrated}
                  onPick={setInstalledSkill}
                />
                {operator && (
                <button
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  disabled={!connected || !hydrated || uploading}
                  className="flex-shrink-0 inline-flex size-8 items-center justify-center rounded-md text-pc-text-muted hover:bg-[var(--pc-hover)] hover:text-pc-text disabled:opacity-40"
                  aria-label={t('agent.attach_image')}
                  title={t('agent.attach_image')}
                >
                  {uploading
                    ? <Loader2 className="h-4 w-4 animate-spin" />
                    : <ImagePlus className="h-4 w-4" />}
                </button>
                )}
                <AutonomySelect
                  value={autonomy}
                  maxLevel={maxAutonomy}
                  disabled={composer.autonomyDisabled}
                  onChange={(level) => {
                    const next = clampWorkbenchAutonomy(level, maxAutonomy);
                    setAutonomy(next);
                    saveWorkbenchAutonomy(persistAutonomyScope, next);
                  }}
                />
                <QuickPromptButton
                  userId={userId}
                  disabled={!connected || !hydrated}
                  onInsert={(body) => {
                    applyInput(body);
                    if (typeof requestAnimationFrame !== 'function') return;
                    requestAnimationFrame(() => {
                      const el = inputRef.current;
                      if (!el) return;
                      el.style.height = 'auto';
                      el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
                      el.focus();
                      el.setSelectionRange(body.length, body.length);
                    });
                  }}
                />
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <ContextBar
                  contextMaxTokens={contextMaxTokens}
                  contextModelWindow={contextModelWindow}
                  contextInputTokens={contextInputTokens}
                  contextInputTokensSource={contextInputTokensSource}
                />
                <span
                  className="inline-flex size-4 shrink-0 rounded-full border-2"
                  style={typing
                    ? { borderColor: 'var(--pc-accent)' }
                    : connected
                      ? { borderColor: 'var(--color-status-success)' }
                      : { borderColor: 'var(--color-status-error)' }
                  }
                  title={typing
                    ? t('agent.running')
                    : connected
                      ? t('agent.connected_status')
                      : t('agent.disconnected_status')}
                />
                <div className="flex items-center gap-1.5">
                  {canSwitchModel ? (
                  <div className="relative" ref={modelDropdownRef}>
                    <button
                      ref={modelButtonRef}
                      type="button"
                      onClick={() => setShowModelDropdown((v) => !v)}
                      disabled={composer.modelDisabled}
                      aria-expanded={modelMenuOpen}
                      aria-controls={modelMenuOpen ? modelMenuId : undefined}
                      className="flex items-center gap-1 rounded-md px-1.5 py-1 text-sm text-pc-text-secondary hover:bg-[var(--pc-hover)] hover:text-pc-text disabled:opacity-50"
                    >
                      <span className="max-w-[12rem] truncate">
                        {modelLoading
                          ? t('agent.model_switching')
                          : (currentModel
                            ? labelForProviderRef(currentModel, modelLabels)
                            : (availableModels.length === 0 ? t('agent.model_loading') : t('agent.select_model')))}
                      </span>
                      <ChevronDown className="h-3 w-3 shrink-0" />
                    </button>
                    {showModelDropdown && availableModels.length > 0 && (
                      <div id={modelMenuId} className="absolute bottom-[calc(100%+8px)] right-0 z-50 max-h-60 min-w-[200px] overflow-y-auto rounded-[var(--radius-md)] border border-pc-border bg-pc-elevated py-1 shadow-[var(--pc-shadow-md)]">
                        {availableModels.map((model) => {
                          const isActive = model === currentModel;
                          return (
                            <button
                              key={model}
                              type="button"
                              onClick={() => handleModelSwitch(model)}
                              className={`w-full text-left px-3 py-2 text-xs transition-colors ${
                                isActive
                                  ? 'text-pc-accent bg-pc-accent/10'
                                  : 'text-pc-text hover:bg-[var(--pc-hover)]'
                              }`}
                            >
                              {labelForProviderRef(model, modelLabels)}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  ) : (
                    <span
                      data-model-readonly=""
                      className="flex items-center px-1.5 py-1 text-sm text-pc-text-secondary"
                    >
                      <span className="max-w-[12rem] truncate">{currentModel ?? t('agent.model_loading')}</span>
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-pc-text-muted opacity-60"
                  aria-label={t('workbench.voice_input')}
                  title={t('workbench.voice_soon')}
                >
                  <Mic className="h-4 w-4" />
                </button>
                {composer.stopVisible ? (
                  <button
                    type="button"
                    onClick={handleAbort}
                    className="flex-shrink-0 inline-flex size-8 items-center justify-center rounded-full bg-status-error text-white hover:opacity-90"
                    aria-label={t('agent.stop')}
                    title={t('agent.stop')}
                  >
                    <Square className="h-3.5 w-3.5" fill="currentColor" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleSend}
                    disabled={composer.sendDisabled}
                    className="flex-shrink-0 inline-flex size-8 items-center justify-center rounded-full bg-pc-text text-pc-base hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
                    aria-label={t('agent.send')}
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
          {attachHint && (
            <p className="mt-1 text-[11px] text-status-error">{attachHint}</p>
          )}
        </div>
      </div>
    </div>
  );
}

// Each chat message is rendered through this memoized component so that
// typing into the input does not re-render every existing message (and
// re-run ReactMarkdown on each one). Keep the prop surface small and pass
// `isCopied` rather than the parent's full copiedId so only the affected
// row re-renders when the copy indicator flips.
interface MessageItemProps {
  items?: ChatMessage[];
  compact: boolean;
  showToolActivity: boolean;
  isCopied: boolean;
  previousUserText?: string;
  onCopy: (id: string, content: string) => void;
  onEditOutline: (content: string) => void;
  onDelete: (id: string) => void;
  feedbackKey?: string | null;
  feedbackVerdict?: TurnVerdict;
  onLike?: (key: string, verdict?: TurnVerdict) => void;
  onDislike?: (key: string) => void;
  streaming?: { content: string; thinking: string; startedAt?: number; seconds?: number } | null;
  showSteerHint?: boolean;
  /** The live answer is already on screen. Don't slide a second copy in. */
  settle?: boolean;
}

function ChatStreamBody({ text, compact }: { text: string; compact: boolean }) {
  if (!text.trim()) return null;
  return <ChatMarkdown content={text} compact={compact} />;
}

function ChatMarkdown({ content, compact }: { content: string; compact: boolean }) {
  const { markdown } = splitChatHtmlBlocks(stripImageMarkers(content));
  const images = extractToolImages(content);
  return (
    <>
      {markdown ? (
        <div className={`${compact ? 'text-xs' : 'text-sm'} break-words leading-relaxed chat-markdown`}>
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{markdown}</ReactMarkdown>
        </div>
      ) : null}
      <ChatImagePreview images={images} />
    </>
  );
}

function messageModelText(msg: ChatMessage | undefined): string {
  if (!msg) return '';
  const cleanContent = displayMessageText(msg);
  return msg.role === 'user' ? displayUploadMessage(cleanContent) : cleanContent;
}

function visibleModelText(msg: ChatMessage | undefined): string {
  const raw = messageModelText(msg);
  return msg?.role === 'user' ? stripProvideData(raw) : raw;
}

function messageDisplayText(msg: ChatMessage | undefined): string {
  if (!msg) return '';
  const raw = visibleModelText(msg);
  if (msg.role === 'user') return parseHomeSkillDisplay(raw).visible;
  if (msg.role !== 'agent') return raw;
  return splitChatHtmlBlocks(stripImageMarkers(collapseChatBlankRuns(raw))).markdown;
}

function MessageBody({
  msg,
  compact,
  showToolActivity,
  hideImageCaption,
}: {
  msg: ChatMessage;
  compact: boolean;
  showToolActivity: boolean;
  hideImageCaption: boolean;
}) {
  const isUser = msg.role === 'user';
  const raw = visibleModelText(msg);
  const attached = isUser ? parseHomeSkillDisplay(raw) : null;
  const shownContent = isUser ? (attached?.visible ?? '') : messageDisplayText(msg);
  const userLong = isUser && (shownContent.includes('\n') || shownContent.length > 40);
  if (msg.toolCall) {
    const imageArtifact = msg.toolCall.artifact
      && artifactKind(msg.toolCall.artifact.mime, msg.toolCall.artifact.filename) === 'image'
      ? msg.toolCall.artifact
      : undefined;
    return (
      <>
        {showToolActivity && <ToolCallCard toolCall={msg.toolCall} />}
        {imageArtifact && (
          <div className={showToolActivity ? 'mt-2' : ''}>
            <ArtifactCard artifact={imageArtifact} />
          </div>
        )}
        {!imageArtifact && (
          <ChatImagePreview
            images={extractToolImages(msg.toolCall.output)}
            caption={hideImageCaption ? undefined : extractMcpToolText(msg.toolCall.output ?? '')}
          />
        )}
      </>
    );
  }
  if (msg.markdown) {
    return <ChatMarkdown content={shownContent} compact={compact} />;
  }
  return (
    <p className={`${compact ? 'text-xs' : 'text-sm'} leading-relaxed ${isUser ? (userLong ? 'text-left' : 'text-right') : ''}`}>
      {attached?.skillLabel ? (
        <HomeSkillChip label={attached.skillLabel} className="mr-1.5 align-middle" />
      ) : null}
      <span className="whitespace-pre-wrap break-words">{shownContent}</span>
    </p>
  );
}

function sameMessageRows(left: ChatMessage[] | undefined, right: ChatMessage[] | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/** Remember the bubble's height while reasoning is open, and keep it after
 *  the body folds so the transcript scroll position does not clamp. */
function useBubbleHeightHold(holding: boolean, release: boolean) {
  const frameRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const reservedRef = useRef(0);
  useLayoutEffect(() => {
    if (!holding && reservedRef.current <= 0) return;
    const frame = frameRef.current;
    const content = contentRef.current;
    // The test renderer mounts host nodes without a CSS style object.
    if (!frame?.style || !content) return;
    const next = holdBubbleHeight({
      holding,
      release,
      naturalHeight: content.offsetHeight,
      reservedHeight: reservedRef.current,
    });
    reservedRef.current = next.reservedHeight;
    const height = next.minHeight > 0 ? `${next.minHeight}px` : '';
    if (frame.style.minHeight !== height) frame.style.minHeight = height;
  });
  return { frameRef, contentRef };
}

const MessageItem = memo(function MessageItem({
  items,
  compact,
  showToolActivity,
  isCopied,
  previousUserText,
  onCopy,
  onEditOutline,
  onDelete,
  feedbackKey,
  feedbackVerdict,
  onLike,
  onDislike,
  streaming,
  showSteerHint,
  settle = false,
}: MessageItemProps) {
  const rows = items ?? [];
  const msg = rows[0];
  const heightHold = useBubbleHeightHold(
    Boolean(streaming?.thinking?.trim()) && thinkingPanelOpen(streaming?.content ?? ''),
    streaming == null,
  );
  if (!msg) return null;
  const shownContent = rows.map(messageDisplayText).filter((text) => text.trim()).join('\n\n');
  const groupHasProse = rows.some((row) => !row.toolCall && (
    messageDisplayText(row).trim()
    || Boolean(parseHomeSkillDisplay(visibleModelText(row)).skillLabel)
  ));
  const isUser = msg.role === 'user';
  const userLong = isUser && (shownContent.includes('\n') || shownContent.length > 40);
  const stamp = rows.at(-1) ?? msg;
  const enterClass = settle ? '' : 'animate-chat-arrive';

  return (
    <div
      className={`group relative z-0 hover:z-30 flex items-start ${compact ? 'gap-2' : 'gap-3'} ${
        isUser ? 'justify-end' : ''
      } ${enterClass}`}
    >
      {!isUser && !compact && (
        msg.notice ? (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-status-warning/30 bg-status-warning/10">
            <AlertCircle className="h-4 w-4 text-status-warning" />
          </div>
        ) : (
          <AgentAvatar className="h-8 w-8" />
        )
      )}
      <div className={isUser ? 'relative max-w-[75%] min-w-0' : 'relative min-w-0 flex-1'}>
        <div
          className={`${isUser ? `w-fit max-w-full ml-auto ${userLong ? 'text-left' : 'text-right'}` : 'w-full'} ${compact ? 'rounded-[var(--radius-md)] px-3 py-1.5 border' : 'rounded-[var(--radius-lg)] px-4 py-3 border'} text-pc-text ${
            msg.notice
              ? 'bg-status-warning/5 border-status-warning/30'
              : isUser
              ? 'bg-pc-accent/10 border-pc-accent/20'
              : 'bg-pc-elevated border-pc-border'
          }`}
        >
          <div ref={heightHold.frameRef}>
          <div ref={heightHold.contentRef} className="space-y-2">
            {(() => {
              // One prose bubble keeps the same markdown node from the first
              // token through the committed reply. Swapping nodes repaints the text.
              const unified = !isUser
                && rows.length === 1
                && !msg.toolCall
                && !msg.notice
                && (Boolean(msg.markdown) || Boolean(streaming));
              if (!unified) {
                return (
                  <>
                    {rows.map((row) => (
                      <div key={row.id}>
                        {row.thinking && (
                          <ThinkingTranscript text={row.thinking} seconds={row.thinkingSeconds} />
                        )}
                        <MessageBody
                          msg={row}
                          compact={compact}
                          showToolActivity={showToolActivity}
                          hideImageCaption={groupHasProse}
                        />
                      </div>
                    ))}
                    {streaming && (streaming.thinking || streaming.content) && (
                      <div>
                        {streaming.thinking && (
                          <ThinkingTranscript
                            text={streaming.thinking}
                            live
                            open={thinkingPanelOpen(streaming.content)}
                            startedAt={streaming.startedAt}
                            seconds={streaming.seconds}
                          />
                        )}
                        <ChatStreamBody text={streaming.content} compact={compact} />
                      </div>
                    )}
                    {streaming && !streaming.thinking && !streaming.content && (
                      <div className="flex items-center gap-1.5">
                        <span className="bounce-dot w-1.5 h-1.5 rounded-full bg-pc-accent" />
                        <span className="bounce-dot w-1.5 h-1.5 rounded-full bg-pc-accent" />
                        <span className="bounce-dot w-1.5 h-1.5 rounded-full bg-pc-accent" />
                      </div>
                    )}
                  </>
                );
              }
              const liveShell = Boolean(streaming);
              const answerText = liveShell
                ? messageDisplayText({ ...msg, content: streaming?.content ?? '' })
                : messageDisplayText(msg);
              const thinkingText = liveShell ? (streaming?.thinking ?? '') : (msg.thinking ?? '');
              return (
                <div key="prose">
                  {thinkingText.trim() ? (
                    <ThinkingTranscript
                      text={thinkingText}
                      live={liveShell}
                      open={liveShell ? thinkingPanelOpen(streaming?.content ?? '') : false}
                      startedAt={liveShell ? streaming?.startedAt : undefined}
                      seconds={liveShell ? streaming?.seconds : msg.thinkingSeconds}
                    />
                  ) : null}
                  {answerText.trim() ? (
                    <ChatMarkdown content={answerText} compact={compact} />
                  ) : null}
                  {liveShell && !thinkingText.trim() && !answerText.trim() ? (
                    <div className="flex items-center gap-1.5">
                      <span className="bounce-dot w-1.5 h-1.5 rounded-full bg-pc-accent" />
                      <span className="bounce-dot w-1.5 h-1.5 rounded-full bg-pc-accent" />
                      <span className="bounce-dot w-1.5 h-1.5 rounded-full bg-pc-accent" />
                    </div>
                  ) : null}
                </div>
              );
            })()}
            {showSteerHint && (
              <p className="mt-1 text-[11px] leading-4 text-pc-text-muted">{t('agent.steer_pending')}</p>
            )}
            {(() => {
              const showOutline = shouldShowOutlineEditButton({
                isAssistant: !isUser,
                streaming: Boolean(streaming),
                hasProse: groupHasProse,
                content: shownContent,
                previousUserText: previousUserText ?? '',
              });
              if (!showOutline) return null;
              return (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onEditOutline(shownContent)}
                className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-pc-border px-2.5 text-xs font-medium text-pc-text-secondary hover:bg-[var(--pc-hover)] hover:text-pc-text"
              >
                <Pencil className="size-3.5" />
                {t('workbench.edit_outline')}
              </button>
            </div>
              );
            })()}
          </div>
          </div>
        </div>
        {feedbackKey && onLike && onDislike && (
          <TurnFeedbackButtons
            verdict={feedbackVerdict}
            onLike={() => onLike(feedbackKey, feedbackVerdict)}
            onDislike={() => onDislike(feedbackKey)}
          />
        )}
        <div
          className={[
            'absolute top-full z-20 mt-0.5 flex items-center gap-1 rounded-md bg-pc-surface/95 px-1 py-0.5',
            'opacity-0 group-hover:opacity-100 transition-opacity',
            msg.role === 'user' ? 'right-0' : 'left-0',
          ].join(' ')}
        >
          <span className="px-1 text-[10px] tabular-nums text-pc-text-faint whitespace-nowrap">
            {stamp.timestamp.toLocaleString(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
          </span>
          <button
            onClick={() => onCopy(msg.id, shownContent)}
            aria-label={t('agent.copy_message')}
            className="p-1 rounded-[var(--radius-sm)] text-pc-text-muted hover:text-pc-text transition-colors"
          >
            {isCopied ? (
              <Check className="h-3.5 w-3.5 text-status-success" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            onClick={() => {
              for (const row of rows) onDelete(row.id);
            }}
            aria-label={t('agent.delete_message')}
            className="p-1 rounded-[var(--radius-sm)] text-pc-text-muted hover:text-status-error transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      {isUser && !compact && (
        <div className="flex-shrink-0 w-8 h-8 rounded-[var(--radius-md)] flex items-center justify-center border bg-pc-accent/15 border-pc-accent/30">
          <User className="h-4 w-4 text-pc-accent" />
        </div>
      )}
    </div>
  );
}, (prev, next) => (
  sameMessageRows(prev.items, next.items)
  && prev.compact === next.compact
  && prev.showToolActivity === next.showToolActivity
  && prev.isCopied === next.isCopied
  && prev.previousUserText === next.previousUserText
  && prev.onCopy === next.onCopy
  && prev.onEditOutline === next.onEditOutline
  && prev.onDelete === next.onDelete
  && prev.feedbackKey === next.feedbackKey
  && prev.feedbackVerdict === next.feedbackVerdict
  && prev.onLike === next.onLike
  && prev.onDislike === next.onDislike
  && prev.streaming === next.streaming
  && prev.showSteerHint === next.showSteerHint
  && prev.settle === next.settle
));
