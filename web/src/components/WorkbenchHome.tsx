import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  ArrowUp,
  Mic,
  Plus,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { t, getLocale } from '@/lib/i18n';
import {
  getStatus,
  getWorkbenchHome,
  getWorkbenchModels,
  listPersonalSkills,
  putWorkbenchModel,
  type PersonalSkillSummary,
  type WorkbenchModelChoice,
} from '@/lib/api';
import { DEFAULT_FOLDER_ID, type WorkbenchFolder } from '@/pages/ChatWorkspace';
import { AutonomySelect } from '@/components/AutonomySelect';
import { QuickPromptButton, QuickPromptSendHint } from '@/components/QuickPromptButton';
import { loadQuickPrompts, resolveQuickPromptSend } from '@/lib/quickPrompts';
import { useQuickPrompts } from '@/lib/useQuickPrompts';
import { HomeSkillChip } from '@/components/HomeSkillChip';
import { InstalledSkillButton, type InstalledSkillPick } from '@/components/InstalledSkillButton';
import { canOpenDashboard } from '@/lib/platformUser';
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
  uniqueUploadFileName,
} from '@/lib/chatUpload';
import { generateUUID } from '@/lib/uuid';
import {
  fallbackHomeCatalog,
  homeCapIcon,
  type WorkbenchHomeCatalog,
} from '@/lib/workbenchHomeCatalog';
import { composeHomeCapMessage, composeInstalledSkillMessage, homeSessionTitle, resolveHomeCapSkill, type HomeSkillRef } from '@/lib/homeSend';

type HomeAttach = {
  id: string;
  file: File;
  filename: string;
  previewUrl?: string;
};

export function WorkbenchHome({
  onSend,
  folders,
  activeFolderId,
  onSelectFolder,
  agentAlias,
  userRole,
  userId,
}: {
  onSend: (text: string, autonomy: WorkbenchAutonomy, files: File[], titleHint?: string, skill?: HomeSkillRef) => void;
  folders: WorkbenchFolder[];
  activeFolderId: string;
  onSelectFolder: (folderId: string) => void;
  agentAlias: string;
  userRole?: string;
  userId?: string;
}) {
  const operator = canOpenDashboard(userRole);
  const [input, setInput] = useState('');
  const [catalog, setCatalog] = useState<WorkbenchHomeCatalog>(() => fallbackHomeCatalog());
  const [tab, setTab] = useState<string>(() => fallbackHomeCatalog().tabs[0]?.id ?? 'monitor');
  const [skillId, setSkillId] = useState<string>('');
  const [installedSkill, setInstalledSkill] = useState<InstalledSkillPick | null>(null);
  const [installedSkills, setInstalledSkills] = useState<PersonalSkillSummary[]>([]);
  const [model, setModel] = useState<string>('');
  const [modelRef, setModelRef] = useState<string>('');
  const [modelChoices, setModelChoices] = useState<WorkbenchModelChoice[]>([]);
  const [modelOpen, setModelOpen] = useState(false);
  const [modelBusy, setModelBusy] = useState(false);
  const modelWrapRef = useRef<HTMLDivElement>(null);
  const maxAutonomy = maxAutonomyForRole(userRole);
  const homeScope = userId ? `home:${userId}` : 'home';
  const [autonomy, setAutonomy] = useState<WorkbenchAutonomy>(() =>
    clampWorkbenchAutonomy(
      loadWorkbenchAutonomy(homeScope) || DEFAULT_WORKBENCH_AUTONOMY,
      maxAutonomy,
    ),
  );
  const [attachments, setAttachments] = useState<HomeAttach[]>([]);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const [attachHint, setAttachHint] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const quickPrompts = useQuickPrompts(userId);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    let cancelled = false;
    getWorkbenchModels(agentAlias)
      .then((listed) => {
        if (cancelled) return;
        setModelChoices(listed.models);
        setModelRef(listed.current ?? '');
        const current = listed.models.find((choice) => choice.ref === listed.current);
        setModel(current?.label || listed.current || agentAlias);
      })
      .catch(() => {
        getStatus(agentAlias)
          .then((status) => {
            if (!cancelled) setModel(status.model || agentAlias);
          })
          .catch(() => {
            if (!cancelled) setModel(agentAlias);
          });
      });
    return () => { cancelled = true; };
  }, [agentAlias]);

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (modelWrapRef.current && !modelWrapRef.current.contains(e.target as Node)) {
        setModelOpen(false);
      }
    }
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  useEffect(() => {
    let cancelled = false;
    getWorkbenchHome(getLocale())
      .then((data) => {
        if (cancelled) return;
        setCatalog(data);
        setTab((current) =>
          data.tabs.some((item) => item.id === current)
            ? current
            : (data.tabs[0]?.id ?? current),
        );
      })
      .catch(() => {
        if (cancelled) return;
        const fallback = fallbackHomeCatalog(getLocale());
        setCatalog(fallback);
        setTab((current) =>
          fallback.tabs.some((item) => item.id === current)
            ? current
            : (fallback.tabs[0]?.id ?? current),
        );
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    listPersonalSkills(agentAlias)
      .then((data) => {
        if (cancelled) return;
        setInstalledSkills(
          (data.skills ?? []).filter((skill) => skill.enabled !== false && !skill.blocked_reason),
        );
      })
      .catch(() => {
        if (!cancelled) setInstalledSkills([]);
      });
    return () => {
      cancelled = true;
    };
  }, [agentAlias]);

  useEffect(() => {
    if (!skillId) return;
    const skills =
      (catalog.tabs.find((item) => item.id === tab) ?? catalog.tabs[0])?.caps ?? [];
    if (skills.some((cap) => cap.id === skillId)) return;
    setSkillId('');
  }, [catalog, tab, skillId]);

  const currentTab = catalog.tabs.find((item) => item.id === tab) ?? catalog.tabs[0];
  const skills = currentTab?.caps ?? [];
  const selectedSkill = installedSkill ? undefined : skills.find((cap) => cap.id === skillId);
  const SelectedSkillIcon = selectedSkill ? homeCapIcon(selectedSkill.icon) : null;
  const resolvedCap = selectedSkill
    ? resolveHomeCapSkill(selectedSkill, installedSkills.map((skill) => ({
        name: skill.name,
        title: skill.title,
        fromPlaza: skill.from_plaza === true,
        enabled: skill.enabled,
      })))
    : null;
  const capForSend = selectedSkill && resolvedCap
    ? { ...selectedSkill, id: resolvedCap.id, label: resolvedCap.label }
    : selectedSkill;
  function draftMessage(userText: string) {
    if (installedSkill) {
      return composeInstalledSkillMessage({
        userText,
        skill: { id: installedSkill.id, title: installedSkill.title },
        locale: getLocale(),
      });
    }
    return composeHomeCapMessage({
      userText,
      cap: capForSend,
      installed: Boolean(resolvedCap),
      locale: getLocale(),
    });
  }
  const canSend = Boolean(draftMessage(input) || attachments.length > 0);

  function submit() {
    const resolved = resolveQuickPromptSend(input, loadQuickPrompts(userId));
    const message = draftMessage(resolved.text);
    if (!message && attachments.length === 0) return;
    const skillRef: HomeSkillRef | undefined = installedSkill
      ? { id: installedSkill.id, label: installedSkill.title }
      : resolvedCap && selectedSkill
        ? {
            id: resolvedCap.id,
            label: resolvedCap.label,
            kind: selectedSkill.kind,
            icon: selectedSkill.icon,
          }
        : undefined;
    onSend(
      message,
      autonomy,
      attachments.map((a) => a.file),
      homeSessionTitle({ userText: resolved.title, skillLabel: skillRef?.label }),
      skillRef,
    );
    for (const a of attachments) {
      if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
    }
    setAttachments([]);
    setAttachHint(null);
    setInput('');
    setSkillId('');
    setInstalledSkill(null);
    inputRef.current?.focus();
  }

  function addFiles(fileList: File[]) {
    if (fileList.length === 0) return;
    setAttachHint(null);
    const prev = attachmentsRef.current;
    let room = Math.max(0, CHAT_UPLOAD_MAX_FILES - prev.length);
    if (fileList.length > room) setAttachHint(t('workbench.attach_too_many'));
    const extras: HomeAttach[] = [];
    const used = prev.map((a) => a.filename);
    for (const file of fileList) {
      if (room <= 0) break;
      if (file.size > CHAT_UPLOAD_MAX_BYTES) {
        setAttachHint(t('workbench.attach_too_large').replace('{name}', file.name));
        continue;
      }
      const filename = uniqueUploadFileName(used, file.name);
      used.push(filename);
      extras.push({
        id: generateUUID(),
        file,
        filename,
        previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
      });
      room -= 1;
    }
    if (extras.length === 0) return;
    setAttachments((cur) => [...cur, ...extras]);
  }

  function removeAttachment(id: string) {
    setAttachments((prev) => {
      const target = prev.find((a) => a.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((a) => a.id !== id);
    });
  }

  function applyPrompt(text: string) {
    setInput(text);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(text.length, text.length);
    });
  }

  return (
    <div className="flex flex-1 min-h-0 min-w-0 flex-col overflow-auto">
      <div className="mx-auto w-full max-w-[920px] px-8 pb-10 pt-[120px]">
        <div className="mb-6 text-center">
          <h1 className="mb-2 text-[32px] font-semibold leading-snug tracking-tight text-pc-text">
            {t('workbench.home_title')}
          </h1>
          <p className="mb-5 text-[15px] text-pc-text-muted">
            {t('workbench.home_subtitle')}
          </p>
          <div
            className="inline-flex items-center rounded-full p-1"
            style={{ background: 'color-mix(in srgb, var(--pc-text-primary) 8%, transparent)' }}
          >
            {catalog.tabs.map((item) => {
              const active = item.id === tab;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTab(item.id);
                    setSkillId('');
                  }}
                  className={[
                    'rounded-full px-[22px] py-2 text-sm font-medium transition-colors',
                    active ? 'bg-pc-text text-pc-base' : 'text-pc-text hover:bg-[var(--pc-hover)]',
                  ].join(' ')}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {(selectedSkill ? selectedSkill.prompts.length > 0 : skills.length > 0) ? (
        <div className="mb-4 flex h-8 items-center gap-2 overflow-x-auto">
          {selectedSkill
            ? selectedSkill.prompts.map((prompt) => (
              <button
                key={prompt.id}
                type="button"
                title={prompt.text}
                onClick={() => applyPrompt(prompt.text)}
                className="inline-flex h-8 max-w-[240px] shrink-0 items-center gap-1 rounded-full px-3 text-sm text-pc-text transition-colors hover:bg-[var(--pc-hover)]"
                style={{ background: 'color-mix(in srgb, var(--pc-text-primary) 8%, transparent)' }}
              >
                <span className="min-w-0 truncate">{prompt.text}</span>
                <ChevronRight className="size-3.5 shrink-0 text-pc-text-muted" aria-hidden />
              </button>
            ))
            : skills.map((cap) => {
              const Icon = homeCapIcon(cap.icon);
              return (
                <button
                  key={cap.id}
                  type="button"
                  onClick={() => {
                  setInstalledSkill(null);
                  setSkillId(cap.id);
                }}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-pc-border bg-pc-surface px-3 text-sm text-pc-text-secondary transition-colors hover:bg-[var(--pc-hover)] hover:text-pc-text"
                >
                  <Icon className="size-3.5 shrink-0" />
                  {cap.label}
                </button>
              );
            })}
        </div>
        ) : null}

        <div
          data-composer=""
          className="relative z-20 mb-3 rounded-2xl border border-pc-border-strong bg-pc-elevated shadow-[var(--pc-shadow-sm)]"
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
            addFiles([...e.dataTransfer.files]);
          }}
        >
          {dragOver && (
            <div className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-xl border-2 border-dashed border-pc-accent bg-pc-accent/10">
              <p className="text-sm font-medium text-pc-accent">{t('workbench.attach_drop')}</p>
            </div>
          )}
          {operator && (
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              addFiles([...(e.target.files ?? [])]);
              e.target.value = '';
            }}
          />
          )}
          <div className="flex min-h-[132px] flex-col px-4 pt-4 pb-2.5">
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
            <div className="flex min-h-[72px] flex-1 items-start gap-2 text-[15px] leading-[1.7]">
              {installedSkill ? (
                <HomeSkillChip
                  label={installedSkill.title}
                  onClear={() => setInstalledSkill(null)}
                />
              ) : selectedSkill ? (
                <HomeSkillChip
                  label={selectedSkill.label}
                  icon={SelectedSkillIcon}
                  onClear={() => setSkillId('')}
                />
              ) : null}
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Tab' && !e.shiftKey && !e.nativeEvent.isComposing && !composingRef.current) {
                    const expanded = resolveQuickPromptSend(input, loadQuickPrompts(userId));
                    if (expanded.text !== input.trim()) {
                      e.preventDefault();
                      applyPrompt(expanded.text);
                    }
                    return;
                  }
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !composingRef.current) {
                    e.preventDefault();
                    submit();
                  }
                }}
                onPaste={(e) => {
                  if (!operator) return;
                  const files = [...e.clipboardData.files];
                  if (files.length === 0) return;
                  e.preventDefault();
                  addFiles(files);
                }}
                onCompositionStart={() => { composingRef.current = true; }}
                onCompositionEnd={() => { composingRef.current = false; }}
                placeholder={t('workbench.home_placeholder')}
                className="min-h-[72px] min-w-0 flex-1 resize-none bg-transparent text-[15px] leading-[1.7] text-pc-text placeholder:text-pc-text-faint outline-none focus:outline-none focus-visible:outline-none"
              />
            </div>
            <QuickPromptSendHint text={input} prompts={quickPrompts} />
            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="flex min-w-0 items-center gap-1">
                {operator && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-pc-text-muted hover:bg-[var(--pc-hover)] hover:text-pc-text"
                  aria-label={t('workbench.attach_file')}
                  title={t('workbench.attach_file')}
                >
                  <Plus className="size-4" />
                </button>
                )}
                <InstalledSkillButton
                  agent={agentAlias}
                  onPick={(skill) => {
                    setSkillId('');
                    setInstalledSkill(skill);
                  }}
                />
                <FooterSelect
                  icon={Folder}
                  label={workspaceLabel(folders, activeFolderId)}
                  options={folders.map((folder) => ({
                    id: folder.id,
                    label: folder.id === DEFAULT_FOLDER_ID ? t('workbench.folder_default') : folder.name,
                  }))}
                  value={activeFolderId}
                  onChange={onSelectFolder}
                />
                <AutonomySelect
                  value={autonomy}
                  maxLevel={maxAutonomy}
                  dropUp={false}
                  onChange={(level) => {
                    const next = clampWorkbenchAutonomy(level, maxAutonomy);
                    setAutonomy(next);
                    saveWorkbenchAutonomy(homeScope, next);
                  }}
                />
                <QuickPromptButton
                  userId={userId}
                  dropUp={false}
                  onInsert={applyPrompt}
                />
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <div ref={modelWrapRef} className="relative">
                  <button
                    type="button"
                    disabled={modelBusy || modelChoices.length === 0}
                    onClick={() => setModelOpen((open) => !open)}
                    className="inline-flex min-w-0 items-center gap-1 text-sm disabled:opacity-60"
                    aria-expanded={modelOpen}
                    aria-label={t('agent.select_model')}
                  >
                    <span className="max-w-[14rem] truncate text-pc-text-secondary">
                      {model || t('workbench.home_model_loading')}
                    </span>
                    <span className="shrink-0 text-pc-text-muted">{t('workbench.home_model_effort')}</span>
                    <ChevronDown className="size-3 shrink-0 text-pc-text-muted" />
                  </button>
                  {modelOpen && modelChoices.length > 0 && (
                    <div className="absolute bottom-[calc(100%+8px)] right-0 z-50 max-h-60 min-w-[12rem] overflow-y-auto rounded-[var(--radius-md)] border border-pc-border bg-pc-elevated py-1 shadow-[var(--pc-shadow-md)]">
                      {modelChoices.map((choice) => (
                        <button
                          key={choice.ref}
                          type="button"
                          onClick={() => {
                            setModelOpen(false);
                            if (choice.ref === modelRef || modelBusy) return;
                            setModelBusy(true);
                            void putWorkbenchModel(agentAlias, choice.ref)
                              .then((listed) => {
                                setModelChoices(listed.models);
                                setModelRef(listed.current ?? choice.ref);
                                const current = listed.models.find((item) => item.ref === (listed.current ?? choice.ref));
                                setModel(current?.label || choice.label);
                              })
                              .finally(() => setModelBusy(false));
                          }}
                          className={`block w-full truncate px-3 py-2 text-left text-xs ${
                            choice.ref === modelRef
                              ? 'bg-pc-accent/10 text-pc-accent'
                              : 'text-pc-text hover:bg-[var(--pc-hover)]'
                          }`}
                        >
                          {choice.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  disabled
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-pc-text-muted opacity-60"
                  aria-label={t('workbench.voice_input')}
                  title={t('workbench.voice_soon')}
                >
                  <Mic className="size-4" />
                </button>
                <button
                  type="button"
                  onClick={submit}
                  disabled={!canSend}
                  className={[
                    'inline-flex size-8 shrink-0 items-center justify-center rounded-full transition-opacity',
                    canSend ? 'hover:opacity-90' : 'opacity-50 cursor-not-allowed',
                  ].join(' ')}
                  style={{
                    background: canSend ? 'var(--pc-text-primary)' : 'color-mix(in srgb, var(--pc-text-primary) 42%, white)',
                    color: '#fff',
                  }}
                  aria-label={t('agent.send')}
                >
                  <ArrowUp className="size-4" strokeWidth={2.5} />
                </button>
              </div>
            </div>
          </div>
        </div>
        {attachHint && (
          <p className="mt-1 text-[11px] text-status-error">{attachHint}</p>
        )}
      </div>
    </div>
  );
}

function workspaceLabel(folders: WorkbenchFolder[], activeFolderId: string): string {
  if (activeFolderId === DEFAULT_FOLDER_ID) return t('workbench.home_workspace');
  const folder = folders.find((f) => f.id === activeFolderId);
  return folder?.name?.trim() || t('workbench.home_workspace');
}

function FooterSelect({
  icon: Icon,
  label,
  options,
  value,
  onChange,
}: {
  icon: LucideIcon;
  label: string;
  options: { id: string; label: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 text-sm text-pc-text-muted hover:text-pc-text"
      >
        <Icon className="size-4 shrink-0" />
        <span className="max-w-[10rem] truncate">{label}</span>
        <ChevronDown className="size-3 shrink-0" />
      </button>
      {open && (
        <div className="absolute bottom-[calc(100%+8px)] left-0 z-30 min-w-[10rem] overflow-hidden rounded-xl border border-pc-border bg-pc-elevated py-1 shadow-[var(--pc-shadow-md)]">
          {options.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => {
                onChange(option.id);
                setOpen(false);
              }}
              className={[
                'block w-full truncate px-3 py-2 text-left text-sm hover:bg-[var(--pc-hover)]',
                option.id === value ? 'text-pc-text font-medium' : 'text-pc-text-secondary',
              ].join(' ')}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default WorkbenchHome;
