import { diffLines, compactDiff } from '../shared/text-diff';
import { locateAnchor, moveAnchor, scopedReplacement, type Conversation, type Conversations, type TextAnchor } from '../shared/conversations';
import {
  assignTabToGroup,
  closeTab,
  moveGroup,
  moveTabByOffset,
  orderedTabs,
  normalizeState,
  openFile,
  reorderTab,
  setTabDirty,
  setTabMissing,
  toggleGroupCollapsed,
  upsertGroup,
} from '../shared/workspace';
import type { MarkdownMagicBridge, EditorTab, FileEntry, FileSystemNode, GroupColor, RecentDocument, RecentFolder, TabGroup, WorkspaceState } from '../shared/types';
import type { AssistantChatMessage, AssistantProposal, AssistantProvider, AssistantProviderStatus } from '../shared/assistant';
import { locales, normalizeLocale, ONBOARDING_STEPS, translate, type Locale, type TranslationKey } from './i18n';
import type { DocumentEditor } from './document-editor';
import { createDocumentEditor } from './document-editor';
import { isMarkdownDocument, shouldUseSourceEditor } from './editor-content';
import { markdownPreview, presentationHtml } from './markdown-preview';
import brandMarkUrl from '../../design/brand/markdown-magic-mark.png?url';
import folderIcon from 'lucide-static/icons/folder-open.svg?raw';
import searchIcon from 'lucide-static/icons/search.svg?raw';
import plusIcon from 'lucide-static/icons/plus.svg?raw';
import saveIcon from 'lucide-static/icons/save.svg?raw';
import refreshIcon from 'lucide-static/icons/refresh-cw.svg?raw';
import historyIcon from 'lucide-static/icons/history.svg?raw';
import restoreIcon from 'lucide-static/icons/archive-restore.svg?raw';
import settingsIcon from 'lucide-static/icons/settings.svg?raw';
import conflictIcon from 'lucide-static/icons/alert-triangle.svg?raw';
import botIcon from 'lucide-static/icons/bot.svg?raw';
import undoIcon from 'lucide-static/icons/undo-2.svg?raw';
import closeIcon from 'lucide-static/icons/x.svg?raw';
import chevronRightIcon from 'lucide-static/icons/chevron-right.svg?raw';
import chevronDownIcon from 'lucide-static/icons/chevron-down.svg?raw';
import fileTextIcon from 'lucide-static/icons/file-text.svg?raw';
import checkIcon from 'lucide-static/icons/check.svg?raw';
import zoomOutIcon from 'lucide-static/icons/zoom-out.svg?raw';
import zoomInIcon from 'lucide-static/icons/zoom-in.svg?raw';
import columnsIcon from 'lucide-static/icons/columns-2.svg?raw';
import rowsIcon from 'lucide-static/icons/rows-3.svg?raw';
import moreIcon from 'lucide-static/icons/ellipsis-vertical.svg?raw';
import sunIcon from 'lucide-static/icons/sun.svg?raw';
import moonIcon from 'lucide-static/icons/moon.svg?raw';
import monitorIcon from 'lucide-static/icons/monitor.svg?raw';
import pinIcon from 'lucide-static/icons/pin.svg?raw';
import pinOffIcon from 'lucide-static/icons/pin-off.svg?raw';
import trashIcon from 'lucide-static/icons/trash-2.svg?raw';

declare global {
  interface Window {
    markdownMagic: MarkdownMagicBridge;
  }
}

type AppElements = {
  sidebarList: HTMLElement;
  fileSearch: HTMLInputElement;
  groupRail: HTMLElement;
  tabStrip: HTMLElement;
  editorToolbarSlot: HTMLElement;
  viewControls: HTMLElement;
  editorHost: HTMLElement;
  emptyState: HTMLElement;
  documentTitle: HTMLElement;
  saveButton: HTMLButtonElement;
  reloadButton: HTMLButtonElement;
  historyButton: HTMLButtonElement;
  conflictCenterButton: HTMLButtonElement;
  assistantPanel: HTMLElement;
  assistantPrompt: HTMLTextAreaElement;
  assistantRun: HTMLButtonElement;
  assistantBody: HTMLElement;
  assistantAnnouncement: HTMLElement;
  assistantActions: HTMLElement;
  status: HTMLElement;
  statusMessage: HTMLElement;
};

type ThemePreference = 'system' | 'light' | 'dark';

const storageKeySuffixes = [
  'assistant-undo',
  'expanded-directories',
  'locale',
  'onboarding-complete',
  'page-columns',
  'pinned-navigation',
  'recent-documents',
  'recent-folders',
  'sidebar-collapsed',
  'sidebar-width',
  'theme',
  'view-mode',
  'zoom-percent',
] as const;

function migrateLegacyStorageKeys(): void {
  try {
    for (const suffix of storageKeySuffixes) {
      const currentKey = `markdown-magic:${suffix}`;
      const legacyValue = window.localStorage.getItem(`atelier:${suffix}`);
      if (window.localStorage.getItem(currentKey) === null && legacyValue !== null) {
        window.localStorage.setItem(currentKey, legacyValue);
      }
    }
  } catch {
    // Storage can be unavailable in restricted renderer contexts; defaults remain usable.
  }
}

migrateLegacyStorageKeys();

const groupColors: GroupColor[] = ['blue', 'green', 'orange', 'pink', 'teal'];
let state: WorkspaceState = normalizeState(null);
let files: FileEntry[] = [];
let activeEditor: DocumentEditor | null = null;
let activeEditorPath: string | null = null;
let activeEditorMtimeMs: number | null = null;
type DocumentSession = {
  id: string; path: string; host: HTMLElement; editor: DocumentEditor | null; toolbar: Element | null;
  content: string; savedContent: string; mtime: number | null; revision: number; savedRevision: number;
  recoveryFloor: number; scrollTop: number; relocating?: boolean; timer?: number; saving?: Promise<boolean>; recovery: Promise<boolean>; suppress: boolean;
};
const sessions = new Map<string, DocumentSession>();
let beforeCloseUnsubscribe: (() => void) | undefined;
let drafts: EditorTab[] = [];
let libraryView: 'recent' | 'drafts' | 'favorites' | 'places' = 'recent';
let statusError = false;
let saveTimer: number | undefined;
let autosaveTimer: number | undefined;
let statusDismissTimer: number | undefined;
let fileSearchTimer: number | undefined;
let pagePreviewFrame: number | undefined;
let suppressEditorChange = false;
let loadGeneration = 0;
let elements: AppElements | undefined;
let boundRoot: HTMLElement | undefined;
let menuDismiss: (() => void) | undefined;
let menuUnsubscribe: (() => void) | undefined;
let rootAbortController: AbortController | undefined;
let documentClickBound = false;
let commandPaletteDismiss: (() => void) | undefined;
const conflictedPaths = new Set<string>();
type ClosedTabEntry = {
  tab: EditorTab;
  index: number;
  content?: string;
};
const closedTabs: ClosedTabEntry[] = [];
let fileTree: FileSystemNode | null = null;
let indexedRootPath: string | null = null;
let fileIndexLoading = false;
let fileIndexGeneration = 0;
const expandedDirectories = new Set<string>(readStoredPaths('markdown-magic:expanded-directories'));
const selectedFiles = new Set<string>();
let documentViewMode: 'flow' | 'pages' = 'flow';
// Opening a protected source preview must not change the user's default view.
let temporaryPreview = false;
let pageColumns = 1;
let documentZoomPercent = 100;
let locale: Locale = normalizeLocale(window.localStorage.getItem('markdown-magic:locale'));
let themePreference: ThemePreference = normalizeThemePreference(window.localStorage.getItem('markdown-magic:theme'));
type PointerDrag = {
  kind: 'tab' | 'group';
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  active: boolean;
  source: HTMLElement;
  ghost?: HTMLElement;
};
let pointerDrag: PointerDrag | undefined;
let suppressClickAfterDrag = false;
const pinnedNavigationPaths = new Set<string>(readStoredPaths('markdown-magic:pinned-navigation'));
const recentDocumentLimit = 12;
let recentDocuments = readRecentDocuments();
const recentFolderLimit = 8;
let recentFolders = readRecentFolders();
let onboardingCompleted = window.localStorage.getItem('markdown-magic:onboarding-complete') === '1';

function readRecentDocuments(): RecentDocument[] {
  try {
    const value = JSON.parse(window.localStorage.getItem('markdown-magic:recent-documents') ?? '[]') as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is RecentDocument => {
      const entry = item as Partial<RecentDocument> | null;
      return typeof entry?.path === 'string' && typeof entry?.name === 'string' && typeof entry?.openedAt === 'number';
    }).slice(0, recentDocumentLimit);
  } catch {
    return [];
  }
}

function readRecentFolders(): RecentFolder[] {
  try {
    const value = JSON.parse(window.localStorage.getItem('markdown-magic:recent-folders') ?? '[]') as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is RecentFolder => {
      const entry = item as Partial<RecentFolder> | null;
      return typeof entry?.path === 'string' && typeof entry?.name === 'string' && typeof entry?.openedAt === 'number';
    }).slice(0, recentFolderLimit);
  } catch {
    return [];
  }
}

function normalizeThemePreference(value: string | null): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'system';
}

function readStoredPaths(key: string): string[] {
  try {
    const value = JSON.parse(window.localStorage.getItem(key) ?? '[]') as unknown;
    return Array.isArray(value) ? value.filter((path): path is string => typeof path === 'string' && path.length > 0) : [];
  } catch {
    return [];
  }
}

type AssistantUndo = { checkpointId: string; applied: string };
type PendingAssistantProposal = { proposal: AssistantProposal; base: string; anchor?: TextAnchor; threadId?: string };
const assistantUndoByPath = new Map<string, AssistantUndo>();
let capturedSelection: { tabId: string; anchor: TextAnchor } | undefined;
const assistantUndoStorageKey = 'markdown-magic:assistant-undo';
let assistantOpen = false;
let assistantBusyPath: string | null = null;
let assistantReturnFocus: HTMLElement | null = null;
const assistantMessagesByPath = new Map<string, AssistantChatMessage[]>();
const assistantProviderKey = 'markdown-magic:assistant-provider';
const storedAssistantProvider = localStorage.getItem(assistantProviderKey);
let assistantProvider: AssistantProvider = storedAssistantProvider === 'claude' || storedAssistantProvider === 'local' ? storedAssistantProvider : 'chatgpt';
let assistantStatusChecking = false;
let assistantStatusRequest = 0;
let assistantProviderStatus: AssistantProviderStatus = {
  kind: 'offline',
  connected: false,
  label: 'Lokaler Assistent',
  detail: '',
};

function t(key: TranslationKey): string {
  const value = translate(locale, key);
  return typeof value === 'function' ? (value as unknown as (...args: unknown[]) => string)() : String(value);
}

function text(key: TranslationKey, ...args: unknown[]): string {
  const value = translate(locale, key);
  return typeof value === 'function' ? (value as unknown as (...parameters: unknown[]) => string)(...args) : String(value);
}

function readStoredAssistantUndo(): Record<string, AssistantUndo> {
  try {
    const value = JSON.parse(window.localStorage.getItem(assistantUndoStorageKey) ?? '{}') as unknown;
    if (!value || typeof value !== 'object') return {};
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).flatMap(([path, item]) => {
      const undo = item as Partial<AssistantUndo> | null;
      return typeof path === 'string' && typeof undo?.checkpointId === 'string' && typeof undo.applied === 'string'
        ? [[path, { checkpointId: undo.checkpointId, applied: undo.applied }]]
        : [];
    }));
  } catch {
    return {};
  }
}

function persistAssistantUndo(): void {
  window.localStorage.setItem(assistantUndoStorageKey, JSON.stringify(Object.fromEntries(assistantUndoByPath)));
}

function contentFingerprint(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${value.length}:${(hash >>> 0).toString(16)}`;
}

export async function startWorkspace(root: HTMLElement): Promise<void> {
  cleanupWorkspace();
  root.innerHTML = `
    <aside class="sidebar" data-testid="sidebar">
      <div class="sidebar-header">
        <div class="brand-row">
          <button class="brand-lockup" type="button" data-action="toggle-sidebar" title="${t('toggleSidebar')}" aria-label="${t('toggleSidebar')}" aria-expanded="true">${brandLockupMarkup()}</button>

        </div>
        <button class="primary-action" data-action="new-file"><span class="action-icon">${iconMarkup(plusIcon)}</span><span>${t('newFile')}</span></button>
        <button class="ghost-action" data-action="open-file">${iconMarkup(folderIcon)}<span>${t('openAnotherFile')}</span></button>
        <div class="library-navigation">${(['recent', 'drafts', 'favorites', 'places'] as const).map((view) => `<button type="button" class="library-button ${view === libraryView ? 'active' : ''}" data-library-view="${view}">${iconMarkup(view === 'recent' ? historyIcon : view === 'drafts' ? fileTextIcon : view === 'favorites' ? pinIcon : folderIcon)}<span>${t(view)}</span></button>`).join('')}</div>
        <label class="search-wrap"><span class="sr-only">${t('searchPlaceholder')}</span><span class="search-icon">${iconMarkup(searchIcon)}</span><input class="file-search" type="search" placeholder="${t('searchPlaceholder')}" aria-label="${t('searchPlaceholder')}" /></label>

      </div>
      <nav class="file-list" aria-label="${t('navigationSubtitle')}"></nav>
      <div class="sidebar-footer"><button class="ghost-action" data-action="choose-folder">${iconMarkup(plusIcon)}${t('addPlace')}</button><button class="sidebar-settings ghost-action" data-action="settings">${iconMarkup(settingsIcon)}${t('settings')}</button></div>
      <div class="sidebar-resizer" role="separator" aria-orientation="vertical" tabindex="0" title="Ziehen, Doppelklick oder Pfeiltasten"></div>
    </aside>
    <main class="workspace">
      <div class="workspace-top">
        <section class="group-rail" aria-label="${t('workspaces')}"><span class="rail-label">${t('workspaces')}</span></section>
        <button class="icon-action workspace-language" data-action="toggle-language" data-testid="language-toggle" type="button" title="${locale === 'de' ? 'English' : 'Deutsch'}" aria-label="${locale === 'de' ? 'English' : 'Deutsch'}"><span class="language-label">${locale.toUpperCase()}</span></button>
        <button class="icon-action workspace-theme" data-action="cycle-theme" data-testid="theme-toggle" type="button" title="${themeLabel()}" aria-label="${themeLabel()}">${themeIconMarkup()}</button>
        <button class="icon-action workspace-assistant ${assistantOpen ? 'active' : ''}" data-action="toggle-assistant" data-testid="assistant-toggle" type="button" title="${t('assistant')}" aria-label="${t('assistant')}" aria-controls="assistant-panel" aria-expanded="${assistantOpen}">${iconMarkup(botIcon)}</button>
        <button class="icon-action workspace-conflicts hidden" data-action="conflict-center" data-testid="conflict-center-button" type="button" title="${t('conflictCenter')}" aria-label="${t('conflictCenter')}"><span class="conflict-badge">0</span>${iconMarkup(conflictIcon)}</button>
        <button class="icon-action workspace-settings" type="button" data-action="settings" title="${t('settings')}" aria-label="${t('settings')}">${iconMarkup(settingsIcon)}</button>
      </div>
      <nav class="tab-strip" aria-label="Offene Dateien" role="tablist"></nav>
      <div class="editor-toolbar-slot milkdown" data-testid="editor-toolbar-slot"></div>
      <section id="document-panel" class="document-area" role="tabpanel" aria-label="${t('editorView')}">
        <header class="document-header">
          <div class="document-heading">
            <button class="document-breadcrumb" type="button" data-action="reveal-folder" data-testid="breadcrumb-button" title="${t('revealDocument')}"><span class="document-kicker"></span></button>
            <button class="document-title" data-action="document-menu" aria-haspopup="menu" aria-expanded="false"></button><span class="document-save-state"></span>
          </div>
          <div class="document-actions">
            <button class="editor-mode-action" type="button" data-action="toggle-editor-mode" hidden></button>
            <div class="view-controls" role="group" aria-label="Ansicht">
              <button class="icon-toggle ${documentViewMode === 'flow' ? 'active' : ''}" data-view-mode="flow" title="${t('editorView')}" aria-label="${t('editorView')}" aria-pressed="${documentViewMode === 'flow'}"><span>${iconMarkup(rowsIcon)}</span></button>
              <button class="icon-toggle ${documentViewMode === 'pages' ? 'active' : ''}" data-view-mode="pages" title="${t('pageView')}" aria-label="${t('pageView')}" aria-pressed="${documentViewMode === 'pages'}"><span>${iconMarkup(columnsIcon)}</span></button>
              <span class="page-columns ${documentViewMode === 'pages' ? '' : 'hidden'}">
                <button class="icon-toggle ${pageColumns === 1 ? 'active' : ''}" data-page-columns="1" title="${text('pageColumnCount', 1)}" aria-label="${text('pageColumnCount', 1)}" aria-pressed="${pageColumns === 1}">1</button>
                <button class="icon-toggle ${pageColumns === 2 ? 'active' : ''}" data-page-columns="2" title="${text('pageColumnCount', 2)}" aria-label="${text('pageColumnCount', 2)}" aria-pressed="${pageColumns === 2}">2</button>
                <button class="icon-toggle ${pageColumns === 3 ? 'active' : ''}" data-page-columns="3" title="${text('pageColumnCount', 3)}" aria-label="${text('pageColumnCount', 3)}" aria-pressed="${pageColumns === 3}">3</button>
              </span>
            </div>
            <div class="zoom-controls" role="group" aria-label="Zoom">
              <button class="icon-toggle" data-zoom="out" title="${t('zoomOut')}">${iconMarkup(zoomOutIcon)}</button>
              <input class="zoom-input" data-testid="zoom-input" type="text" inputmode="decimal" value="100%" aria-label="Zoom" />
              <button class="icon-toggle" data-zoom="in" title="${t('zoomIn')}">${iconMarkup(zoomInIcon)}</button>
            </div>
            <button class="ghost-action" data-action="new-file" title="${t('newFile')}"><span>${iconMarkup(plusIcon)}</span><span>${t('newFile')}</span></button>
            <button class="ghost-action" data-action="save" data-testid="save-button" title="${t('save')}"><span>${iconMarkup(saveIcon)}</span><span>${t('save')}</span></button>
            <button class="ghost-action" data-action="reload" data-testid="reload-button" title="${t('reload')}"><span>${iconMarkup(refreshIcon)}</span><span>${t('reload')}</span></button>
            <button class="ghost-action" data-action="history" data-testid="history-button" title="${t('history')}"><span>${iconMarkup(historyIcon)}</span><span>${t('history')}</span></button>
            <button class="icon-action passage-button" type="button" data-action="discuss-selection" title="${t('discussSelection')} (⇧⌘K)" aria-label="${t('discussSelection')}">${iconMarkup(fileTextIcon)}</button><button class="icon-action view-menu-button" type="button" data-action="view-menu" data-testid="view-menu-button" aria-haspopup="menu" aria-expanded="false" title="${t('viewMenu')}" aria-label="${t('viewMenu')}">${iconMarkup(moreIcon)}</button>
          </div>
        </header>
        <div class="editor-host"></div>
        <div class="empty-state" hidden></div>
      </section>
      <aside id="assistant-panel" class="assistant-panel ${assistantOpen ? '' : 'hidden'}" role="complementary" aria-label="${t('assistant')}" aria-hidden="${!assistantOpen}" aria-busy="false">
        <header class="assistant-header">
          <span class="bot-icon">${iconMarkup(botIcon)}</span>
          <span><small>${t('assistantScope')}</small><strong>${t('assistantActiveDocument')}</strong></span>
          <button class="icon-action" type="button" data-action="assistant-clear" title="${t('assistantClear')}" aria-label="${t('assistantClear')}">${iconMarkup(plusIcon)}</button>
          <button class="icon-action" type="button" data-action="toggle-assistant" aria-label="${t('closeDialog')}">${iconMarkup(closeIcon)}</button>
        </header>
        <div class="assistant-announcement sr-only" role="status" aria-live="polite" aria-atomic="true"></div>
        <div class="assistant-body"></div>
        <div class="quick-commands">
          <button type="button" data-assistant-command="${t('assistantCommandSummaryPrompt')}">${t('assistantSummary')}</button>
          <button type="button" data-assistant-command="${t('assistantCommandTocPrompt')}">${t('assistantTableOfContents')}</button>
          <button type="button" data-assistant-command="${t('assistantCommandNormalizePrompt')}">${t('assistantNormalize')}</button>
        </div>
        <div class="assistant-actions" data-testid="assistant-actions"></div>
        <form class="assistant-form">
          <label class="sr-only" for="assistant-prompt">${t('assistantPrompt')}</label>
          <textarea id="assistant-prompt" name="prompt" maxlength="2000" placeholder="${t('assistantPromptPlaceholder')}"></textarea>
          <div class="composer-actions"><button class="ghost-action compact-action" type="button" data-action="assistant-note">${t('saveLocalNote')}</button><button class="primary-action compact-action" type="submit" data-testid="assistant-run">${t('assistantRun')}</button></div>
        </form>
      </aside>

      <div class="document-footer"><span class="word-count"></span><span class="preview-label hidden"><span data-preview-label>${t('previewOnly')}</span><button type="button" data-view-mode="flow">${t('backToEditor')} <kbd>Esc</kbd></button></span></div>
      <div class="statusbar" role="status" aria-live="polite"><span class="status-message"></span></div>
    </main>
  `;
  restoreSidebar(root);
  applyTheme();
  void window.markdownMagic.setAppLanguage(locale);

  const header = root.querySelector('.document-header');
  const top = root.querySelector('.workspace-top');
  if (header && top) top.prepend(header);
  bindWorkspaceElements(root);
  boundRoot = root;
  bindEvents(root);
  beforeCloseUnsubscribe = window.markdownMagic.onBeforeClose(async () => ({ ok: await flushAllSessions(), error: statusError ? elements?.statusMessage.textContent ?? undefined : undefined }));
  const colorSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
  rootAbortController?.signal.addEventListener('abort', () => colorSchemeQuery.removeEventListener('change', handleColorSchemeChange));
  colorSchemeQuery.addEventListener('change', handleColorSchemeChange);
  applyStoredViewPreferences();

  try {
    const loaded = await window.markdownMagic.loadWorkspace();
    if (loaded.onboardingRequired === false) {
      window.localStorage.setItem('markdown-magic:onboarding-complete', '1');
      onboardingCompleted = true;
    }
    state = normalizeState(loaded.state);
    files = loaded.files ?? [];
    rememberRecentFolder(state.rootPath);
    await loadFileTree();
    render();
    await loadActiveTab();
    render();
    await refreshDrafts();
  } catch (error) {
    render();
    setStatus(errorMessage(error, t('workspaceLoadFailed')), true);
    await refreshDrafts();
  }
  await window.markdownMagic.rendererReady();
}

function bindWorkspaceElements(root: HTMLElement): void {
  const query = <T extends Element>(selector: string): T => {
    const element = root.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  };
  elements = {
    sidebarList: query('.file-list'),
    fileSearch: query<HTMLInputElement>('.file-search'),
    groupRail: query('.group-rail'),
    tabStrip: query('.tab-strip'),
    editorToolbarSlot: query('.editor-toolbar-slot'),
    editorHost: query('.editor-host'),
    viewControls: query('.view-controls'),
    emptyState: query('.empty-state'),
    documentTitle: query('.document-title'),
    saveButton: query<HTMLButtonElement>('[data-action="save"]'),
    reloadButton: query<HTMLButtonElement>('[data-action="reload"]'),
    historyButton: query<HTMLButtonElement>('[data-action="history"]'),
    conflictCenterButton: query<HTMLButtonElement>('[data-action="conflict-center"]'),
    assistantPanel: query('.assistant-panel'),
    assistantPrompt: query<HTMLTextAreaElement>('.assistant-form textarea'),
    assistantRun: query<HTMLButtonElement>('[data-testid="assistant-run"]'),
    assistantBody: query('.assistant-body'),
    assistantAnnouncement: query('.assistant-announcement'),
    assistantActions: query('[data-testid="assistant-actions"]'),
    status: query('.statusbar'),
    statusMessage: query('.status-message'),
  };
}

function effectiveTheme(): Exclude<ThemePreference, 'system'> {
  if (themePreference !== 'system') return themePreference;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(): void {
  document.body.dataset.theme = effectiveTheme();
}

function setThemePreference(nextPreference: ThemePreference): void {
  themePreference = nextPreference;
  window.localStorage.setItem('markdown-magic:theme', themePreference);
  applyTheme();
  updateHeaderControls();
}

function cycleTheme(): void {
  setThemePreference(themePreference === 'system' ? 'light' : themePreference === 'light' ? 'dark' : 'system');
}

function themeLabel(): string {
  return t(themePreference === 'system' ? 'themeSystem' : themePreference === 'light' ? 'themeLight' : 'themeDark');
}

function themeIconMarkup(): string {
  return iconMarkup(themePreference === 'dark' ? moonIcon : themePreference === 'light' ? sunIcon : monitorIcon);
}

function updateHeaderControls(): void {
  const languageButton = boundRoot?.querySelector<HTMLButtonElement>('[data-testid="language-toggle"]');
  const nextLocaleLabel = locale === 'de' ? 'English' : 'Deutsch';
  if (languageButton) {
    languageButton.title = nextLocaleLabel;
    languageButton.setAttribute('aria-label', nextLocaleLabel);
    const label = languageButton.querySelector('.language-label');
    if (label) label.textContent = locale.toUpperCase();
  }
  const themeButton = boundRoot?.querySelector<HTMLButtonElement>('[data-testid="theme-toggle"]');
  if (themeButton) {
    themeButton.title = themeLabel();
    themeButton.setAttribute('aria-label', themeLabel());
    themeButton.replaceChildren(...createThemeButtonChildren());
  }
}

function createThemeButtonChildren(): Node[] {
  const wrapper = document.createElement('span');
  wrapper.innerHTML = themeIconMarkup();
  return [wrapper];
}

function brandLockupMarkup(): string {
  return `<span class="brand-mark"><img class="brand-mark-image" src="${brandMarkUrl}" alt="" /></span><span class="brand-text"><span class="brand-word">Markdown</span><span class="brand-magic">Magic</span></span>`;
}

type CommandPaletteItem = {
  id: string;
  title: string;
  detail?: string;
  section: 'files' | 'actions';
  run: () => void;
};

let commandPaletteSelectedIndex = 0;

function buildCommandPaletteItems(query: string): CommandPaletteItem[] {
  const actions: CommandPaletteItem[] = [
    { id: 'action-folder', title: t('chooseFolder'), section: 'actions', run: () => void chooseFolder() },
    { id: 'action-new-file', title: t('newFile'), section: 'actions', run: () => void runAction('new-file') },
    { id: 'action-save', title: t('save'), section: 'actions', run: () => void saveActiveTab(true) },
    { id: 'action-reload', title: t('reload'), section: 'actions', run: () => void reloadActiveDocument() },
    { id: 'action-history', title: t('history'), section: 'actions', run: () => void showHistory() },
    { id: 'action-editor', title: t('editorView'), section: 'actions', run: () => setDocumentViewMode('flow') },
    { id: 'action-pages', title: t('pageView'), section: 'actions', run: () => setDocumentViewMode('pages') },
    ...[1, 2, 3].map((columns) => ({ id: `action-columns-${columns}`, title: text('pageColumnCount', columns), section: 'actions' as const, run: () => setPageColumns(columns) })),
    { id: 'action-zoom-in', title: t('zoomIn'), section: 'actions', run: () => changeZoom('in') },
    { id: 'action-zoom-out', title: t('zoomOut'), section: 'actions', run: () => changeZoom('out') },
    { id: 'action-zoom-reset', title: t('zoomReset'), section: 'actions', run: () => changeZoom('reset') },
    { id: 'action-assistant', title: t('assistant'), section: 'actions', run: () => toggleAssistant() },
    { id: 'action-sidebar', title: t('toggleSidebar'), section: 'actions', run: () => toggleSidebar() },
    { id: 'action-settings', title: t('settings'), section: 'actions', run: () => showSettings() },
    { id: 'action-new-group', title: t('newGroup'), section: 'actions', run: () => void createGroup() },
    { id: 'action-emoji', title: t('emojiPanel'), detail: '⌥⌘E', section: 'actions', run: () => void openEmojiPanel() },
    { id: 'action-restore-tab', title: t('restoreClosedTab'), detail: '⇧⌘T', section: 'actions', run: () => void restoreClosedTab() },
    { id: 'action-shortcuts', title: t('shortcutShortcuts'), detail: '⌘/', section: 'actions', run: () => showShortcuts() },
  ];
  const needle = query.trim().toLocaleLowerCase();
  const matchingActions = !needle ? actions : actions.filter((item) => item.title.toLocaleLowerCase().includes(needle));
  const commandFiles = files.length ? files : collectTreeFiles(fileTree);
  const matchingFiles = (!needle ? commandFiles : filterFiles(commandFiles, needle)).slice(0, 24).map((file) => ({
    id: `file:${file.path}`,
    title: file.name,
    detail: file.relativePath === file.name ? undefined : file.relativePath,
    section: 'files' as const,
    run: () => void openDocument(file.path),
  }));
  const matchingFolders = recentFolders.filter((item) => item.path !== state.rootPath)
    .filter((item) => !needle || `${item.name} ${item.path}`.toLocaleLowerCase().includes(needle))
    .slice(0, 6)
    .map((item) => ({
      id: `folder:${item.path}`,
      title: item.name,
      detail: t('workspaceFolder'),
      section: 'actions' as const,
      run: () => void switchToRecentFolder(item.path),
    }));
  return [...matchingFiles, ...matchingActions, ...matchingFolders];
}

function commandPaletteScore(item: CommandPaletteItem, query: string): number {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return item.section === 'files' ? 2 : 1;
  const title = item.title.toLocaleLowerCase();
  const detail = (item.detail ?? '').toLocaleLowerCase();
  if (title.startsWith(needle)) return 100;
  if (title.includes(needle)) return 80;
  if (detail.includes(needle)) return 60;
  let cursor = 0;
  for (const character of title) {
    if (character === needle[cursor]) cursor += 1;
    if (cursor === needle.length) return 40;
  }
  return 0;
}

function renderCommandPaletteResults(input: HTMLInputElement, list: HTMLElement): void {
  const query = input.value;
  const items = buildCommandPaletteItems(query)
    .map((item) => ({ item, score: commandPaletteScore(item, query) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title))
    .slice(0, 18)
    .map((entry) => entry.item);
  commandPaletteSelectedIndex = Math.min(commandPaletteSelectedIndex, Math.max(0, items.length - 1));
  const sections = [
    { label: t('commandFiles'), section: 'files' as const },
    { label: t('commandActions'), section: 'actions' as const },
  ];
  list.innerHTML = items.length ? sections.map((section) => {
    const sectionItems = items.map((item, index) => ({ item, index })).filter((entry) => entry.item.section === section.section);
    if (!sectionItems.length) return '';
    return `
      <li class="command-section" role="presentation">${escapeHtml(section.label)}</li>
      ${sectionItems.map(({ item, index }) => `
        <li id="command-result-${index}" role="option" aria-selected="${index === commandPaletteSelectedIndex}" class="command-result ${index === commandPaletteSelectedIndex ? 'active' : ''}" data-command-index="${index}">
          <span class="command-title">${escapeHtml(item.title)}</span>
          ${item.detail ? `<small>${escapeHtml(item.detail)}</small>` : ''}
        </li>`).join('')}
    `;
  }).join('') : `<li class="command-empty">${t('commandPaletteEmpty')}</li>`;
  if (items.length) input.setAttribute('aria-activedescendant', `command-result-${commandPaletteSelectedIndex}`);
  else input.removeAttribute('aria-activedescendant');
  (list as unknown as { __items?: CommandPaletteItem[] }).__items = items;
}

function showCommandPalette(): void {
  closeViewMenu();
  closeTabMenu();
  closeCommandPalette();
  commandPaletteSelectedIndex = 0;
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop command-palette-backdrop';
  backdrop.id = 'command-palette-backdrop';
  const palette = document.createElement('form');
  palette.className = 'command-palette';
  palette.setAttribute('role', 'dialog');
  palette.setAttribute('aria-modal', 'true');
  palette.setAttribute('aria-label', t('commandPalette'));
  palette.innerHTML = `
    <div class="command-input-wrap"><span aria-hidden="true">${iconMarkup(searchIcon)}</span>
      <input class="command-input" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="command-results" data-testid="command-palette-input" type="text" autocomplete="off" spellcheck="false" placeholder="${t('commandPalettePlaceholder')}" aria-label="${t('commandPalette')}" />
    </div>
    <ul id="command-results" class="command-results" data-testid="command-palette-results" role="listbox" aria-label="${t('commandPalette')}"></ul>
  `;
  commandPaletteDismiss = mountDialog(backdrop, palette);
  const input = palette.querySelector<HTMLInputElement>('.command-input')!;
  const list = palette.querySelector<HTMLElement>('.command-results')!;
  renderCommandPaletteResults(input, list);
  void ensureFileIndex().then(() => {
    if (palette.isConnected) renderCommandPaletteResults(input, list);
  });
  input.focus();
  const runSelectedItem = (): boolean => {
    const items = (list as unknown as { __items?: CommandPaletteItem[] }).__items ?? [];
    const item = items[commandPaletteSelectedIndex];
    if (!item) return false;
    closeCommandPalette();
    item.run();
    return true;
  };
  input.addEventListener('input', () => {
    commandPaletteSelectedIndex = 0;
    renderCommandPaletteResults(input, list);
  });
  input.addEventListener('keydown', (event) => {
    const items = (list as unknown as { __items?: CommandPaletteItem[] }).__items ?? [];
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      commandPaletteSelectedIndex = items.length ? (commandPaletteSelectedIndex + 1) % items.length : 0;
      renderCommandPaletteResults(input, list);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      commandPaletteSelectedIndex = items.length ? (commandPaletteSelectedIndex - 1 + items.length) % items.length : 0;
      renderCommandPaletteResults(input, list);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      runSelectedItem();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeCommandPalette();
    }
  });
  list.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-command-index]') : null;
    if (!target) return;
    commandPaletteSelectedIndex = Number(target.dataset.commandIndex);
    runSelectedItem();
  });
}

function closeCommandPalette(): void {
  const dismiss = commandPaletteDismiss;
  commandPaletteDismiss = undefined;
  if (dismiss) dismiss();
  else document.querySelector('#command-palette-backdrop')?.remove();
}

function handleColorSchemeChange(): void {
  if (themePreference === 'system') {
    applyTheme();
    updateHeaderControls();
  }
}

function showOnboarding(): void {
  document.querySelector('#onboarding-dialog')?.closest('.dialog-backdrop')?.remove();
  let step = 1;
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop onboarding-backdrop';
  const dialog = document.createElement('form');
  dialog.id = 'onboarding-dialog';
  dialog.className = 'dialog onboarding-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'onboarding-title');
  const dismiss = mountDialog(backdrop, dialog, { dismissible: false });

  const renderStep = (): void => {
    const bodies: Record<number, string> = {
      1: `<p class="onboarding-copy">${t('onboardingWelcomeText')}</p>`,
      2: `
        <p class="onboarding-copy">${t('onboardingFolderText')}</p>
        <div class="onboarding-actions">
          <button class="ghost-action" type="button" data-onboarding="choose-folder"><span>${iconMarkup(folderIcon)}</span><span>${t('onboardingChooseFolder')}</span></button>
          <button class="ghost-action" type="button" data-onboarding="create-sample"><span>${iconMarkup(fileTextIcon)}</span><span>${t('onboardingCreateSample')}</span></button>
        </div>
      `,
      3: `
        <p class="onboarding-copy">${t('onboardingExtensionsText')}</p>
        <div class="extension-list" role="list" aria-label="${t('onboardingExtensionsHeading')}">
          ${['md', 'markdown', 'mdown', 'mkd', 'txt', 'text', 'log', 'csv', 'json', 'yaml', 'yml'].map((extension) => `<code role="listitem">.${extension}</code>`).join('')}
        </div>
      `,
      4: `<p class="onboarding-copy">${t('onboardingAssistantText')}</p>`,
    };
    const primaryLabel = step === ONBOARDING_STEPS ? t('onboardingFinish') : t('onboardingContinue');
    dialog.innerHTML = `
      <header class="onboarding-header">
        <h2 id="onboarding-title">${step === 1 ? t('onboardingWelcomeHeading') : step === 2 ? t('onboardingFolderHeading') : step === 3 ? t('onboardingExtensionsHeading') : t('onboardingAssistantHeading')}</h2>
      </header>
      <div class="onboarding-body">${bodies[step] ?? ''}</div>
      <footer class="dialog-actions onboarding-footer">
        ${step > 1 ? `<button class="ghost-action" type="button" data-onboarding="back">${t('onboardingBack')}</button>` : ''}
        <button class="primary-action" type="submit">${primaryLabel}</button>
      </footer>
    `;
    dialog.querySelector<HTMLButtonElement>('button:not([type="button"]), button[type="submit"]')?.focus();
  };

  const close = (): void => {
    void window.markdownMagic.completeOnboarding().then((result) => {
      if (!result.ok) {
        setStatus(errorMessage(result.error, t('onboardingCompleteFailed')), true);
        return;
      }
      window.localStorage.setItem('markdown-magic:onboarding-complete', '1');
      onboardingCompleted = true;
      dismiss();
    }).catch((error) => {
      setStatus(errorMessage(error, t('onboardingCompleteFailed')), true);
    });
  };

  dialog.addEventListener('click', async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const actionTarget = target?.closest<HTMLElement>('[data-onboarding]');
    const action = actionTarget?.dataset.onboarding;
    if (action === 'back') {
      step = Math.max(1, step - 1);
      renderStep();
      return;
    }
    if (action === 'choose-folder' && boundRoot) {
      await chooseFolderFromOnboarding();
      close();
      return;
    }
    if (action === 'create-sample') {
      try {
        const result = await window.markdownMagic.createSampleProject();
        if (!result.ok || !result.state || !result.files) throw new Error(result.error);
        state = mergeIncomingState(result.state);
        files = result.files;
        if (elements) await loadFileTree();
      } catch (error) {
        setStatus(errorMessage(error, t('onboardingSampleFailed')), true);
      }
      return;
    }
  });

  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    if (step < ONBOARDING_STEPS) {
      step += 1;
      renderStep();
      return;
    }
    close();
  });
  renderStep();
}

async function chooseFolderFromOnboarding(): Promise<void> {
  try {
    const result = await window.markdownMagic.chooseFolder();
    if (!result.ok || !result.state || !result.files) return;
    state = mergeIncomingState(result.state);
    files = result.files;
    libraryView = 'places';
    await resetNavigationView(result.state.rootPath);
    rememberRecentFolder(result.state.rootPath);
    await persistState();
  } catch {
    setStatus(t('folderChooseFailed'), true);
  }
}

function applyStoredViewPreferences(): void {
  documentViewMode = window.localStorage.getItem('markdown-magic:view-mode') === 'pages' ? 'pages' : 'flow';
  const storedColumns = Number(window.localStorage.getItem('markdown-magic:page-columns'));
  pageColumns = [1, 2, 3].includes(storedColumns) ? storedColumns : 1;
  applyDocumentView(false);
  applyDocumentZoom(readStoredZoomPercent(), false);
  assistantUndoByPath.clear();
  Object.entries(readStoredAssistantUndo()).forEach(([filePath, undo]) => assistantUndoByPath.set(filePath, undo));
  renderAssistant();
}

function cleanupWorkspace(): void {
  beforeCloseUnsubscribe?.();
  beforeCloseUnsubscribe = undefined;
  window.clearTimeout(saveTimer);
  window.clearTimeout(statusDismissTimer);
  window.clearTimeout(fileSearchTimer);
  if (pagePreviewFrame !== undefined) window.cancelAnimationFrame(pagePreviewFrame);
  window.clearInterval(autosaveTimer);
  saveTimer = undefined;
  statusDismissTimer = undefined;
  fileSearchTimer = undefined;
  pagePreviewFrame = undefined;
  temporaryPreview = false;
  autosaveTimer = undefined;
  menuDismiss?.();
  menuDismiss = undefined;
  menuUnsubscribe?.();
  menuUnsubscribe = undefined;
  rootAbortController?.abort();
  rootAbortController = undefined;
  destroyEditor();
  capturedSelection = undefined;
  conversationsByPath.clear(); conversationLoads.clear(); conversationWrites.clear(); selectedConversation.clear(); conversationErrors.clear();
  assistantBusyPath = null;
  assistantReturnFocus = null;
  fileIndexLoading = false;
  fileIndexGeneration += 1;
  indexedRootPath = null;
  boundRoot = undefined;
  elements = undefined;
  loadGeneration += 1;
}

function bindEvents(root: HTMLElement): void {
  rootAbortController = new AbortController();
  const listenerOptions = { signal: rootAbortController.signal };
  document.addEventListener('selectionchange', () => { requestAnimationFrame(captureEditorSelection); }, listenerOptions);
  root.addEventListener('pointerdown', captureEditorSelection, { ...listenerOptions, capture: true });
  root.addEventListener('assistant-discuss-selection', () => { void discussSelection(); }, listenerOptions);
  elements?.fileSearch.addEventListener('input', () => {
    renderFileList();
    queueFileIndex();
  }, listenerOptions);
  const zoomInput = root.querySelector<HTMLInputElement>('.zoom-input');
  if (zoomInput) {
    const commitZoomInput = (): void => {
      const parsed = parseZoomInput(zoomInput.value);
      if (parsed === null) {
        applyDocumentZoom(documentZoomPercent, false);
        setStatus(t('invalidZoom'));
        return;
      }
      applyDocumentZoom(parsed);
    };
    zoomInput.addEventListener('change', commitZoomInput, listenerOptions);
    zoomInput.addEventListener('blur', commitZoomInput, listenerOptions);
    zoomInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      commitZoomInput();
    }, listenerOptions);
  }
  const assistantForm = root.querySelector<HTMLFormElement>('.assistant-form');
  if (assistantForm) {
    assistantForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void runAssistantProposal(assistantForm.prompt.value);
    }, listenerOptions);
    const prompt = assistantForm.querySelector<HTMLTextAreaElement>('textarea');
    prompt?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      assistantForm.requestSubmit();
    }, listenerOptions);
  }
  elements?.assistantPanel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    closeAssistant();
  }, listenerOptions);
  root.querySelectorAll<HTMLButtonElement>('[data-action="toggle-assistant"]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleAssistant();
    }, listenerOptions);
  });
  bindSidebarResizer(root, listenerOptions);
  if (elements && typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      if (documentViewMode === 'pages') schedulePagePreview();
    });
    observer.observe(elements.editorHost);
    listenerOptions.signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  }
  elements?.editorHost.addEventListener('dragover', (event) => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); }, listenerOptions);
  elements?.editorHost.addEventListener('drop', (event) => {
    const images = [...(event.dataTransfer?.files ?? [])].filter((file) => file.type.startsWith('image/'));
    if (!images.length) return;
    event.preventDefault(); event.stopPropagation();
    for (const file of images) void insertImageFile(file);
  }, { ...listenerOptions, capture: true });
  elements?.editorHost.addEventListener('paste', (event) => {
    const images = [...(event.clipboardData?.files ?? [])].filter((file) => file.type.startsWith('image/'));
    if (!images.length) return;
    event.preventDefault(); event.stopPropagation();
    for (const file of images) void insertImageFile(file);
  }, { ...listenerOptions, capture: true });
  root.addEventListener('click', (event) => {
    if (suppressClickAfterDrag) {
      suppressClickAfterDrag = false;
      return;
    }
    const target = eventElement(event);
    if (!target) return;
    const footnote = target.closest<HTMLAnchorElement>('.page-preview-grid a[href^="#"]');
    if (footnote) {
      event.preventDefault();
      const targetId = footnote.getAttribute('href')!.slice(1);
      if (!targetId) return;
      const destination = footnote.closest('.page-preview-grid')?.querySelector<HTMLElement>('#' + CSS.escape(targetId));
      if (destination) {
        destination.tabIndex = -1;
        destination.focus({ preventScroll: true });
        destination.scrollIntoView({ block: 'center' });
      }
      return;
    }
    const collapseTarget = target.closest<HTMLElement>('[data-toggle-collapse]');
    if (collapseTarget?.dataset.groupId) {
      void toggleGroup(collapseTarget.dataset.groupId);
      return;
    }
    const editGroupTarget = target.closest<HTMLElement>('[data-edit-group]');
    const editedGroupId = editGroupTarget?.closest<HTMLElement>('[data-group-id]')?.dataset.groupId;
    if (editedGroupId) {
      editGroup(editedGroupId);
      return;
    }
    const library = target.closest<HTMLElement>('[data-library-view]')?.dataset.libraryView;
    if (library && ['recent', 'drafts', 'favorites', 'places'].includes(library)) {
      libraryView = library as typeof libraryView;
      void refreshDrafts();
      renderFileList();
      return;
    }
    const draftPath = target.closest<HTMLElement>('[data-draft-path]')?.dataset.draftPath;
    if (draftPath) { void openDraft(draftPath); return; }
    const place = target.closest<HTMLElement>('[data-open-place]')?.dataset.openPlace;
    if (place) { void switchToRecentFolder(place); return; }
    const actionTarget = target.closest<HTMLElement>('[data-action]');
    if (actionTarget?.dataset.action) {
      void runAction(actionTarget.dataset.action);
      return;
    }
    const viewMode = target.closest<HTMLElement>('[data-view-mode]')?.dataset.viewMode;
    if (viewMode === 'flow' || viewMode === 'pages') {
      setDocumentViewMode(viewMode);
      return;
    }
    const pageColumnTarget = target.closest<HTMLElement>('[data-page-columns]');
    if (pageColumnTarget?.dataset.pageColumns) {
      setPageColumns(Number(pageColumnTarget.dataset.pageColumns));
      return;
    }
    const zoomTarget = target.closest<HTMLElement>('[data-zoom]');
    const zoomDirection = zoomTarget?.dataset.zoom;
    if (zoomDirection === 'in' || zoomDirection === 'out' || zoomDirection === 'reset') {
      changeZoom(zoomDirection);
      return;
    }
    const assistantCommand = target.closest<HTMLElement>('[data-assistant-command]')?.dataset.assistantCommand;
    if (typeof assistantCommand === 'string') {
      if (elements) elements.assistantPrompt.value = assistantCommand;
      void runAssistantProposal(assistantCommand);
      return;
    }
    const closeTarget = target.closest<HTMLElement>('[data-close-tab]');
    if (closeTarget) {
      event.stopPropagation();
      void closeDocument(closeTarget.dataset.closeTab ?? '');
      return;
    }
    const directoryTarget = target.closest<HTMLElement>('[data-directory-path]');
    if (target.closest('[data-toggle-directory]') && directoryTarget?.dataset.directoryPath) {
      void toggleDirectory(directoryTarget.dataset.directoryPath);
      return;
    }
    const pinTarget = target.closest<HTMLElement>('[data-pin-path]');
    if (pinTarget?.dataset.pinPath) {
      togglePinnedNavigationPath(pinTarget.dataset.pinPath, pinTarget.dataset.pinKind === 'directory');
      return;
    }
    const selectionTarget = target.closest<HTMLElement>('[data-select-path]');
    if (selectionTarget?.dataset.selectPath) {
      toggleFileSelection(selectionTarget.dataset.selectPath);
      return;
    }
    const recentTarget = target.closest<HTMLElement>('[data-open-recent]');
    if (recentTarget?.dataset.openRecent) {
      event.preventDefault();
      void openRecentDocument(recentTarget.dataset.openRecent);
      return;
    }
    const removeRecentTarget = target.closest<HTMLElement>('[data-remove-recent]');
    if (removeRecentTarget?.dataset.removeRecent) {
      forgetRecentDocument(removeRecentTarget.dataset.removeRecent);
      renderRecentViews();
      return;
    }
    if (target.closest<HTMLElement>('[data-clear-recents]')) {
      recentDocuments = [];
      persistRecentDocuments();
      renderRecentViews();
      return;
    }
    const folderSwitcher = target.closest<HTMLSelectElement>('.folder-switcher');
    if (folderSwitcher) return;
    const tabTarget = target.closest<HTMLElement>('[data-tab-id]');
    if (tabTarget) {
      void activateTab(tabTarget.dataset.tabId ?? '');
      return;
    }
    const fileTarget = target.closest<HTMLElement>('[data-open-path]');
    if (fileTarget?.dataset.openPath) {
      void openDocument(fileTarget.dataset.openPath);
      return;
    }
    const groupTarget = target.closest<HTMLElement>('[data-group-id]');
    if (groupTarget) void toggleGroup(groupTarget.dataset.groupId ?? '');
  }, listenerOptions);
  root.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'k') { event.preventDefault(); event.stopPropagation(); void discussSelection(); }
  }, { ...listenerOptions, capture: true });
  root.addEventListener('keydown', (event) => {
    const target = eventElement(event);
    const file = target?.closest<HTMLElement>('[data-open-recent], [data-open-path]');
    if (file && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      event.preventDefault();
      const rect = file.getBoundingClientRect();
      showFileMenu(file.dataset.openRecent ?? file.dataset.openPath!, Boolean(file.dataset.openRecent), rect.left, rect.bottom, file);
      return;
    }
    const tab = target?.closest<HTMLElement>('[data-tab-id]');
    if (!tab?.dataset.tabId) return;
    if ((event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      event.preventDefault();
      const rect = tab.getBoundingClientRect();
      showTabMenu(tab.dataset.tabId, rect.right, rect.bottom);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      void closeDocument(tab.dataset.tabId);
    } else if ((event.metaKey || event.ctrlKey) && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      state = moveTabByOffset(state, tab.dataset.tabId, event.key === 'ArrowLeft' ? -1 : 1);
      void persistState().then(renderTabs);
    } else if (!event.metaKey && !event.ctrlKey && !event.altKey && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const tabs = visibleTabsForState(state);
      const currentIndex = tabs.findIndex((item) => item.id === tab.dataset.tabId);
      if (currentIndex < 0) return;
      const nextIndex = event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? tabs.length - 1
          : (currentIndex + (event.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length;
      const nextTab = tabs[nextIndex];
      if (!nextTab) return;
      void activateTab(nextTab.id).then(() => document.getElementById(tabElementId(nextTab.id))?.focus());
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      void activateTab(tab.dataset.tabId);
    }
  }, listenerOptions);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && documentViewMode === 'pages'
      && !document.querySelector('[role="dialog"], [role="menu"], .find-bar, #command-palette-backdrop')
      && !eventElement(event)?.closest('input, textarea, [contenteditable="true"]')) {
      event.preventDefault();
      setDocumentViewMode('flow');
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'w') {
      event.preventDefault();
      if (event.shiftKey) {
        const activeGroup = state.tabs.find((tab) => tab.id === state.activeTabId)?.groupId;
        if (activeGroup) void closeGroupTabs(activeGroup);
      } else if (state.activeTabId) {
        void closeDocument(state.activeTabId);
      }
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === ',') {
      event.preventDefault();
      showSettings();
      return;
    }
    if (!(event.metaKey || event.ctrlKey)) return;
    if (event.key === '=' || event.key === '+') {
      event.preventDefault();
      changeZoom('in');
    } else if (event.key === '-') {
      event.preventDefault();
      changeZoom('out');
    } else if (event.key === '0') {
      event.preventDefault();
      changeZoom('reset');
    }
  }, listenerOptions);
  window.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (document.querySelector('#command-palette-backdrop')) closeCommandPalette();
      else showCommandPalette();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 't') {
      event.preventDefault();
      void restoreClosedTab();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === '/') {
      event.preventDefault();
      showShortcuts();
      return;
    }
  }, listenerOptions);
  root.addEventListener('contextmenu', (event) => {
    const target = eventElement(event);
    const tab = target?.closest<HTMLElement>('[data-tab-id]');
    const group = target?.closest<HTMLElement>('[data-group-id]');
    const recent = target?.closest<HTMLElement>('[data-open-recent]');
    const file = target?.closest<HTMLElement>('[data-open-path]');
    if (tab?.dataset.tabId) {
      event.preventDefault();
      showTabMenu(tab.dataset.tabId, event.clientX, event.clientY);
    } else if (group?.dataset.groupId) {
      event.preventDefault();
      editGroup(group.dataset.groupId);
    } else if (recent?.dataset.openRecent || file?.dataset.openPath) {
      event.preventDefault();
      showFileMenu(recent?.dataset.openRecent ?? file!.dataset.openPath!, Boolean(recent), event.clientX, event.clientY, recent ?? file);
    }
  }, listenerOptions);
  root.addEventListener('pointerdown', (event) => {
    if (event.button !== 1) return;
    const middleTab = eventElement(event)?.closest<HTMLElement>('[data-tab-id]');
    if (!middleTab?.dataset.tabId) return;
    event.preventDefault();
    void closeDocument(middleTab.dataset.tabId);
  }, listenerOptions);
  root.addEventListener('pointerdown', startTabDrag, listenerOptions);
  root.addEventListener('change', (event) => {
    const select = event.target instanceof HTMLSelectElement ? event.target : null;
    if (!select?.classList.contains('folder-switcher')) return;
    const selectedPath = select.value;
    select.value = state.rootPath ?? '';
    if (selectedPath && selectedPath !== state.rootPath) void switchToRecentFolder(selectedPath);
  });
  if (!documentClickBound) {
    document.addEventListener('click', handleDocumentClick);
    documentClickBound = true;
  }
  menuUnsubscribe = window.markdownMagic.onMenuAction((action) => {
    if (action === 'new-document') void newDocument();
    if (['save-as', 'rename-document', 'move-document', 'duplicate-document', 'find', 'find-next', 'print', 'export-pdf', 'settings'].includes(action)) void runAction(action);
    if (action === 'save') void saveActiveTab(true);
    if (action === 'open-folder') void chooseFolder();
    if (action === 'open-file') void chooseDocument();
    if (action === 'editor-view') setDocumentViewMode('flow');
    if (action === 'page-view') setDocumentViewMode('pages');
    if (action === 'zoom-in') changeZoom('in');
    if (action === 'zoom-out') changeZoom('out');
    if (action === 'zoom-reset') changeZoom('reset');
    if (action === 'command-palette') showCommandPalette();
    if (action === 'emoji-panel') void openEmojiPanel();
    if (action === 'close-active-tab') {
      if (state.activeTabId) void closeDocument(state.activeTabId);
      return;
    }
    if (action === 'close-active-group') {
      const activeGroup = state.tabs.find((tab) => tab.id === state.activeTabId)?.groupId;
      if (activeGroup) void closeGroupTabs(activeGroup);
      return;
    }
    if (action === 'restore-closed-tab') void restoreClosedTab();
    if (action === 'shortcuts') showShortcuts();
  });
  window.markdownMagic.onWorkspaceLoaded(async (result) => {
    if (!result.ok || !result.state || !result.files) {
      setStatus(result.error ?? t('fileOpenFailed'), true);
      return;
    }
    state = mergeIncomingState(result.state);
    files = result.files;
    rememberRecentFolder(result.state.rootPath);
    await loadFileTree();
    render();
    await loadActiveTab();
    render();
  });
  const checkDiskAndAutosave = (): void => {
    if (document.hidden) return;
    void checkExternalChange().then(() => {
      if (state.activeTabId) void saveActiveTab(false);
    });
  };
  window.addEventListener('visibilitychange', checkDiskAndAutosave, listenerOptions);
  autosaveTimer = window.setInterval(checkDiskAndAutosave, 1500);
}

function handleDocumentClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!target?.closest('#tab-menu, #file-menu, #view-menu, .document-menu, [data-action="document-menu"], [data-action="view-menu"]')) closeTabMenu();
  if (!target?.closest('#folder-manager') && !target?.closest('[data-action="manage-folders"]')) closeFolderManager();
}

function clearDropMarks(): void {
  document.querySelectorAll('.is-drop-target, .drop-before, .drop-after').forEach((element) => {
    element.classList.remove('is-drop-target', 'drop-before', 'drop-after');
  });
}

function startTabDrag(event: PointerEvent): void {
  if (event.button !== 0 || event.target instanceof Element && event.target.closest('[data-close-tab], .tab-close, [data-toggle-collapse]')) return;
  const element = event.target instanceof Element ? event.target : null;
  const tab = element?.closest<HTMLElement>('[data-tab-id]');
  const group = element?.closest<HTMLElement>('.group-chip[data-group-id]');
  const id = tab?.dataset.tabId ?? group?.dataset.groupId;
  if (!id || !tab && !group) return;

  pointerDrag = {
    kind: tab ? 'tab' : 'group',
    id,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    active: false,
    source: (tab ?? group)!,
  };
  window.addEventListener('pointermove', movePointerDrag);
  window.addEventListener('pointerup', endPointerDrag, { once: true });
  window.addEventListener('pointercancel', cancelPointerDrag, { once: true });
}

function movePointerDrag(event: PointerEvent): void {
  if (!pointerDrag || event.pointerId !== pointerDrag.pointerId) return;
  if (!pointerDrag.active) {
    if (Math.hypot(event.clientX - pointerDrag.startX, event.clientY - pointerDrag.startY) < 6) return;
    pointerDrag.active = true;
    suppressClickAfterDrag = true;
    pointerDrag.source.classList.add('is-dragging');
    const ghost = pointerDrag.source.cloneNode(true) as HTMLElement;
    ghost.className = `${pointerDrag.kind === 'tab' ? 'tab' : 'group-chip'} drag-ghost`;
    ghost.removeAttribute('data-tab-id');
    ghost.removeAttribute('data-group-id');
    document.body.append(ghost);
    pointerDrag.ghost = ghost;
    document.body.classList.add('is-pointer-dragging');
  }

  event.preventDefault();
  if (pointerDrag.ghost) {
    pointerDrag.ghost.style.left = `${event.clientX}px`;
    pointerDrag.ghost.style.top = `${event.clientY}px`;
  }
  updatePointerDropMark(event);
}

function updatePointerDropMark(event: PointerEvent): void {
  clearDropMarks();
  if (!pointerDrag?.active) return;
  const target = pointerDropTarget(event);
  if (!target) return;

  if (pointerDrag.kind === 'group') {
    if (target.group && target.group.dataset.groupId !== pointerDrag.id) {
      const rect = target.group.getBoundingClientRect();
      target.group.classList.add(event.clientX < rect.left + rect.width / 2 ? 'drop-before' : 'drop-after');
    }
    return;
  }
  if (target.tab && target.tab.dataset.tabId !== pointerDrag.id) {
    const rect = target.tab.getBoundingClientRect();
    const relativePosition = (event.clientX - rect.left) / rect.width;
    if (relativePosition < 0.28) target.tab.classList.add('drop-before');
    else if (relativePosition > 0.72) target.tab.classList.add('drop-after');
    else target.tab.classList.add('drop-center');
  } else if (target.group) {
    target.group.classList.add('is-drop-target');
  }
}

function pointerDropTarget(event: PointerEvent): { tab?: HTMLElement; group?: HTMLElement } {
  const elements = document.elementsFromPoint(event.clientX, event.clientY);
  for (const element of elements) {
    const tab = element.closest<HTMLElement>('[data-tab-id]');
    const group = element.closest<HTMLElement>('[data-group-id]');
    if (tab || group) return { tab: tab ?? undefined, group: group ?? undefined };
  }
  return {};
}

async function endPointerDrag(event: PointerEvent): Promise<void> {
  const drag = pointerDrag;
  removePointerDragListeners();
  if (!drag || event.pointerId !== drag.pointerId) return;
  clearDropMarks();
  drag.source.classList.remove('is-dragging');
  drag.ghost?.remove();
  document.body.classList.remove('is-pointer-dragging');
  pointerDrag = undefined;
  if (!drag.active) {
    suppressClickAfterDrag = false;
    return;
  }

  const target = pointerDropTarget(event);
  if (drag.kind === 'group') {
    const targetGroupId = target.group?.dataset.groupId;
    if (!targetGroupId || targetGroupId === drag.id) return;
    const sourceIndex = state.groups.findIndex((group) => group.id === drag.id);
    const targetIndex = state.groups.findIndex((group) => group.id === targetGroupId);
    if (sourceIndex === -1 || targetIndex === -1) return;
    state = moveGroup(state, drag.id, targetGroupId, event.clientX < target.group!.getBoundingClientRect().left + target.group!.getBoundingClientRect().width / 2 ? 'before' : 'after');
    await persistState();
    render();
    return;
  }

  const targetGroupId = target.group?.dataset.groupId;
  if (target.group && (targetGroupId || targetGroupId === '')) {
    await moveTab(drag.id, targetGroupId || null);
    return;
  }
  const targetTabId = target.tab?.dataset.tabId;
  if (targetTabId && targetTabId !== drag.id) {
    await handleTabDrop(drag.id, targetTabId, event.clientX);
    return;
  }
  await moveTab(drag.id, null);
}

function cancelPointerDrag(event: PointerEvent): void {
  if (!pointerDrag || event.pointerId !== pointerDrag.pointerId) return;
  clearDropMarks();
  pointerDrag.source.classList.remove('is-dragging');
  pointerDrag.ghost?.remove();
  document.body.classList.remove('is-pointer-dragging');
  pointerDrag = undefined;
  suppressClickAfterDrag = false;
  removePointerDragListeners();
}

function removePointerDragListeners(): void {
  window.removeEventListener('pointermove', movePointerDrag);
  window.removeEventListener('pointerup', endPointerDrag);
  window.removeEventListener('pointercancel', cancelPointerDrag);
}

async function chooseFolder(): Promise<void> {
  try {
    await persistState();
    const result = await window.markdownMagic.chooseFolder();
    if (!result.ok || !result.state || !result.files) {
      setStatus(result.error ?? t('folderChooseFailed'), true);
      return;
    }
    state = mergeIncomingState(result.state);
    files = result.files;
    libraryView = 'places';
    await resetNavigationView(result.state.rootPath);
    rememberRecentFolder(result.state.rootPath);
    await persistState();
    render();
    await loadActiveTab();
    render();
  } catch (error) {
    setStatus(errorMessage(error, t('folderChooseFailed')), true);
  }
}

function folderName(path: string): string {
  return path.slice(Math.max(0, path.lastIndexOf('/') + 1)) || path;
}

function folderSwitcherMarkup(): string {
  const options: string[] = [];
  if (state.rootPath) options.push(`<option value="${escapeHtml(state.rootPath)}">${escapeHtml(folderName(state.rootPath))}</option>`);
  recentFolders.filter((item) => item.path !== state.rootPath).forEach((item) => {
    options.push(`<option value="${escapeHtml(item.path)}" title="${escapeHtml(item.path)}">${escapeHtml(item.name)}</option>`);
  });
  return `
    <div class="folder-switch-wrap">
      <span class="sr-only">${t('workspaceFolder')}</span>
      <select class="folder-switcher" data-testid="folder-switcher" aria-label="${t('workspaceFolder')}" title="${t('workspaceFolder')}">
        <option value="" disabled hidden ${state.rootPath ? '' : 'selected'}>${t('chooseRootFirst')}</option>
        ${options.join('')}
      </select>
      <button class="icon-action folder-manage" type="button" data-action="manage-folders" data-testid="folder-manage-button" aria-haspopup="menu" aria-expanded="false" title="${t('manageFolders')}" aria-label="${t('manageFolders')}">${iconMarkup(moreIcon)}</button>
    </div>
  `;
}

async function switchToRecentFolder(path: string): Promise<void> {
  try {
    await persistState();
    const result = await window.markdownMagic.switchToFolder(path);
    if (!result.ok || !result.state || !result.files) {
      forgetRecentFolder(path);
      setStatus(result.error ?? t('switchFolderFailed'), true);
      updateFolderSwitcher();
      renderFileList();
      return;
    }
    state = mergeIncomingState(result.state);
    files = result.files;
    await resetNavigationView(state.rootPath);
    rememberRecentFolder(state.rootPath);
    await persistState();
    render();
    await loadActiveTab();
    render();
  } catch (error) {
    forgetRecentFolder(path);
    setStatus(errorMessage(error, t('switchFolderFailed')), true);
    updateFolderSwitcher();
    renderFileList();
  }
}

function rememberRecentFolder(path: string | null): void {
  if (!path) return;
  recentFolders = [{ path, name: folderName(path), openedAt: Date.now() }, ...recentFolders.filter((item) => item.path !== path)]
    .slice(0, recentFolderLimit);
  persistRecentFolders();
}

function forgetRecentFolder(path: string): void {
  recentFolders = recentFolders.filter((item) => item.path !== path);
  persistRecentFolders();
}

function persistRecentFolders(): void {
  window.localStorage.setItem('markdown-magic:recent-folders', JSON.stringify(recentFolders));
}

function showFolderManager(): void {
  const button = boundRoot?.querySelector<HTMLButtonElement>('[data-action="manage-folders"]');
  const rect = button?.getBoundingClientRect();
  if (!button || !rect) return;
  closeFolderManager();
  const menu = document.createElement('div');
  menu.id = 'folder-manager';
  menu.className = 'context-menu folder-manager';
  menu.setAttribute('aria-label', t('workspaceFolder'));
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `
    <div class="context-label">${t('workspaceFolder')}</div>
    ${recentFolders.map((item) => `
      <div class="folder-manager-row">
        <button type="button" role="menuitem" class="${item.path === state.rootPath ? 'active' : ''}" data-folder-path="${escapeHtml(item.path)}" title="${escapeHtml(item.path)}">
          <span>${escapeHtml(item.name)}</span>
        </button>
        <button type="button" role="menuitem" data-remove-folder="${escapeHtml(item.path)}" title="${t('removeRecentFolder')}" aria-label="${t('removeRecentFolder')}" ${item.path === state.rootPath ? 'disabled' : ''}>${iconMarkup(closeIcon)}</button>
      </div>
    `).join('')}
    <hr />
    <button type="button" role="menuitem" data-clear-folders ${recentFolders.filter((item) => item.path !== state.rootPath).length ? '' : 'disabled'}>${t('clearRecentFolders')}</button>
  `;
  document.body.append(menu);
  positionMenu(menu, rect.left, rect.bottom + 6);
  button.setAttribute('aria-expanded', 'true');
  menuDismiss = () => closeFolderManager();
  menu.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
  menu.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    closeFolderManager();
    button.focus();
  });
  menu.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const folderTarget = target?.closest<HTMLElement>('[data-folder-path]');
    if (folderTarget?.dataset.folderPath) {
      closeFolderManager();
      void switchToRecentFolder(folderTarget.dataset.folderPath);
      return;
    }
    const removeTarget = target?.closest<HTMLElement>('[data-remove-folder]');
    if (removeTarget?.dataset.removeFolder) {
      forgetRecentFolder(removeTarget.dataset.removeFolder);
      updateFolderSwitcher();
      showFolderManager();
      return;
    }
    if (target?.closest('[data-clear-folders]')) {
      recentFolders = state.rootPath ? recentFolders.filter((item) => item.path === state.rootPath) : [];
      persistRecentFolders();
      updateFolderSwitcher();
      showFolderManager();
    }
  });
}

function closeFolderManager(): void {
  if (!document.querySelector('#folder-manager')) return;
  document.querySelector('#folder-manager')?.remove();
  menuDismiss = undefined;
  const button = boundRoot?.querySelector<HTMLButtonElement>('[data-action="manage-folders"]');
  if (button) button.setAttribute('aria-expanded', 'false');
}

function updateFolderSwitcher(): void {
  const switcher = boundRoot?.querySelector<HTMLSelectElement>('.folder-switcher');
  const parent = switcher?.parentElement;
  if (!parent) return;
  parent.outerHTML = folderSwitcherMarkup();
}

async function chooseDocument(): Promise<void> {
  try {
    await persistState();
    const result = await window.markdownMagic.chooseDocument();
    if (!result.ok || !result.state || !result.files) {
      setStatus(result.error ?? t('fileOpenFailed'), true);
      return;
    }
    state = mergeIncomingState(result.state);
    files = result.files;
    await loadFileTree();
    rememberRecentFolder(result.state.rootPath);
    render();
    await loadActiveTab();
    render();
  } catch (error) {
    setStatus(errorMessage(error, t('fileOpenFailed')), true);
  }
}

async function openDocument(path: string): Promise<void> {
  if (!path) return;
  const next = openFile(state, path);
  if (next.activeTabId === state.activeTabId) {
    rememberRecentDocument(path);
    renderTabs();
    return;
  }
  await saveActiveTab(false);
  state = openFile(state, path);
  await persistState();
  render();
  await loadActiveTab();
  const openedTab = state.tabs.find((tab) => tab.id === next.activeTabId);
  if (openedTab && !openedTab.missing && !openedTab.draft) rememberRecentDocument(path);
  render();
}

function rememberRecentDocument(path: string): void {
  const name = path.slice(Math.max(0, path.lastIndexOf('/') + 1)) || path;
  recentDocuments = [{ path, name, openedAt: Date.now() }, ...recentDocuments.filter((item) => item.path !== path)].slice(0, recentDocumentLimit);
  persistRecentDocuments();
}

async function openRecentDocument(path: string): Promise<void> {
  try {
    const result = await window.markdownMagic.resolveRecentDocument(path);
    if (!result.ok || !result.path || !result.name) {
      forgetRecentDocument(path);
      setStatus(t('recentUnavailable'), true);
      renderRecentViews();
      return;
    }
    if (result.path !== path) forgetRecentDocument(path);
    await openDocument(result.path);
  } catch (error) {
    setStatus(errorMessage(error, t('fileOpenFailed')), true);
  }
}

function forgetRecentDocument(path: string): void {
  recentDocuments = recentDocuments.filter((item) => item.path !== path);
  persistRecentDocuments();
}

function persistRecentDocuments(): void {
  window.localStorage.setItem('markdown-magic:recent-documents', JSON.stringify(recentDocuments));
}

function renderRecentViews(): void {
  renderFileList();
  if (!state.activeTabId) renderWelcome();
}

async function activateTab(tabId: string): Promise<void> {
  if (!tabId || !state.tabs.some((tab) => tab.id === tabId) || state.activeTabId === tabId) return;
  await saveActiveTab(false);
  state = { ...state, activeTabId: tabId };
  await persistState();
  render();
  await loadActiveTab();
  const activatedTab = state.tabs.find((item) => item.id === tabId);
  if (activatedTab?.missing) return;
  render();
}

async function closeDocument(tabId: string): Promise<void> {
  const closingTab = state.tabs.find((tab) => tab.id === tabId);
  if (!closingTab) return;
  if (!await prepareTabsForClose([closingTab])) return;
  rememberClosedTabs([closingTab]);
  conflictedPaths.delete(closingTab.path);
  state = closeTab(state, tabId);
  await persistState();
  resolveStatus();
  render();
  await loadActiveTab();
  render();
}

async function confirmCloseWithoutSaving(tabs: EditorTab[]): Promise<boolean> {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    const dialog = document.createElement('div');
    dialog.className = 'dialog';
    dialog.id = 'close-without-saving-dialog';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'close-without-saving-title');
    dialog.setAttribute('aria-describedby', 'close-without-saving-description');
    const description = tabs.length === 1
      ? text('closeWithoutSavingDescription', tabs[0]!.title, tabs[0]!.missing || conflictedPaths.has(tabs[0]!.path))
      : text('closeWithoutSavingMultiple', tabs.length);
    dialog.innerHTML = `<h2 id="close-without-saving-title">${t('closeWithoutSavingTitle')}</h2>
      <p id="close-without-saving-description">${escapeHtml(description)}</p>
      <div class="dialog-actions"><button class="ghost-action" type="button" data-cancel>${t('cancel')}</button>
      <button class="ghost-action danger-action" type="button" data-discard>${t('closeWithoutSaving')}</button></div>`;
    const close = mountDialog(backdrop, dialog, { dismissible: false });
    const finish = (discard: boolean): void => { close(); resolve(discard); };
    dialog.querySelector('[data-cancel]')?.addEventListener('click', () => finish(false));
    dialog.querySelector('[data-discard]')?.addEventListener('click', () => finish(true));
    dialog.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); } });
    dialog.querySelector<HTMLButtonElement>('[data-cancel]')?.focus();
  });
}

async function prepareTabsForClose(tabs: EditorTab[]): Promise<boolean> {
  const discard: EditorTab[] = [];
  for (const tab of tabs) {
    const session = sessions.get(tab.id);
    if (session?.saving) await session.saving;
    const hasLocalChanges = tab.dirty || (session !== undefined && session.content !== session.savedContent);
    if (session && hasLocalChanges && await saveSession(session, false)) continue;
    if (hasLocalChanges || (session && conflictedPaths.has(tab.path))) discard.push(tab);
  }
  const unsaved = discard.filter((tab) => tab.dirty || sessions.get(tab.id)?.content !== sessions.get(tab.id)?.savedContent);
  if (unsaved.length && !await confirmCloseWithoutSaving(unsaved)) return false;
  for (const tab of discard) {
    const session = sessions.get(tab.id);
    if (session) {
      window.clearTimeout(session.timer);
      await session.recovery;
    }
    const recovered = await window.markdownMagic.readRecovery(tab.id);
    if (!recovered.ok) { setStatus(recovered.error ?? t('saveFailed'), true); return false; }
    const cleared = await window.markdownMagic.clearRecovery(tab.id, Math.max(Date.now(), session?.revision ?? 0, recovered.recovery?.revision ?? 0));
    if (!cleared.ok) { setStatus(cleared.error ?? t('saveFailed'), true); return false; }
    if (session) { sessions.delete(tab.id); await session.editor?.destroy(); session.host.remove(); }
    state = setTabDirty(state, tab.id, false);
  }
  return true;
}

function rememberClosedTabs(closingTabs: EditorTab[]): void {
  for (const tab of [...closingTabs].reverse()) {
    const index = state.tabs.findIndex((item) => item.id === tab.id);
    closedTabs.push({
      tab: state.tabs[index] ?? tab,
      index,
      content: sessions.get(tab.id)?.content,
    });
  }
  while (closedTabs.length > 30) closedTabs.shift();
}

async function restoreClosedTab(): Promise<void> {
  let entry = closedTabs.pop();
  while (entry && state.tabs.some((tab) => tab.path === entry!.tab.path)) entry = closedTabs.pop();
  if (!entry) {
    setStatus(t('noClosedTab'));
    return;
  }

  await saveActiveTab(false);
  const restoredTab: EditorTab = {
    ...entry.tab,
    groupId: entry.tab.groupId && state.groups.some((group) => group.id === entry!.tab.groupId) ? entry.tab.groupId : null,
  };
  const tabs = [...state.tabs];
  tabs.splice(Math.max(0, Math.min(entry.index, tabs.length)), 0, restoredTab);
  state = { ...state, tabs, activeTabId: restoredTab.id };
  await persistState();
  render();
  await loadActiveTab();
  if (!sessions.has(restoredTab.id) && entry.content !== undefined && activeEditorPath === restoredTab.path && activeEditor) {
    suppressEditorChange = true;
    try {
      await activeEditor.setMarkdown(entry.content);
      state = setTabDirty(state, restoredTab.id, true);
      await persistState();
    } finally {
      suppressEditorChange = false;
    }
  }
  render();
  setStatus(t('tabRestored'));
}

async function closeOtherTabs(tabId: string): Promise<void> {
  const keepTab = state.tabs.find((tab) => tab.id === tabId);
  if (!keepTab) return;
  const closingTabs = state.tabs.filter((tab) => tab.id !== tabId);
  if (closingTabs.length === 0) return;
  if (!await prepareTabsForClose(closingTabs)) return;
  rememberClosedTabs(closingTabs);
  for (const tab of closingTabs) {
    conflictedPaths.delete(tab.path);
    assistantUndoByPath.delete(tab.path);
  }
  state = { ...state, tabs: [keepTab], activeTabId: keepTab.id };
  await persistState();
  render();
  await loadActiveTab();
  render();
}

async function closeOtherTabsInGroup(tabId: string): Promise<void> {
  const keepTab = state.tabs.find((tab) => tab.id === tabId);
  if (!keepTab?.groupId) return;
  const group = state.groups.find((item) => item.id === keepTab.groupId);
  if (!group) return;
  const closingTabs = state.tabs.filter((tab) => tab.groupId === keepTab.groupId && tab.id !== keepTab.id);
  if (closingTabs.length === 0) return;
  if (!await prepareTabsForClose(closingTabs)) return;
  rememberClosedTabs(closingTabs);
  for (const tab of closingTabs) {
    conflictedPaths.delete(tab.path);
    assistantUndoByPath.delete(tab.path);
  }
  const keptIds = new Set([keepTab.id]);
  state = { ...state, tabs: state.tabs.filter((tab) => keptIds.has(tab.id) || tab.groupId !== keepTab.groupId), activeTabId: keepTab.id };
  await persistState();
  render();
  await loadActiveTab();
  render();
}

async function closeGroupTabs(groupId: string): Promise<void> {
  if (!groupId) return;
  const group = state.groups.find((item) => item.id === groupId);
  const closingTabs = state.tabs.filter((tab) => tab.groupId === groupId);
  if (!group || closingTabs.length === 0) return;
  if (!await prepareTabsForClose(closingTabs)) return;
  rememberClosedTabs(closingTabs);
  for (const tab of closingTabs) {
    conflictedPaths.delete(tab.path);
    assistantUndoByPath.delete(tab.path);
  }
  state = closeTab(state, closingTabs[0]!.id);
  for (const tab of closingTabs.slice(1)) state = closeTab(state, tab.id);
  await persistState();
  render();
  await loadActiveTab();
  render();
}

async function createGroup(): Promise<void> {
  const id = `group-${state.groups.length + 1}-${Date.now()}`;
  const group: TabGroup = { id, name: `${locale === 'de' ? 'Gruppe' : 'Group'} ${state.groups.length + 1}`, description: '', icon: '◆', color: groupColors[state.groups.length % groupColors.length]!, collapsed: false };
  state = upsertGroup(state, group);
  await persistState();
  render();
  editGroup(group.id);
}

async function toggleGroup(groupId: string): Promise<void> {
  if (!groupId || !state.groups.some((group) => group.id === groupId)) return;
  state = toggleGroupCollapsed(state, groupId);
  await persistState();
  render();
}

async function moveTab(tabId: string, groupId: string | null): Promise<void> {
  const next = assignTabToGroup(state, tabId, groupId);
  if (next === state) return;
  state = next;
  await persistState();
  render();
}

function editGroup(groupId: string): void {
  const group = state.groups.find((item) => item.id === groupId);
  if (!group) return;
  document.querySelector<HTMLElement>('#group-dialog')?.closest('.dialog-backdrop')?.remove();
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  const dialog = document.createElement('form');
  dialog.id = 'group-dialog';
  dialog.className = 'dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'group-dialog-title');
  dialog.innerHTML = `
    <div class="dialog-header"><div><span class="document-kicker">${t('groupKicker')}</span><h2 id="group-dialog-title">${t('groupDialogTitle')}</h2></div><button type="button" class="icon-action" data-cancel aria-label="${t('closeDialog')}">${iconMarkup(closeIcon)}</button></div>
    <label>${t('name')}<input name="name" maxlength="40" required value="${escapeHtml(group.name)}" /></label>
    <label>${t('description')}<textarea name="description" maxlength="120" rows="3" placeholder="${t('descriptionPlaceholder')}">${escapeHtml(group.description)}</textarea></label>
    <div class="dialog-row"><label>${t('icon')}<input name="icon" maxlength="2" required value="${escapeHtml(group.icon)}" /></label><label>${t('color')}<select name="color">${groupColors.map((color) => `<option value="${color}" ${color === group.color ? 'selected' : ''}>${colorLabel(color)}</option>`).join('')}</select></label></div>
    <p class="dialog-error" role="alert" hidden></p>
    <div class="dialog-actions"><button type="button" class="ghost-action" data-cancel>${t('cancel')}</button><button type="submit" class="primary-action">${t('save')}</button></div>
  `;
  const close = mountDialog(backdrop, dialog);
  dialog.querySelectorAll('[data-cancel]').forEach((button) => button.addEventListener('click', close));
  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = new FormData(dialog);
    const name = String(form.get('name') ?? '').trim();
    const icon = String(form.get('icon') ?? '').trim().slice(0, 2);
    const error = dialog.querySelector<HTMLElement>('.dialog-error');
    if (!name || !icon) {
      if (error) { error.textContent = t('requiredFields'); error.hidden = false; }
      return;
    }
    state = upsertGroup(state, { ...group, name, description: String(form.get('description') ?? '').trim(), icon, color: groupColors.includes(form.get('color') as GroupColor) ? (form.get('color') as GroupColor) : group.color });
    close();
    void persistState().then(render);
  });
  (dialog.elements.namedItem('name') as HTMLInputElement | null)?.focus();
}

async function newDocument(content = ''): Promise<void> {
  setDocumentViewMode('flow');
  const result = await window.markdownMagic.createDraft();
  if (!result.ok || !result.tab) { setStatus(result.error ?? t('createFileFailed'), true); return; }
  state = { ...state, tabs: [...state.tabs, result.tab], activeTabId: result.tab.id };
  await persistState();
  render();
  await loadActiveTab();
  const session = sessions.get(result.tab.id);
  if (content && session?.editor) {
    await session.editor.setMarkdown(content);
    handleSessionChange(session, content);
  }
  await refreshDrafts();
  render();
  activeEditor?.focus?.();
}

function detachActiveSession(): void {
  const previous = [...sessions.values()].find((item) => item.editor === activeEditor);
  if (previous) {
    previous.scrollTop = elements?.editorHost.scrollTop ?? 0;
    previous.toolbar?.remove();
    previous.host.remove();
  }
  activeEditor = null;
  activeEditorPath = null;
  activeEditorMtimeMs = null;
}

async function loadActiveTab(): Promise<void> {
  const generation = ++loadGeneration;
  const activeTab = state.tabs.find((tab) => tab.id === state.activeTabId);
  if (temporaryPreview) { temporaryPreview = false; documentViewMode = 'flow'; applyDocumentView(false); }
  detachActiveSession();
  elements?.editorToolbarSlot.replaceChildren();
  elements?.editorHost.replaceChildren();
  renderAssistant();
  if (!elements) return;
  elements.emptyState.classList.remove('missing-document-state');
  if (!activeTab) { renderWelcome(); return; }
  elements.emptyState.hidden = true;
  let session = sessions.get(activeTab.id);
  if (!session) {
    const [result, recovered] = await Promise.all([
      window.markdownMagic.readFile(activeTab.path).catch((error: unknown) => ({ ok: false, error: errorMessage(error, t('fileLoadFailed')), file: undefined })),
      window.markdownMagic.readRecovery(activeTab.id),
    ]);
    if (generation !== loadGeneration) return;
    const recovery = recovered.recovery;
    if (!result.file && !recovery) {
      state = setTabMissing(state, activeTab.id, true);
      conflictedPaths.add(activeTab.path);
      renderMissingDocumentState(activeTab);
      setStatus(text('missingDocumentDescription', activeTab.title), true);
      renderConflictCenter();
      return;
    }
    const content = recovery?.content ?? result.file!.content;
    const host = document.createElement('div');
    host.className = 'document-session';
    session = { id: activeTab.id, path: activeTab.path, host, editor: null, toolbar: null,
      content, savedContent: result.file?.content ?? '', mtime: recovery?.baseMtimeMs ?? result.file?.mtimeMs ?? null,
      revision: Math.max(Date.now(), recovered.revision ?? 0, recovery?.revision ?? 0), recoveryFloor: recovered.revision ?? 0, savedRevision: recovery ? -1 : 0, scrollTop: 0, recovery: Promise.resolve(true), suppress: true };
    sessions.set(activeTab.id, session);
    if (recovery) {
      state = setTabDirty(state, activeTab.id, content !== result.file?.content);
      setStatus(t('recoveredDraft'));
    }
    if (!result.file || (recovery && recovery.baseMtimeMs !== result.file.mtimeMs)) conflictedPaths.add(activeTab.path);
    state = setTabMissing(state, activeTab.id, !result.file);
    const owner = session;
    host.addEventListener('document-editor-modechange', () => {
      owner.toolbar?.remove();
      owner.toolbar = host.querySelector('.milkdown-top-bar');
      if (state.activeTabId === owner.id) {
        elements?.editorToolbarSlot.replaceChildren();
        if (owner.toolbar) elements?.editorToolbarSlot.append(owner.toolbar);
        schedulePagePreview();
        updateHeader();
      }
    });
    elements.editorHost.append(host);
    try {
      owner.editor = await createDocumentEditor(host, content, (markdown) => handleSessionChange(owner, markdown), activeTab.path, activeTab.editorMode);
      owner.toolbar = host.querySelector('.milkdown-top-bar');
      owner.suppress = false;
    } catch (error) {
      sessions.delete(activeTab.id);
      setStatus(errorMessage(error, t('editorLoadFailed')), true);
      return;
    }
    if (generation !== loadGeneration) { host.remove(); return; }
  }
  activeEditor = session.editor;
  activeEditorPath = session.path;
  activeEditorMtimeMs = session.mtime;
  elements.editorHost.replaceChildren(session.host);
  if (session.toolbar) elements.editorToolbarSlot.append(session.toolbar);
  elements.editorHost.scrollTop = session.scrollTop;
  schedulePagePreview();
  updateHeader();
  await loadConversations(activeTab.path);
  renderAssistant();
}

function queueRecovery(session: DocumentSession): Promise<boolean> {
  if (session.revision <= session.recoveryFloor) session.revision = session.recoveryFloor + 1;
  const snapshot = { documentId: session.id, path: session.path, content: session.content, baseMtimeMs: session.mtime,
    revision: session.revision, updatedAt: Date.now() };
  session.recovery = session.recovery.catch(() => false).then(async () => {
    try {
      const result = await window.markdownMagic.writeRecovery(snapshot);
      if (!result.ok) setStatus(result.error ?? t('saveFailed'), true);
      return result.ok;
    } catch (error) { setStatus(errorMessage(error, t('saveFailed')), true); return false; }
  });
  return session.recovery;
}

function handleSessionChange(session: DocumentSession, markdown: string): void {
  if (session.suppress || markdown === session.content) return;
  if (capturedSelection?.tabId === session.id) {
    const moved = moveAnchor(session.content, markdown, capturedSelection.anchor);
    capturedSelection = moved.status === 'attached' ? { tabId: session.id, anchor: moved } : undefined;
  }
  for (const thread of conversationsByPath.get(session.path)?.threads ?? []) if (thread.anchor) thread.anchor = moveAnchor(session.content, markdown, thread.anchor);
  session.content = markdown;
  if (conversationsByPath.get(session.path)?.threads.length) void saveConversations(session.path);
  session.revision += 1;
  state = setTabDirty(state, session.id, markdown !== session.savedContent);
  void queueRecovery(session);
  window.clearTimeout(session.timer);
  session.timer = window.setTimeout(() => void saveSession(session, false), 800);
  renderTabs();
  updateHeader();
  schedulePagePreview();
  void persistState();
}

async function refreshDrafts(): Promise<void> {
  const result = await window.markdownMagic.listDrafts();
  if (result.ok) drafts = result.drafts ?? [];
  renderFileList();
}

function renderWelcome(): void {
  if (!elements) return;
  elements.emptyState.hidden = false;
  elements.emptyState.innerHTML = `<div class="welcome-copy"><span class="welcome-icon">${iconMarkup(fileTextIcon)}</span><h2>${t('welcomeTitle')}</h2><p>${t('welcomeDescription')}</p><div class="welcome-actions"><button class="primary-action" data-action="new-file">${iconMarkup(plusIcon)}${t('newFile')}<kbd>⌘N</kbd></button><button class="ghost-action" data-action="open-file">${t('openAnotherFile')}<kbd>⌘O</kbd></button></div><div class="welcome-recents">${recentDocumentsMarkup()}</div></div>`;
}

function renderMissingDocumentState(tab: EditorTab): void {
  if (!elements) return;
  elements.emptyState.classList.add('missing-document-state');
  elements.emptyState.innerHTML = `
    <span class="missing-document-icon" aria-hidden="true">${iconMarkup(conflictIcon)}</span>
    <h2>${t('missingDocumentTitle')}</h2>
    <p>${escapeHtml(text('missingDocumentDescription', tab.title))}</p>
    <div class="missing-document-actions">
      <button class="primary-action" type="button" data-action="open-file">${t('openAnotherFile')}</button>
      <button class="ghost-action" type="button" data-close-tab="${escapeHtml(tab.id)}">${t('closeMissingTab')}</button>
    </div>
  `;
  elements.emptyState.hidden = false;
}

async function handleMarkdownChange(markdown: string): Promise<void> {
  const session = state.activeTabId ? sessions.get(state.activeTabId) : undefined;
  if (session && !suppressEditorChange) handleSessionChange(session, markdown);
}

function queueSave(): void {
  const session = state.activeTabId ? sessions.get(state.activeTabId) : undefined;
  if (session) {
    session.content = session.editor?.getMarkdown() ?? session.content;
    window.clearTimeout(session.timer);
    session.timer = window.setTimeout(() => void saveSession(session, false), 800);
  }
}

const conversationsByPath = new Map<string, Conversations>();
const conversationLoads = new Map<string, Promise<void>>();
const conversationWrites = new Map<string, Promise<boolean>>();
const selectedConversation = new Map<string, string>();
const conversationErrors = new Set<string>();
function activeConversation(path: string): Conversation | undefined { return conversationsByPath.get(path)?.threads.find(t => t.id === selectedConversation.get(path)); }
function pendingAssistantProposal(path: string): PendingAssistantProposal | undefined {
  const thread = activeConversation(path);
  return thread?.pending ? { ...thread.pending, threadId: thread.id } : undefined;
}
function discardAssistantProposal(path: string): void {
  const thread = activeConversation(path);
  if (thread) { delete thread.pending; void saveConversations(path); }
}
function captureEditorSelection(): void {
  if (!elements?.editorHost.contains(document.activeElement)) return;
  const tabId = state.activeTabId;
  const anchor = activeEditor?.getSelection?.();
  const previous = capturedSelection?.anchor;
  capturedSelection = tabId && anchor ? { tabId, anchor } : undefined;
  if (assistantOpen && (previous?.from !== anchor?.from || previous?.to !== anchor?.to || previous?.quote !== anchor?.quote)) renderAssistant();
}
function selectedEditorPassage(): TextAnchor | undefined {
  const tab = state.tabs.find(t => t.id === state.activeTabId);
  const anchor = capturedSelection?.tabId === tab?.id ? capturedSelection?.anchor : undefined;
  const content = activeEditor?.getMarkdown();
  return anchor && content?.slice(anchor.from, anchor.to) === anchor.quote ? anchor : undefined;
}
function conversationForSelection(path: string, anchor?: TextAnchor): Conversation {
  const thread = activeConversation(path);
  if (anchor && (!thread?.anchor || thread.anchor.from !== anchor.from || thread.anchor.quote !== anchor.quote)) return newConversation(path, anchor);
  return thread ?? newConversation(path);
}
async function loadConversations(path: string): Promise<void> {
  if (conversationsByPath.has(path)) return;
  if (conversationLoads.has(path)) return conversationLoads.get(path);
  const load = (async () => {
    try {
      const result = await window.markdownMagic.readConversations(path);
      if (!result.ok || !result.data) throw new Error(result.error ?? t('conversationLoadFailed'));
      conversationsByPath.set(path, result.data); conversationErrors.delete(path);
      const content = sessions.get(state.tabs.find(t => t.path === path)?.id ?? '')?.content ?? '';
      for (const thread of result.data.threads) if (thread.anchor && (result.data.contentHash !== contentFingerprint(content) || content.slice(thread.anchor.from, thread.anchor.to) !== thread.anchor.quote)) thread.anchor = locateAnchor(content, thread.anchor);
      for (const thread of result.data.threads) if (thread.request?.status === 'running') thread.request.status = 'interrupted';
      const current = result.data.threads.find(t => t.id === result.data?.selectedThreadId) ?? result.data.threads.find(t => !t.resolved) ?? result.data.threads[0];
      if (current) { selectedConversation.set(path, current.id); assistantMessagesByPath.set(path, current.messages); }
    } catch (error) { conversationErrors.add(path); setStatus(errorMessage(error, t('conversationLoadFailed')), true); }
    renderAssistant();
  })();
  conversationLoads.set(path, load);
  try { await load; } finally { conversationLoads.delete(path); }
}
function saveConversations(path: string): Promise<boolean> {
  const data = conversationsByPath.get(path); if (!data) return Promise.resolve(!conversationErrors.has(path));
  const content = sessions.get(state.tabs.find(t => t.path === path)?.id ?? '')?.content;
  if (content !== undefined) data.contentHash = contentFingerprint(content);
  data.selectedThreadId = selectedConversation.get(path);
  const snapshot = JSON.parse(JSON.stringify(data)) as Conversations;
  const write = (conversationWrites.get(path) ?? Promise.resolve(true)).then(async () => {
    try {
      const result = await window.markdownMagic.writeConversations(path, snapshot);
      if (!result.ok) throw new Error(result.error ?? t('saveFailed'));
      conversationErrors.delete(path); return true;
    } catch (error) { conversationErrors.add(path); setStatus(errorMessage(error, t('saveFailed')), true); return false; }
  });
  conversationWrites.set(path, write); return write;
}
function newConversation(path: string, anchor?: TextAnchor): Conversation {
  const thread: Conversation = { id: crypto.randomUUID(), title: anchor ? anchor.quote.replace(/\s+/g, ' ').slice(0, 80) : t('documentConversation'), createdAt: new Date().toISOString(), resolved: false, messages: [], ...(anchor ? { anchor } : {}) };
  conversationsByPath.get(path)!.threads.unshift(thread); selectedConversation.set(path, thread.id);
  assistantMessagesByPath.set(path, thread.messages);
  capturedSelection = undefined;
  return thread;
}
async function discussSelection(): Promise<void> {
  const tab = state.tabs.find(t => t.id === state.activeTabId); const anchor = selectedEditorPassage() ?? activeEditor?.getSelection?.();
  if (!tab || !anchor) { setStatus(t('selectPassageFirst'), true); return; }
  await loadConversations(tab.path); if (!conversationsByPath.has(tab.path)) return;
  newConversation(tab.path, anchor); await saveConversations(tab.path);
  if (!assistantOpen) toggleAssistant(); else renderAssistant();
  elements?.assistantPrompt.focus();
}
async function addLocalNote(): Promise<void> {
  const tab = state.tabs.find(t => t.id === state.activeTabId); const text = elements?.assistantPrompt.value.trim();
  if (!tab || !text) return;
  await loadConversations(tab.path); if (!conversationsByPath.has(tab.path)) return;
  const thread = conversationForSelection(tab.path, selectedEditorPassage());
  thread.messages.push({ role: 'user', text }); assistantMessagesByPath.set(tab.path, thread.messages);
  if (elements) elements.assistantPrompt.value = '';
  await saveConversations(tab.path); renderAssistant();
}
function renderConversationControls(path: string, thread?: Conversation): string {
  const data = conversationsByPath.get(path);
  if (!data) return `<p class="assistant-message">${t(conversationErrors.has(path) ? 'conversationLoadFailed' : 'loading')}</p>`;
  return `<div class="conversation-tools"><label class="sr-only" for="conversation-select">${t('conversations')}</label><select id="conversation-select"><option value="">${t('newConversation')}</option>${data.threads.map(item => `<option value="${escapeHtml(item.id)}" ${item.id === thread?.id ? 'selected' : ''}>${item.resolved ? '✓ ' : ''}${escapeHtml(item.title)}</option>`).join('')}</select><button type="button" class="icon-action" data-review-new aria-label="${t('newConversation')}">${iconMarkup(plusIcon)}</button></div>
    <button type="button" class="ghost-action discuss-passage" data-action="discuss-selection">${t('discussSelection')}<kbd>⇧⌘K</kbd></button>
    ${thread ? `<div class="thread-heading"><input class="thread-title" aria-label="${t('conversationTitle')}" maxlength="160" value="${escapeHtml(thread.title)}"><button class="ghost-action compact-action" data-review-resolve>${t(thread.resolved ? 'reopenThread' : 'resolveThread')}</button></div>` : ''}
    ${thread?.anchor ? `<section class="passage-context"><small>${t(thread.anchor.status === 'attached' ? 'selectedPassage' : 'passageChanged')}</small><blockquote>${escapeHtml(thread.anchor.quote)}</blockquote>${thread.anchor.status !== 'attached' ? `<p>${t('reselectPassage')}</p>` : ''}</section>` : ''}`;
}
function bindConversationControls(path: string, thread?: Conversation): void {
  const body = elements?.assistantBody; if (!body) return;
  body.querySelector<HTMLSelectElement>('#conversation-select')?.addEventListener('change', (event) => {
    const id = (event.target as HTMLSelectElement).value;
    selectedConversation.set(path, id); assistantMessagesByPath.set(path, activeConversation(path)?.messages ?? []); void saveConversations(path); renderAssistant();
  });
  body.querySelector('[data-review-new]')?.addEventListener('click', () => { newConversation(path); void saveConversations(path); renderAssistant(); elements?.assistantPrompt.focus(); });
  body.querySelector('[data-review-resolve]')?.addEventListener('click', () => { if (thread) { thread.resolved = !thread.resolved; void saveConversations(path); renderAssistant(); } });
  body.querySelector<HTMLInputElement>('.thread-title')?.addEventListener('change', (event) => { if (thread) { thread.title = (event.target as HTMLInputElement).value.trim() || t('documentConversation'); void saveConversations(path); renderAssistant(); } });
}

function toggleAssistant(): void {
  if (!elements || !boundRoot) return;
  if (assistantOpen) {
    closeAssistant();
    return;
  }
  assistantReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  assistantOpen = true;
  boundRoot.classList.toggle('assistant-open', assistantOpen);
  elements.assistantPanel.classList.toggle('hidden', !assistantOpen);
  elements.assistantPanel.setAttribute('aria-hidden', String(!assistantOpen));
  document.querySelectorAll('[data-action="toggle-assistant"]').forEach((element) => {
    if (element instanceof HTMLElement) element.setAttribute('aria-expanded', String(assistantOpen));
  });
  document.querySelector('.workspace-assistant')?.classList.toggle('active', assistantOpen);
  const activePath = state.tabs.find(t => t.id === state.activeTabId)?.path;
  if (activePath) void loadConversations(activePath);
  void refreshAssistantProviderStatus();
  renderAssistant();
  elements.assistantPrompt.focus();
}

function closeAssistant(): void {
  if (!elements || !boundRoot || !assistantOpen) return;
  assistantOpen = false;
  boundRoot.classList.remove('assistant-open');
  elements.assistantPanel.classList.add('hidden');
  elements.assistantPanel.setAttribute('aria-hidden', 'true');
  document.querySelectorAll('[data-action="toggle-assistant"]').forEach((element) => {
    if (element instanceof HTMLElement) element.setAttribute('aria-expanded', 'false');
  });
  document.querySelector('.workspace-assistant')?.classList.remove('active');
  const returnFocus = assistantReturnFocus;
  assistantReturnFocus = null;
  if (returnFocus?.isConnected) returnFocus.focus();
}

function assistantModeLabel(mode: AssistantProposal['mode']): string {
  if (mode === 'summary') return t('assistantSummary');
  if (mode === 'table-of-contents') return t('assistantTableOfContents');
  if (mode === 'custom') return t('assistantCustom');
  return t('assistantNormalize');
}

async function refreshAssistantProviderStatus(forceRefresh = false): Promise<void> {
  const provider = assistantProvider;
  const request = ++assistantStatusRequest;
  assistantStatusChecking = true;
  if (assistantOpen) renderAssistant();
  try {
    const status = await window.markdownMagic.getAssistantStatus(forceRefresh, provider);
    if (request !== assistantStatusRequest) return;
    assistantProviderStatus = status;
    if (status.kind === 'offline' && !localStorage.getItem(assistantProviderKey)) {
      assistantProvider = 'local';
      assistantProviderStatus = { kind: 'local', connected: false, label: '', detail: '' };
    }
  } catch {
    if (request !== assistantStatusRequest) return;
    assistantProviderStatus = { kind: 'offline', connected: false, label: t('assistantProviderOffline'), detail: '' };
  }
  if (request !== assistantStatusRequest) return;
  assistantStatusChecking = false;
  if (assistantOpen) renderAssistant();
}

function assistantProviderLabel(provider: AssistantProvider): string {
  return provider === 'local' ? t('assistantProviderOffline') : provider === 'claude' ? 'Claude' : 'ChatGPT';
}

function assistantConnectionLabel(): string {
  if (assistantStatusChecking) return t('assistantChecking');
  if (assistantProviderStatus.enabled === false) return t('assistantDisconnected');
  if (assistantProvider === 'local') return t('assistantOfflineNotice');
  return assistantProviderStatus.connected ? t('assistantConnected') : t('assistantNotConnected');
}

function renderAssistantProvider(): string {
  return `<section class="assistant-provider" aria-label="${t('assistantChooseProvider')}">
    <div class="assistant-provider-row"><label for="assistant-provider">${t('assistantChooseProvider')}</label><select id="assistant-provider" ${assistantBusyPath ? 'disabled' : ''}>
      ${(['chatgpt', 'claude', 'local'] as const).map((provider) => `<option value="${provider}" ${assistantProvider === provider ? 'selected' : ''}>${assistantProviderLabel(provider)}</option>`).join('')}
    </select></div>
    <div class="assistant-connection"><span role="status">${assistantConnectionLabel()}</span>${assistantProvider !== 'local' ? `<button type="button" class="ghost-action compact-action" data-assistant-check ${assistantStatusChecking ? 'disabled' : ''}>${t('assistantProviderCheck')}</button>` : ''}</div>
    ${assistantProvider !== 'local' && !assistantStatusChecking && !assistantProviderStatus.connected ? `<div class="assistant-setup"><p>${assistantProviderStatus.enabled === false ? t('assistantDisconnectedHelp') : assistantProviderStatus.installed ? t('assistantLoginHelp') : t('assistantInstallHelp')}</p><button type="button" class="ghost-action compact-action" ${assistantProviderStatus.enabled === false ? 'data-assistant-connect' : 'data-assistant-setup'}>${assistantProviderStatus.enabled === false ? t('assistantConnect') : assistantProviderStatus.installed ? t('assistantLogin') : t('assistantInstall')}</button><small>${t('assistantSubscriptionHelp')}</small></div>` : ''}
    <button type="button" class="assistant-manage" data-assistant-manage>${t('assistantConnections')}</button>
  </section>`;
}

function renderAssistant(): void {
  if (!elements) return;
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  const undo = tab ? assistantUndoByPath.get(tab.path) : undefined;
  const pendingProposal = tab ? pendingAssistantProposal(tab.path) : undefined;
  const assistantProposal = pendingProposal?.proposal;
  const assistantProposalBase = pendingProposal?.base ?? '';
  const thread = tab ? activeConversation(tab.path) : undefined;
  const messages = tab ? assistantMessagesByPath.get(tab.path) ?? [] : [];
  const assistantBusy = thread?.request?.status === 'running';
  const diff = assistantProposal ? createLineDiff(assistantProposalBase, assistantProposal.markdown) : [];
  const truncated = false;
  const rows = diff.map((row) => `
    <div class="diff-line ${row.type}">
      <span aria-hidden="true">${row.type === 'added' ? '+' : row.type === 'removed' ? '−' : ''}</span>
      <code>${escapeHtml(row.text)}</code>
    </div>
  `).join('');

  let providerControls = elements.assistantPanel.querySelector<HTMLElement>('.assistant-provider-controls');
  if (!providerControls) {
    providerControls = document.createElement('div');
    providerControls.className = 'assistant-provider-controls';
    elements.assistantBody.before(providerControls);
  }
  providerControls.innerHTML = renderAssistantProvider();
  elements.assistantBody.innerHTML = `
    ${tab ? renderConversationControls(tab.path, thread) : ''}
    ${selectedEditorPassage() && !thread?.anchor ? `<section class="passage-context live-selection"><small>${t('selectedPassage')}</small><blockquote>${escapeHtml(selectedEditorPassage()!.quote)}</blockquote><p>${t('selectionNextRequest')}</p></section>` : ''}
    ${thread?.request?.status === 'interrupted' ? `<p class="assistant-message" role="status">${t('assistantInterrupted')}</p>` : ''}
    <p class="assistant-notice">${thread?.anchor && assistantProvider !== 'local' ? `${t('selectionScopeNotice')} ` : ''}${assistantProvider === 'local' ? t('assistantOfflineNotice') : t('assistantSendNotice')}</p>
    ${!tab ? `<p class="assistant-message">${t('assistantNoDocument')}</p>` : ''}
    ${tab && messages.length === 0 ? `<p class="assistant-message">${t('assistantWelcome')}</p>` : ''}
    ${messages.map((message) => `<div class="chat-message ${message.role}"><span>${message.role === 'user' ? t('assistantYou') : message.provider ? assistantProviderLabel(message.provider) : t('assistant')}</span><p>${escapeHtml(message.text).replace(/\n/g, '<br>')}</p></div>`).join('')}
    ${assistantBusy ? `<div class="chat-message assistant pending"><span>${t('assistant')}</span><p>${t('assistantBusy')}</p></div>` : ''}
    ${assistantProposal ? `
      <section class="proposal">
        <div><small>${t('assistantProposalTitle')}</small><strong>${escapeHtml(assistantProposal.summary)}</strong></div>
        <p class="mode-label">${text('assistantProposalMode', assistantModeLabel(assistantProposal.mode))} · ${assistantProviderLabel(assistantProposal.provider)}</p>
        <div class="diff-view">${rows || `<p class="assistant-message">${t('assistantNoChanges')}</p>`}</div>
        ${truncated ? `<p class="assistant-truncated">${t('assistantDiffTooLarge')}</p>` : ''}
        <div class="proposal-actions">
          <button class="primary-action compact-action" type="button" data-action="assistant-apply" ${assistantBusyPath ? 'disabled' : ''}>${t('assistantApply')}</button>
          <button class="ghost-action compact-action" type="button" data-action="assistant-copy">${t('assistantCopy')}</button>
          <button class="ghost-action compact-action" type="button" data-action="assistant-discard">${t('assistantDiscard')}</button>
        </div>
      </section>
    ` : ''}
  `;
  const heading = elements.assistantPanel.querySelector('header strong'); if (heading) heading.textContent = tab?.title ?? t('assistantActiveDocument');
  const quickCommands = elements.assistantPanel.querySelector<HTMLElement>('.quick-commands'); if (quickCommands) quickCommands.hidden = Boolean(thread?.anchor);
  if (tab) bindConversationControls(tab.path, thread);
  providerControls.querySelector<HTMLSelectElement>('#assistant-provider')?.addEventListener('change', (event) => {
    const value = (event.target as HTMLSelectElement).value;
    if (value !== 'chatgpt' && value !== 'claude' && value !== 'local') return;
    assistantProvider = value;
    localStorage.setItem(assistantProviderKey, value);
    assistantProviderStatus = { kind: value, connected: false, label: '', detail: '' };
    void refreshAssistantProviderStatus(true);
  });
  providerControls.querySelector('[data-assistant-check]')?.addEventListener('click', () => { void refreshAssistantProviderStatus(true); });
  providerControls.querySelector('[data-assistant-manage]')?.addEventListener('click', () => { void showSettings(); });
  providerControls.querySelector('[data-assistant-connect]')?.addEventListener('click', async () => {
    const result = await window.markdownMagic.setAssistantConnection(assistantProvider, true);
    if (!result.ok) { setStatus(result.error ?? t('saveFailed'), true); return; }
    await refreshAssistantProviderStatus(true);
  });
  providerControls.querySelector<HTMLButtonElement>('[data-assistant-setup]')?.addEventListener('click', async (event) => {
    (event.currentTarget as HTMLButtonElement).disabled = true;
    try {
      const result = await window.markdownMagic.setupAssistant(assistantProvider);
      setStatus(result.ok ? t('assistantSetupOpened') : result.error ?? t('assistantProposeFailed'), !result.ok);
    } catch { setStatus(t('assistantProposeFailed'), true); }
    renderAssistant();
  });
  elements.assistantActions.innerHTML = undo ? `<button class="ghost-action undo-action" type="button" data-action="assistant-undo"><span>${iconMarkup(undoIcon)}</span><span>${t('assistantUndo')}</span></button>` : '';
  const latestAssistantMessage = messages.findLast((message) => message.role === 'assistant');
  elements.assistantAnnouncement.textContent = assistantBusy ? t('assistantBusy') : latestAssistantMessage?.text ?? '';
  elements.assistantPanel.setAttribute('aria-busy', String(assistantBusy));
  elements.assistantRun.disabled = Boolean(assistantBusyPath) || !tab || (assistantProvider !== 'local' && assistantProviderStatus.enabled === false);
  elements.assistantPrompt.disabled = !tab;
  elements.assistantPanel.querySelectorAll<HTMLButtonElement>('[data-assistant-command]').forEach((button) => {
    button.disabled = Boolean(assistantBusyPath) || !tab;
  });
  requestAnimationFrame(() => { elements?.assistantBody.scrollTo({ top: elements.assistantBody.scrollHeight, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); });
}

async function runAssistantProposal(prompt: string): Promise<void> {
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  if (!tab || !activeEditor || activeEditorPath !== tab.path) {
    setStatus(t('assistantNoDocument'), true);
    return;
  }
  const request = prompt.trim();
  if (!request || assistantBusyPath) return;
  const requestProvider = assistantProvider;
  let requestPath = tab.path;
  const selection = selectedEditorPassage();
  const initialMarkdown = activeEditor.getMarkdown();
  assistantBusyPath = requestPath;
  await loadConversations(tab.path);
  if (!conversationsByPath.has(tab.path)) { assistantBusyPath = null; renderAssistant(); return; }
  const thread = conversationForSelection(tab.path, selection);
  if (thread.anchor && thread.anchor.status !== 'attached') { assistantBusyPath = null; setStatus(t('reselectPassage'), true); renderAssistant(); return; }
  const history = [...thread.messages];
  assistantMessagesByPath.set(tab.path, [...history, { role: 'user', text: request }]);
  thread.messages = assistantMessagesByPath.get(tab.path)!;
  if (!thread.anchor && thread.messages.length === 1) thread.title = request.slice(0, 80);
  thread.request = { provider: requestProvider, status: 'running', startedAt: new Date().toISOString() };
  if (!await saveConversations(tab.path)) { thread.request.status = 'interrupted'; assistantBusyPath = null; renderAssistant(); return; }
  if (elements) elements.assistantPrompt.value = '';
  renderAssistant();
  try {
    const documentMarkdown = sessions.get(tab.id)?.editor?.getMarkdown() ?? initialMarkdown;
    const targetAnchor = thread.anchor ? { ...thread.anchor } : undefined;
    const markdown = targetAnchor ? documentMarkdown.slice(targetAnchor.from, targetAnchor.to) : documentMarkdown;
    const result = await window.markdownMagic.proposeAssistant(request, markdown, targetAnchor ? `${tab.title} · ${t('selectedPassage')}` : tab.title, history, targetAnchor ? 'passage' : undefined, requestProvider);
    requestPath = [...conversationsByPath].find(([, data]) => data.threads.includes(thread))?.[0] ?? requestPath;
    if (!result.ok || !result.reply) {
      const error = result.error ?? t('assistantProposeFailed');
      thread.messages.push({ role: 'assistant', text: error, provider: requestProvider });
      if (selectedConversation.get(requestPath) === thread.id) assistantMessagesByPath.set(requestPath, thread.messages);
      if (state.tabs.find((item) => item.id === state.activeTabId)?.path === requestPath) setStatus(error, true);
      return;
    }
    thread.messages.push({ role: 'assistant', text: result.reply, provider: result.proposal?.provider ?? requestProvider });
    if (selectedConversation.get(requestPath) === thread.id) assistantMessagesByPath.set(requestPath, thread.messages);
    if (result.proposal) {
      thread.pending = { proposal: result.proposal, base: markdown, anchor: targetAnchor };
      if (state.tabs.find((item) => item.id === state.activeTabId)?.path === requestPath) setStatus(result.proposal.summary);
    }
  } catch (error) {
    const message = errorMessage(error, t('assistantProposeFailed'));
    thread.messages.push({ role: 'assistant', text: message, provider: requestProvider });
    if (selectedConversation.get(requestPath) === thread.id) assistantMessagesByPath.set(requestPath, thread.messages);
    if (state.tabs.find((item) => item.id === state.activeTabId)?.path === requestPath) setStatus(message, true);
  } finally {
    delete thread.request;
    requestPath = [...conversationsByPath].find(([, data]) => data.threads.includes(thread))?.[0] ?? requestPath;
    await saveConversations(requestPath);
    assistantBusyPath = null;
    renderAssistant();
  }
}

async function applyAssistantProposal(): Promise<void> {
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  const current = activeEditor?.getMarkdown() ?? '';
  const pendingProposal = tab ? pendingAssistantProposal(tab.path) : undefined;
  if (!tab || !activeEditor || activeEditorPath !== tab.path || !pendingProposal) return;
  const thread = activeConversation(tab.path);
  const target = pendingProposal.anchor && thread?.id === pendingProposal.threadId ? thread?.anchor : undefined;
  const scoped = target ? scopedReplacement(current, target, pendingProposal.proposal.markdown) : undefined;
  const next = scoped?.content ?? pendingProposal.proposal.markdown;
  if (pendingProposal.anchor ? (!scoped || target?.quote !== pendingProposal.base) : current !== pendingProposal.base) {
    setStatus(t('assistantStale'), true);
    return;
  }
  if (pendingProposal.anchor && activeEditor.canApplyMarkdown && !activeEditor.canApplyMarkdown(next)) { setStatus(t('invalidPassageMarkdown'), true); return; }
  suppressEditorChange = true;
  let checkpointId: string | undefined;
  try {
    const checkpoint = await window.markdownMagic.recordAssistantCheckpoint(tab.path, current, activeEditorMtimeMs ?? Date.now());
    if (!checkpoint.ok || !checkpoint.entryId) {
      setStatus(checkpoint.error ?? t('assistantCheckpointFailed'), true);
      return;
    }
    checkpointId = checkpoint.entryId;
    const session = sessions.get(tab.id);
    if (!session?.editor || session.content !== current) { setStatus(t('assistantStale'), true); return; }
    await session.editor.setMarkdown(next);
    handleSessionChange(session, next);
    if (scoped && thread) { thread.anchor = scoped.anchor; thread.messages.push({ role: 'assistant', text: t('passageApplied') }); await saveConversations(tab.path); }
    assistantUndoByPath.set(tab.path, { checkpointId, applied: contentFingerprint(next) });
    persistAssistantUndo();
  } finally {
    suppressEditorChange = false;
  }
  state = setTabDirty(state, tab.id, true);
  if (thread) { delete thread.pending; await saveConversations(tab.path); }
  persistState();
  renderTabs();
  updateHeader();
  renderAssistant();
  queueSave();
  setStatus(text('assistantApplied', locale === 'de' ? 'Cmd+Z' : 'Cmd+Z'));
}

async function undoAssistantChange(): Promise<void> {
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  const snapshot = tab ? assistantUndoByPath.get(tab.path) : undefined;
  const current = activeEditor?.getMarkdown() ?? '';
  if (!tab || !activeEditor || activeEditorPath !== tab.path || !snapshot) {
    setStatus(t('assistantUndoUnavailable'), true);
    return;
  }
  if (contentFingerprint(current) !== snapshot.applied && !window.confirm(text('assistantUndoConfirm', tab.title))) return;
  const restored = await window.markdownMagic.readHistory(tab.path, snapshot.checkpointId);
  if (!restored.ok || restored.content === undefined) {
    setStatus(restored.error ?? t('assistantUndoFailed'), true);
    return;
  }
  suppressEditorChange = true;
  try {
    const session = sessions.get(tab.id);
    if (!session?.editor) return;
    await session.editor.setMarkdown(restored.content);
    handleSessionChange(session, restored.content);
  } finally {
    suppressEditorChange = false;
  }
  assistantUndoByPath.delete(tab.path);
  persistAssistantUndo();
  discardAssistantProposal(tab.path);
  state = setTabDirty(state, tab.id, true);
  persistState();
  renderTabs();
  updateHeader();
  renderAssistant();
  queueSave();
  setStatus(t('assistantUndone'));
}

export function createLineDiff(before: string, after: string) { return compactDiff(diffLines(before, after)); }

async function saveActiveTab(explicit: boolean): Promise<void> {
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  if (!tab) return;
  if (explicit && (tab.draft || tab.missing)) { await saveDocumentAs('save'); return; }
  const session = sessions.get(tab.id);
  if (session) await saveSession(session, explicit);
}

async function saveSession(session: DocumentSession, explicit: boolean): Promise<boolean> {
  if (session.editor) handleSessionChange(session, session.editor.getMarkdown());
  if (session.relocating) { await queueRecovery(session); return false; }
  if (session.saving) { await session.saving; return saveSession(session, explicit); }
  if (session.content === session.savedContent && !conflictedPaths.has(session.path)) return true;
  const tab = state.tabs.find((item) => item.id === session.id);
  if (!tab) return true;
  const run = async (): Promise<boolean> => {
    if (!await queueRecovery(session)) return false;
    const content = session.content;
    const revision = session.revision;
    try {
      const disk = await window.markdownMagic.statFile(session.path);
      if (!disk.ok || disk.mtimeMs === undefined) {
        state = setTabMissing(state, session.id, true);
        conflictedPaths.add(session.path);
        setStatus(t('missingLocalCopy'), true);
        render();
        return false;
      }
      let expected = session.mtime ?? disk.mtimeMs;
      if (disk.mtimeMs !== expected || conflictedPaths.has(session.path)) {
        conflictedPaths.add(session.path);
        renderConflictCenter();
        if (!explicit) { setStatus(t('externalConflict'), true); return false; }
        const compared = await window.markdownMagic.readFile(session.path);
        if (!compared.file) { setStatus(t('conflictLoadFailed'), true); return false; }
        const accepted = await compareConflict(tab, content, compared.file.content);
        if (!accepted) return false;
        expected = compared.file.mtimeMs;
      }
      updateHeader();
      const result = await window.markdownMagic.writeFile(session.path, content, expected);
      if (!result.ok) {
        if (result.conflict) { conflictedPaths.add(session.path); renderConflictCenter(); renderTabs(); updateHeader(); }
        setStatus(result.conflict ? t('externalConflict') : result.error ?? t('saveFailed'), true); return false;
      }
      session.mtime = result.mtimeMs ?? expected;
      session.savedContent = content;
      session.savedRevision = revision;
      state = setTabDirty(state, session.id, session.revision !== revision);
      if (activeEditor === session.editor) activeEditorMtimeMs = session.mtime;
      conflictedPaths.delete(session.path);
      state = setTabMissing(state, session.id, false);
      await session.recovery;
      await window.markdownMagic.clearRecovery(session.id, revision);
      session.recoveryFloor = Math.max(session.recoveryFloor, revision);
      if (session.revision !== revision) await queueRecovery(session);
      await persistState();
      resolveStatus();
      renderTabs(); updateHeader(); renderConflictCenter();
      return true;
    } catch (error) { setStatus(errorMessage(error, t('saveFailed')), true); return false; }
  };
  session.saving = run();
  try { return await session.saving; } finally { session.saving = undefined; updateHeader(); }
}

async function flushAllSessions(): Promise<boolean> {
  let ok = true;
  for (const session of sessions.values()) {
    window.clearTimeout(session.timer);
    const saved = await saveSession(session, false);
    if (!saved && !await queueRecovery(session)) ok = false;
    if (!await session.recovery) ok = false;
  }
  for (const path of conversationsByPath.keys()) if (!await saveConversations(path)) ok = false;
  const persisted = await window.markdownMagic.saveWorkspace(state);
  return ok && persisted.ok;
}

async function checkExternalChange(): Promise<void> {
  if (!state.tabs.length) return;
  const result = await window.markdownMagic.statFiles(state.tabs.map((tab) => tab.path));
  if (!result.ok || !result.statuses) return;
  for (const tab of state.tabs) {
    const disk = result.statuses.find((item) => item.path === tab.path);
    if (!disk) continue;
    const session = sessions.get(tab.id);
    state = setTabMissing(state, tab.id, !disk.exists);
    if (!disk.exists || (session && !session.saving && disk.mtimeMs !== session.mtime)) {
      conflictedPaths.add(tab.path);
      if (session) void queueRecovery(session);
    }
  }
  renderTabs(); renderConflictCenter(); updateHeader();
}

function conflictedTabs(): WorkspaceState['tabs'] {
  return orderedTabs(state).filter((tab) => conflictedPaths.has(tab.path));
}

function renderConflictCenter(): void {
  if (!elements) return;
  const conflicts = conflictedTabs();
  elements.conflictCenterButton.classList.toggle('hidden', conflicts.length === 0);
  const badge = elements.conflictCenterButton.querySelector<HTMLElement>('.conflict-badge');
  if (badge) badge.textContent = String(conflicts.length);
  elements.conflictCenterButton.setAttribute('aria-label', text('conflictCount', conflicts.length));
  elements.conflictCenterButton.title = text('conflictCount', conflicts.length);
}

async function showConflictCenter(): Promise<void> {
  document.querySelector('#conflict-dialog')?.closest('.dialog-backdrop')?.remove();
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  const dialog = document.createElement('div');
  dialog.id = 'conflict-dialog';
  dialog.className = 'dialog conflict-dialog';
  dialog.setAttribute('role', 'alertdialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'conflict-title');
  dialog.innerHTML = `
    <div class="dialog-header"><h2 id="conflict-title">${t('conflictDialogTitle')}</h2><button type="button" class="icon-action" data-cancel aria-label="${t('closeDialog')}">${iconMarkup(closeIcon)}</button></div>
    <p class="settings-description">${t('conflictDialogDescription')}</p>
  `;
  const list = document.createElement('div');
  list.className = 'conflict-list';
  const conflicts = conflictedTabs();
  list.innerHTML = conflicts.length ? '' : `<p class="history-empty">${t('noConflicts')}</p>`;
  list.innerHTML += conflicts.map((tab) => `
    <div class="conflict-item ${tab.missing ? 'is-missing' : ''}">
      <div class="conflict-copy">
        <span class="conflict-state-icon" aria-hidden="true">${iconMarkup(conflictIcon)}</span>
        <span>
          <strong>${escapeHtml(tab.title)}</strong>
          <small>${tab.missing ? t('conflictMissing') : t('conflictExternal')}</small>
        </span>
      </div>
      <div class="conflict-actions">
        <button class="ghost-action" type="button" data-conflict-open="${escapeHtml(tab.id)}">${t('openConflict')}</button>
        ${tab.missing
          ? `<button class="ghost-action" type="button" data-conflict-close="${escapeHtml(tab.id)}">${t('closeMissingTab')}</button>`
          : `<button class="ghost-action danger-action" type="button" data-conflict-disk="${escapeHtml(tab.id)}">${t('loadDiskVersion')}</button>`}
      </div>
    </div>
  `).join('');
  const actions = document.createElement('div');
  actions.className = 'dialog-actions';
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'primary-action';
  closeButton.dataset.cancel = '';
  closeButton.textContent = t('close');
  actions.append(closeButton);
  dialog.append(list, actions);
  const close = mountDialog(backdrop, dialog);
  dialog.querySelectorAll('[data-cancel]').forEach((button) => button.addEventListener('click', close));
  list.querySelectorAll<HTMLButtonElement>('[data-conflict-open]').forEach((button) => button.addEventListener('click', () => {
    close();
    void activateTab(button.dataset.conflictOpen ?? '');
  }));
  list.querySelectorAll<HTMLButtonElement>('[data-conflict-close]').forEach((button) => button.addEventListener('click', () => {
    close();
    void closeDocument(button.dataset.conflictClose ?? '');
  }));
  list.querySelectorAll<HTMLButtonElement>('[data-conflict-disk]').forEach((button) => button.addEventListener('click', async () => {
    const tab = state.tabs.find((item) => item.id === button.dataset.conflictDisk);
    if (!tab || !window.confirm(text('discardConflictConfirm', tab.title))) return;
    if (await reloadSessionFromDisk(tab)) { close(); setStatus(t('reloadedFromDisk')); }
  }));
  closeButton.focus();
}

async function reloadSessionFromDisk(tab: EditorTab): Promise<boolean> {
  const session = sessions.get(tab.id);
  if (session) {
    if (session.saving) await session.saving;
    if (!await queueRecovery(session)) return false;
    const checkpoint = await window.markdownMagic.recordAssistantCheckpoint(tab.path, session.content, session.mtime ?? Date.now());
    if (!checkpoint.ok) { setStatus(checkpoint.error ?? t('saveFailed'), true); return false; }
  }
  const result = await window.markdownMagic.readFile(tab.path);
  if (!result.file) { setStatus(result.error ?? t('fileLoadFailed'), true); return false; }
  if (session?.editor) {
    session.suppress = true;
    try { await session.editor.setMarkdown(result.file.content); }
    finally { session.suppress = false; }
    session.content = result.file.content; session.savedContent = result.file.content; session.mtime = result.file.mtimeMs;
    session.revision += 1; session.savedRevision = session.revision;
    await window.markdownMagic.clearRecovery(session.id, session.revision);
    session.recoveryFloor = session.revision;
    if (activeEditor === session.editor) activeEditorMtimeMs = session.mtime;
  }
  state = setTabDirty(setTabMissing(state, tab.id, false), tab.id, false);
  conflictedPaths.delete(tab.path);
  await persistState(); resolveStatus(); render();
  if (!session && state.activeTabId === tab.id) await loadActiveTab();
  return true;
}

async function reloadActiveDocument(): Promise<void> {
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  if (!tab) return;
  if ((tab.dirty || conflictedPaths.has(tab.path)) && !window.confirm(text('reloadDirtyConfirm', tab.title))) return;
  if (await reloadSessionFromDisk(tab)) setStatus(t('reloadedFromDisk'));
}

async function persistState(): Promise<void> {
  try {
    const result = await window.markdownMagic.saveWorkspace(state);
    if (!result.ok) setStatus(result.error ?? t('workspaceSaveFailed'), true);
  } catch (error) {
    setStatus(errorMessage(error, t('workspaceSaveFailed')), true);
  }
}

function render(): void {
  renderGroups();
  renderTabs();
  renderFileList();
  updateFolderSwitcher();
  updateHeader();
  renderConflictCenter();
}

function renderGroups(): void {
  if (!elements) return;
  elements.groupRail.classList.toggle('hidden', state.groups.length === 0);
  elements.groupRail.innerHTML = [
    ...state.groups.map((group) => {
      const count = groupTabCount(state, group.id);
      return `<div class="group-chip color-${group.color} ${group.collapsed ? 'collapsed' : ''}" data-group-id="${escapeHtml(group.id)}" title="${t('workspaces')}">
        <button class="group-collapse" type="button" data-toggle-collapse data-group-id="${escapeHtml(group.id)}" aria-expanded="${!group.collapsed}" aria-label="${group.collapsed ? t('expandGroup') : t('collapseGroup')}" title="${group.collapsed ? t('expandGroup') : t('collapseGroup')}"><span aria-hidden="true">${escapeHtml(group.icon)}</span></button>
        <button class="group-main" type="button" data-edit-group data-chip-id="${escapeHtml(group.id)}" aria-label="${t('editGroupTitle')}: ${escapeHtml(group.name)}">
          <span class="group-text"><strong>${escapeHtml(group.name)}</strong>${group.description ? `<small>${escapeHtml(group.description)}</small>` : ''}</span>
        </button>
        <span class="group-count">${count}</span>
      </div>`;
    }),
    `<button class="group-chip new-group" data-action="new-group" data-testid="new-group-button" title="${t('newGroup')}"><span>${iconMarkup(plusIcon)}</span><span class="sr-only">${t('newGroup')}</span></button>`,
    '<span class="rail-drag-space" aria-hidden="true"></span>',
  ].join('');
}

function renderTabs(): void {
  if (!elements) return;
  elements.tabStrip.classList.toggle('hidden', state.tabs.length === 0);
  const visibleTabs = visibleTabsForState(state);
  elements.tabStrip.innerHTML = visibleTabs.length
    ? visibleTabs.map((tab) => {
        const group = state.groups.find((item) => item.id === tab.groupId);
        const conflicted = conflictedPaths.has(tab.path);
        const isActive = tab.id === state.activeTabId;
        const tabLabel = tab.draft ? sessions.get(tab.id)?.content.trim().split('\n')[0]?.replace(/^#+\s*/, '').slice(0, 70) || t('untitled') : tab.title;
        return `<div id="${escapeHtml(tabElementId(tab.id))}" class="tab ${isActive ? 'active' : ''} ${tab.missing ? 'missing' : ''} ${conflicted ? 'conflict' : ''} ${group ? `color-${group.color}` : ''}" data-tab-id="${escapeHtml(tab.id)}" role="tab" tabindex="${isActive ? '0' : '-1'}" aria-selected="${isActive}" aria-controls="document-panel" title="${escapeHtml(tab.path)}"><span class="color-dot ${group ? '' : 'neutral'}" aria-hidden="true"></span><span class="tab-title">${escapeHtml(tabLabel)}</span>${tab.dirty ? `<span class="dirty-dot" title="${t('unsaved')}" aria-label="${t('unsaved')}"></span>` : ''}<button class="tab-close" type="button" data-close-tab="${escapeHtml(tab.id)}" aria-label="${escapeHtml(tab.title)}">${iconMarkup(closeIcon)}</button></div>`;
      }).join('')
    : '';
}

async function handleTabDrop(sourceTabId: string, targetTabId: string, clientX: number): Promise<void> {
  const targetTab = state.tabs.find((tab) => tab.id === targetTabId);
  const targetGroup = state.groups.find((group) => group.id === targetTab?.groupId);
  const rect = document.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(targetTabId)}"]`)?.getBoundingClientRect();
  const relativePosition = rect ? (clientX - rect.left) / rect.width : 0.5;

  if (!rect || relativePosition < 0.26 || relativePosition > 0.74) {
    state = reorderTab(state, sourceTabId, targetTabId, relativePosition < 0.5 ? 'before' : 'after');
    await persistState();
    renderTabs();
    return;
  }
  if (targetGroup) await moveTab(sourceTabId, targetGroup.id);
  else await createGroupWithTabs([sourceTabId, targetTabId]);
}

function showTabMenu(tabId: string, x: number, y: number): void {
  closeTabMenu();
  const currentTab = state.tabs.find((item) => item.id === tabId);
  if (!currentTab) return;
  const group = state.groups.find((item) => item.id === currentTab.groupId);
  const menu = document.createElement('div');
  menu.id = 'tab-menu';
  menu.className = 'context-menu';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `
    <div class="context-label">${escapeHtml(currentTab.title)}</div>
    <button type="button" role="menuitem" data-menu-reveal>${t('revealDocument')}</button>
    <button type="button" role="menuitem" data-menu-copy-path>${t('copyFilePath')}</button>
    <hr />
    <div class="context-label">${t('workspaces')}</div>
    <button type="button" role="menuitem" data-move-group="">${t('unassigned')}</button>
    ${state.groups.map((item) => `<button type="button" role="menuitem" data-move-group="${escapeHtml(item.id)}"><span aria-hidden="true">${escapeHtml(item.icon)}</span>${escapeHtml(item.name)}</button>`).join('')}
    <hr />
    <button type="button" role="menuitem" data-menu-close-tab>${t('closeTab')}<small>⌘W</small></button>
    <button type="button" role="menuitem" data-menu-close-others ${state.tabs.length < 2 ? 'disabled' : ''}>${t('closeOtherTabs')}</button>
    <button type="button" role="menuitem" data-menu-close-others-group ${!group || groupTabCount(state, group.id) < 2 ? 'disabled' : ''}>${t('closeOtherTabsInGroup')}</button>
    <button type="button" role="menuitem" data-menu-close-group ${!group ? 'disabled' : ''}>${t('closeGroup')}<small>⇧⌘W</small></button>
    <hr />
    <button type="button" role="menuitem" data-menu-close>${t('close')}</button>
  `;
  positionMenu(menu, x, y);
  bindMoveGroupItems(menu, tabId, group?.id ?? null);
}

function showFileMenu(path: string, recent: boolean, x: number, y: number, trigger?: HTMLElement | null): void {
  closeTabMenu();
  const menu = document.createElement('div');
  menu.id = 'file-menu';
  menu.className = 'context-menu';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `
    <div class="context-label" title="${escapeHtml(path)}">${escapeHtml(folderName(path))}</div>
    <button type="button" role="menuitem" data-file-menu-action="open">${t('openDocumentItem')}</button>
    <button type="button" role="menuitem" data-file-menu-action="reveal">${t('revealDocument')}</button>
    <button type="button" role="menuitem" data-file-menu-action="copy-path">${t('copyFilePath')}</button>
    ${recent ? `<hr role="separator"><button type="button" role="menuitem" data-file-menu-action="remove">${t('removeRecent')}</button>` : ''}
  `;
  positionMenu(menu, x, y);
  menu.addEventListener('click', (event) => {
    const action = eventElement(event)?.closest<HTMLElement>('[data-file-menu-action]')?.dataset.fileMenuAction;
    if (!action) return;
    closeTabMenu();
    void (async () => {
      if (action === 'open') await (recent ? openRecentDocument(path) : openDocument(path));
      if (action === 'reveal') {
        const result = await window.markdownMagic.revealInFinder(path);
        if (!result.ok) setStatus(result.error ?? t('finderFailed'), true);
      }
      if (action === 'copy-path') { await navigator.clipboard.writeText(path); setStatus(t('pathCopied')); }
      if (action === 'remove') { forgetRecentDocument(path); renderRecentViews(); }
    })().catch((error: unknown) => setStatus(errorMessage(error, t('fileOpenFailed')), true));
  });
  const dismiss = (event: Event): void => { if (!menu.contains(event.target as Node)) closeTabMenu(); };
  const keydown = (event: KeyboardEvent): void => {
    if (moveMenuFocus(menu, event)) return;
    if (event.key === 'Escape') { closeTabMenu(); trigger?.focus(); }
  };
  document.addEventListener('pointerdown', dismiss);
  document.addEventListener('keydown', keydown);
  menuDismiss = () => { menu.remove(); document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', keydown); };
  menu.querySelector<HTMLButtonElement>('button')?.focus();
}

function showViewMenu(): void {
  const button = document.querySelector<HTMLButtonElement>('[data-action="view-menu"]');
  const rect = button?.getBoundingClientRect();
  if (!rect) return;
  closeTabMenu();
  closeViewMenu();
  const menu = document.createElement('div');
  menu.id = 'view-menu';
  menu.className = 'context-menu';
  menu.setAttribute('aria-labelledby', 'view-menu-button');
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `
    <div class="context-label">${t('viewMenu')}</div>
    <button type="button" role="menuitem" data-menu-view="flow" class="${documentViewMode === 'flow' ? 'active' : ''}">${t('editorView')}<small>⌥⌘1</small></button>
    <button type="button" role="menuitem" data-menu-view="pages" class="${documentViewMode === 'pages' ? 'active' : ''}">${t('pageView')}<small>⌥⌘2</small></button>
    <hr />
    <div class="menu-grid">
      <button type="button" role="menuitemradio" aria-checked="${pageColumns === 1}" class="${pageColumns === 1 ? 'active' : ''}" data-menu-columns="1">1</button>
      <button type="button" role="menuitemradio" aria-checked="${pageColumns === 2}" class="${pageColumns === 2 ? 'active' : ''}" data-menu-columns="2">2</button>
      <button type="button" role="menuitemradio" aria-checked="${pageColumns === 3}" class="${pageColumns === 3 ? 'active' : ''}" data-menu-columns="3">3</button>
    </div>
    <hr />
    <button type="button" role="menuitem" data-menu-zoom="out">${t('zoomOut')}<small>⌘−</small></button>
    <button type="button" role="menuitem" data-menu-zoom="in">${t('zoomIn')}<small>⌘+</small></button>
    <button type="button" role="menuitem" data-menu-zoom="reset">${t('zoomReset')}<small>⌘0</small></button>
    <hr />
    <button type="button" role="menuitem" data-menu-new-group>${t('newGroup')}<small>⇧⌘N</small></button>
  `;
  document.body.append(menu);
  positionMenu(menu, rect.left, rect.bottom + 6);
  button?.setAttribute('aria-expanded', 'true');
  menuDismiss = () => closeViewMenu();
  menu.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
  menu.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const modeTarget = target?.closest<HTMLElement>('[data-menu-view]');
    if (modeTarget?.dataset.menuView === 'flow' || modeTarget?.dataset.menuView === 'pages') {
      setDocumentViewMode(modeTarget.dataset.menuView);
      closeViewMenu();
      return;
    }
    const columns = target?.closest<HTMLElement>('[data-menu-columns]')?.dataset.menuColumns;
    if (columns) {
      setPageColumns(Number(columns));
      closeViewMenu();
      return;
    }
    const zoom = target?.closest<HTMLElement>('[data-menu-zoom]')?.dataset.menuZoom;
    if (zoom === 'in' || zoom === 'out' || zoom === 'reset') {
      changeZoom(zoom);
      closeViewMenu();
      return;
    }
    if (target?.closest('[data-menu-new-group]')) {
      closeViewMenu();
      void createGroup();
    }
  });
}

function closeViewMenu(): void {
  if (!document.querySelector('#view-menu')) return;
  document.querySelector('#view-menu')?.remove();
  menuDismiss = undefined;
  document.querySelector('[data-action="view-menu"]')?.setAttribute('aria-expanded', 'false');
}

function positionMenu(menu: HTMLElement, x: number, y: number): void {
  menu.style.visibility = 'hidden';
  document.body.append(menu);
  const maxX = Math.max(8, window.innerWidth - menu.offsetWidth - 8);
  const maxY = Math.max(8, window.innerHeight - menu.offsetHeight - 8);
  menu.style.left = `${Math.min(Math.max(8, x), maxX)}px`;
  menu.style.top = `${Math.min(Math.max(8, y), maxY)}px`;
  menu.style.visibility = '';
}

function moveMenuFocus(menu: HTMLElement, event: KeyboardEvent): boolean {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return false;
  const items = [...menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not([disabled])')];
  if (!items.length) return false;
  event.preventDefault();
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : current < 0 ? (event.key === 'ArrowUp' ? items.length - 1 : 0)
    : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
  return true;
}

async function createGroupWithTabs(tabIds: string[], description = t('perDrop')): Promise<void> {
  const id = `group-${state.groups.length + 1}-${Date.now()}`;
  const group: TabGroup = { id, name: `${locale === 'de' ? 'Gruppe' : 'Group'} ${state.groups.length + 1}`, description, icon: '◆', color: groupColors[state.groups.length % groupColors.length]!, collapsed: false };
  let nextState = upsertGroup(state, group);
  for (const tabId of tabIds) nextState = assignTabToGroup(nextState, tabId, id);
  state = nextState;
  await persistState();
  render();
  editGroup(group.id);
}

function bindMoveGroupItems(menu: HTMLElement, tabId: string, groupId: string | null): void {
  menu.querySelectorAll<HTMLButtonElement>('[data-move-group]').forEach((button) => button.addEventListener('click', () => {
    closeTabMenu();
    void moveTab(tabId, button.dataset.moveGroup || null);
  }));
  menu.querySelector('[data-menu-reveal]')?.addEventListener('click', async () => {
    closeTabMenu();
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab) return;
    const result = await window.markdownMagic.revealInFinder(tab.path);
    if (!result.ok) setStatus(result.error ?? t('finderFailed'), true);
  });
  menu.querySelector('[data-menu-copy-path]')?.addEventListener('click', async () => {
    closeTabMenu();
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab) return;
    try { await navigator.clipboard.writeText(tab.path); setStatus(t('pathCopied')); }
    catch (error) { setStatus(errorMessage(error, t('saveFailed')), true); }
  });
  menu.querySelector('[data-menu-close-tab]')?.addEventListener('click', () => {
    closeTabMenu();
    void closeDocument(tabId);
  });
  menu.querySelector('[data-menu-close-others]')?.addEventListener('click', () => {
    closeTabMenu();
    void closeOtherTabs(tabId);
  });
  menu.querySelector('[data-menu-close-others-group]')?.addEventListener('click', () => {
    closeTabMenu();
    void closeOtherTabsInGroup(tabId);
  });
  menu.querySelector('[data-menu-close-group]')?.addEventListener('click', () => {
    closeTabMenu();
    if (groupId) void closeGroupTabs(groupId);
  });
  menu.querySelector('[data-menu-close]')?.addEventListener('click', closeTabMenu);
  menu.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
  menuDismiss = closeTabMenu;
}

function closeTabMenu(): void {
  const dismiss = menuDismiss;
  menuDismiss = undefined;
  if (dismiss && dismiss !== closeTabMenu) dismiss();
  document.querySelectorAll('#tab-menu, #file-menu, .document-menu').forEach((menu) => menu.remove());
  elements?.documentTitle.setAttribute('aria-expanded', 'false');
}

function queueFileIndex(): void {
  window.clearTimeout(fileSearchTimer);
  if (!elements?.fileSearch.value.trim() || !state.rootPath || indexedRootPath === state.rootPath) return;
  fileSearchTimer = window.setTimeout(() => void ensureFileIndex(), 180);
}

async function ensureFileIndex(): Promise<void> {
  const rootPath = state.rootPath;
  if (!rootPath || indexedRootPath === rootPath || fileIndexLoading) return;
  const generation = ++fileIndexGeneration;
  fileIndexLoading = true;
  elements?.sidebarList.setAttribute('aria-busy', 'true');
  renderFileList();
  try {
    const result = await window.markdownMagic.listMarkdown(rootPath);
    if (generation !== fileIndexGeneration || state.rootPath !== rootPath) return;
    if (!result.ok || !result.files) {
      setStatus(result.error ?? t('fileOpenFailed'), true);
      return;
    }
    files = result.files;
    indexedRootPath = rootPath;
  } catch (error) {
    if (generation === fileIndexGeneration) setStatus(errorMessage(error, t('fileOpenFailed')), true);
  } finally {
    if (generation === fileIndexGeneration) {
      fileIndexLoading = false;
      elements?.sidebarList.setAttribute('aria-busy', 'false');
      renderFileList();
    }
  }
}

function renderFileList(): void {
  if (!elements) return;
  boundRoot?.querySelectorAll<HTMLElement>('[data-library-view]').forEach((button) => {
    button.classList.toggle('active', button.dataset.libraryView === libraryView);
    button.setAttribute('aria-current', button.dataset.libraryView === libraryView ? 'page' : 'false');
    const label = button.querySelector('span');
    if (label) label.textContent = t(button.dataset.libraryView as 'recent' | 'drafts' | 'favorites' | 'places');
  });
  const query = elements.fileSearch.value.trim().toLocaleLowerCase();
  let markup = '';
  if (libraryView === 'drafts') {
    markup = drafts.filter((tab) => `${tab.title} ${sessions.get(tab.id)?.content ?? ''}`.toLocaleLowerCase().includes(query)).map((tab) => {
      const session = sessions.get(tab.id);
      const content = session?.content ?? '';
      const saveLabel = session?.saving ? t('saving') : state.tabs.find((item) => item.id === tab.id)?.dirty ? t('unsaved') : t('savedDraft');
      const label = content.trim().split('\n')[0]?.replace(/^#+\s*/, '').slice(0, 70) || (tab.title && !/draft-|Untitled|Ohne Titel/i.test(tab.title) ? tab.title : t('untitled'));
      return `<button type="button" class="draft-item library-document" data-draft-path="${escapeHtml(tab.path)}">${iconMarkup(fileTextIcon)}<span>${escapeHtml(label)}<small>${saveLabel}</small></span></button>`;
    }).join('');
  } else if (libraryView === 'recent') {
    markup = recentDocumentsMarkup(query, true);
  } else if (libraryView === 'favorites') {
    markup = [...pinnedNavigationPaths].filter((path) => path.toLocaleLowerCase().includes(query)).map((path) => `<button class="library-document" data-open-path="${escapeHtml(path)}" title="${escapeHtml(path)}">${iconMarkup(pinIcon)}<span>${escapeHtml(folderName(path))}</span></button>`).join('');
  } else {
    const places = recentFolders.filter((folder) => !query || folder.name.toLocaleLowerCase().includes(query));
    markup = places.map((folder) => `<button class="library-document ${folder.path === state.rootPath ? 'active' : ''}" data-open-place="${escapeHtml(folder.path)}" title="${escapeHtml(folder.path)}">${iconMarkup(folderIcon)}<span>${escapeHtml(folder.name)}</span></button>`).join('');
    if (state.rootPath) {
      const tree = query ? filterFiles(files.length ? files : collectTreeFiles(fileTree), query).map((file) => fileRow(file, 0)).join('') : (fileTree?.children ?? []).map(visibleNode).filter((node): node is FileSystemNode => Boolean(node)).map((node) => renderTreeNode(node, 0)).join('');
      markup += `<div class="tree-heading">${escapeHtml(folderName(state.rootPath))}</div><div class="tree-root">${tree}</div>`;
      if (selectedFiles.size) markup = `<div class="selection-toolbar"><span>${text('selectedCount', selectedFiles.size)}</span><button class="ghost-action compact-action" data-action="group-selected" data-testid="group-selected-button">${t('groupSelected')}</button></div>` + markup;
    }
  }
  elements.sidebarList.innerHTML = markup || `<div class="file-empty">${t(libraryView === 'drafts' ? 'noDrafts' : libraryView === 'favorites' ? 'noFavorites' : libraryView === 'places' ? 'noPlaces' : 'noRecentDocuments')}</div>`;
}

async function openDraft(path: string): Promise<void> {
  const existing = state.tabs.find((tab) => tab.path === path);
  if (existing) { await activateTab(existing.id); return; }
  const draft = drafts.find((tab) => tab.path === path);
  if (!draft) return;
  state = { ...state, tabs: [...state.tabs, draft], activeTabId: draft.id };
  await persistState(); render(); await loadActiveTab(); render(); activeEditor?.focus?.();
}

function recentDocumentsMarkup(query = '', compact = false): string {
  const needle = query.trim().toLocaleLowerCase();
  const matches = !needle ? recentDocuments : recentDocuments.filter((item) => `${item.name} ${item.path}`.toLocaleLowerCase().includes(needle));
  if (!matches.length) return '';
  return `
    <div class="tree-heading recent-heading"><span>${t(compact ? 'recent' : 'recentDocuments')}</span><button type="button" data-clear-recents>${t('clearRecents')}</button></div>
    <div class="tree-root recent-root">
      ${matches.map((item) => `
        <div class="tree-row recent-row">
          <button class="row-main recent-item" type="button" data-open-recent="${escapeHtml(item.path)}" title="${escapeHtml(item.path)}">
            <span class="node-icon">${iconMarkup(historyIcon)}</span>
            <span class="recent-text"><span class="node-name">${escapeHtml(item.name)}</span><small class="recent-location">${escapeHtml(recentLocation(item.path))}</small></span>
          </button>
          <button class="row-remove" type="button" data-remove-recent="${escapeHtml(item.path)}" title="${t('removeRecent')}" aria-label="${t('removeRecent')}">${iconMarkup(closeIcon)}</button>
        </div>
      `).join('')}
    </div>
  `;
}

function recentLocation(path: string): string {
  const folders = path.slice(0, path.lastIndexOf('/')).split('/').filter(Boolean);
  return folders.slice(-2).join(' / ');
}

function visibleNode(node: FileSystemNode): FileSystemNode | null {
  if (pinnedNavigationPaths.has(node.path)) return null;
  if (node.kind === 'file') return node;
  return { ...node, children: (node.children ?? []).map(visibleNode).filter(Boolean) as FileSystemNode[] };
}

function renderTreeNode(node: FileSystemNode, depth: number): string {
  if (node.kind === 'directory') {
    const expanded = expandedDirectories.has(node.path);
    const children = expanded ? (node.children ?? []).map((child) => renderTreeNode(child, depth + 1)).join('') : '';
    return `
      <div class="tree-row directory ${expanded ? 'expanded' : ''}" style="--depth:${depth}">
        <button class="row-main" data-toggle-directory data-directory-path="${escapeHtml(node.path)}" aria-expanded="${expanded}">
          <span class="disclosure">${iconMarkup(expanded ? chevronDownIcon : chevronRightIcon)}</span>
          <span class="node-icon">${iconMarkup(expanded ? folderIcon : folderIcon)}</span>
          <span class="node-name">${escapeHtml(node.name)}</span>
        </button>
        <button class="row-pin" type="button" data-pin-path="${escapeHtml(node.path)}" data-pin-kind="directory" title="${pinTitle(node.path)}" aria-label="${pinTitle(node.path)}" aria-pressed="${pinnedNavigationPaths.has(node.path)}">${iconMarkup(pinnedNavigationPaths.has(node.path) ? pinOffIcon : pinIcon)}</button>
        ${children ? `<div class="tree-children">${children}</div>` : ''}
      </div>`;
  }
  const relativePath = state.rootPath ? node.path.replace(`${state.rootPath}${state.rootPath.endsWith('/') ? '' : '/'}`, '') : node.name;
  return fileRow({ ...node, relativePath, name: node.name, mtimeMs: node.mtimeMs ?? 0 }, depth);
}

function fileRow(file: FileEntry, depth: number): string {
  const selected = selectedFiles.has(file.path);
  return `
    <div class="tree-row file ${state.tabs.some((tab) => tab.path === file.path) ? 'open' : ''}" style="--depth:${depth}">
      <button class="selection-toggle ${selected ? 'selected' : ''}" data-select-path="${escapeHtml(file.path)}" aria-label="${t('groupSelected')}" aria-pressed="${selected}"><span>${selected ? iconMarkup(checkIcon) : ''}</span></button>
      <button class="row-main file-item" data-open-path="${escapeHtml(file.path)}" title="${escapeHtml(file.path)}">
        <span class="node-icon">${iconMarkup(fileTextIcon)}</span>
        <span class="node-name">${escapeHtml(file.name)}</span>
      </button>
      <button class="row-pin" type="button" data-pin-path="${escapeHtml(file.path)}" data-pin-kind="file" title="${pinTitle(file.path)}" aria-label="${pinTitle(file.path)}" aria-pressed="${pinnedNavigationPaths.has(file.path)}">${iconMarkup(pinnedNavigationPaths.has(file.path) ? pinOffIcon : pinIcon)}</button>
    </div>`;
}

async function loadFileTree(): Promise<void> {
  if (!state.rootPath) return;
  const result = await window.markdownMagic.readTree(state.rootPath);
  if (!result.ok || !result.tree) {
    setStatus(result.error ?? t('folderChooseFailed'), true);
    return;
  }
  fileTree = result.tree;
  if (!expandedDirectories.has(result.tree.path)) expandedDirectories.add(result.tree.path);
  pinnedNavigationPaths.forEach((path) => expandedDirectories.add(path));
  for (const directoryPath of [...expandedDirectories]) {
    if (directoryPath === result.tree.path || !findTreeNode(fileTree, directoryPath)) continue;
    await loadDirectoryChildren(directoryPath);
  }
  persistExpandedDirectories();
  renderFileList();
}

function collectTreeFiles(node: FileSystemNode | null): FileEntry[] {
  if (!node) return [];
  if (node.kind === 'file') {
    return [{ path: node.path, relativePath: node.name, name: node.name, mtimeMs: node.mtimeMs ?? 0 }];
  }
  return (node.children ?? []).flatMap(collectTreeFiles);
}

function findTreeNode(node: FileSystemNode | null, targetPath: string): FileSystemNode | null {
  if (!node) return null;
  if (node.path === targetPath) return node;
  for (const child of node.children ?? []) {
    const found = findTreeNode(child, targetPath);
    if (found) return found;
  }
  return null;
}

function replaceTreeNode(node: FileSystemNode, targetPath: string, replacement: FileSystemNode): FileSystemNode {
  if (node.path === targetPath) return replacement;
  if (!node.children?.length) return node;
  return { ...node, children: node.children.map((child) => replaceTreeNode(child, targetPath, replacement)) };
}

async function loadDirectoryChildren(directoryPath: string): Promise<void> {
  const result = await window.markdownMagic.readTree(directoryPath);
  if (!result.ok || !result.tree || !fileTree) {
    setStatus(result.error ?? t('folderChooseFailed'), true);
    return;
  }
  fileTree = replaceTreeNode(fileTree, directoryPath, result.tree);
}

async function resetNavigationView(rootPath: string | null, clearNavigationPreferences = false): Promise<void> {
  selectedFiles.clear();
  if (rootPath !== indexedRootPath) {
    indexedRootPath = null;
    fileIndexLoading = false;
    fileIndexGeneration += 1;
    window.clearTimeout(fileSearchTimer);
    fileSearchTimer = undefined;
  }
  if (clearNavigationPreferences) {
    expandedDirectories.clear();
    pinnedNavigationPaths.clear();
    persistExpandedDirectories();
    persistPinnedNavigation();
  }
  if (rootPath) {
    await loadFileTree();
    if (fileTree) expandedDirectories.add(fileTree.path);
  } else fileTree = null;
}

async function toggleDirectory(directoryPath: string): Promise<void> {
  if (expandedDirectories.delete(directoryPath)) {
    persistExpandedDirectories();
    renderFileList();
    return;
  }
  const node = findTreeNode(fileTree, directoryPath);
  expandedDirectories.add(directoryPath);
  if (node?.kind === 'directory' && !node.loaded) await loadDirectoryChildren(directoryPath);
  persistExpandedDirectories();
  renderFileList();
}

function persistExpandedDirectories(): void {
  window.localStorage.setItem('markdown-magic:expanded-directories', JSON.stringify([...expandedDirectories]));
}

function toggleFileSelection(path: string): void {
  if (!selectedFiles.delete(path)) selectedFiles.add(path);
  renderFileList();
}

function clearNavigationSelection(): void {
  selectedFiles.clear();
  renderFileList();
}

function pinTitle(path: string): string {
  return pinnedNavigationPaths.has(path) ? t('unpinItem') : t('pinItem');
}

function collectPinnedNodes(): FileSystemNode[] {
  const found = new Map<string, FileSystemNode>();
  const visit = (node: FileSystemNode): void => {
    if (pinnedNavigationPaths.has(node.path) && !found.has(node.path)) found.set(node.path, node);
    (node.children ?? []).forEach(visit);
  };
  if (fileTree) visit(fileTree);
  return [...found.values()];
}

function togglePinnedNavigationPath(path: string, isDirectory: boolean): void {
  if (!pinnedNavigationPaths.delete(path)) {
    pinnedNavigationPaths.add(path);
  if (isDirectory) {
    expandedDirectories.add(path);
    persistExpandedDirectories();
  }
  } else selectedFiles.delete(path);
  persistPinnedNavigation();
  renderFileList();
}

function persistPinnedNavigation(): void {
  window.localStorage.setItem('markdown-magic:pinned-navigation', JSON.stringify([...pinnedNavigationPaths]));
}

async function groupSelectedFiles(): Promise<void> {
  const paths = [...selectedFiles];
  if (paths.length < 2) return;
  let nextState = state;
  for (const path of paths) nextState = openFile(nextState, path);
  state = nextState;
  const tabIds = paths.map((path) => `tab-${encodeURIComponent(path)}`);
  await createGroupWithTabs(tabIds, t('perSelection'));
  render();
}

function updateHeader(): void {
  if (!elements) return;
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  const breadcrumb = elements.documentTitle.closest('.document-heading')?.querySelector<HTMLButtonElement>('.document-breadcrumb');
  elements.documentTitle.textContent = tab ? `${tab.draft ? t('untitled') : tab.title} ▾` : '';
  const session = tab ? sessions.get(tab.id) : undefined;
  const modeButton = boundRoot?.querySelector<HTMLButtonElement>('[data-action="toggle-editor-mode"]');
  if (modeButton) {
    const editor = session?.editor;
    modeButton.hidden = !tab || !editor || !isMarkdownDocument(tab.path);
    const action = editorModeAction(editor, tab?.path);
    const nextLabel = t(action);
    modeButton.textContent = nextLabel;
    modeButton.setAttribute('aria-label', nextLabel);
    modeButton.title = action === 'previewMarkdown' ? t('previewHelp') : nextLabel;
  }
  const label = tab ? tab.missing ? t('missingLocalCopy') : conflictedPaths.has(tab.path) ? t('externalConflict') : session?.saving ? t('saving') : tab.dirty ? t('unsaved') : tab.draft ? t('savedDraft') : t('savedFile') : '';
  const statusLabel = boundRoot?.querySelector('.document-save-state');
  if (statusLabel) statusLabel.textContent = label;
  const count = session?.content.trim().split(/\s+/u).filter(Boolean).length ?? 0;
  const wordCount = boundRoot?.querySelector('.word-count');
  if (wordCount) wordCount.textContent = text('wordCount', count);
  void window.markdownMagic.updateDocumentWindow(tab?.draft ? null : tab?.path ?? null, Boolean(tab?.dirty));
  const heading = elements.documentTitle.closest('.document-heading');
  const kicker = heading?.querySelector<HTMLElement>('.document-kicker');
  if (kicker) kicker.textContent = tab ? tab.draft ? t('drafts') : compactDocumentLocation(tab.path) : '';
  if (breadcrumb) breadcrumb.title = tab ? `${t('revealDocument')}\n${tab.path}` : t('revealDocument');
  const documentPanel = elements.editorHost.closest<HTMLElement>('.document-area');
  if (documentPanel) {
    if (tab) documentPanel.setAttribute('aria-labelledby', tabElementId(tab.id));
    else documentPanel.removeAttribute('aria-labelledby');
  }
  elements.emptyState.hidden = Boolean(tab);
  if (!tab) renderWelcome();
  boundRoot?.classList.toggle('no-document', !tab);
  elements.saveButton.disabled = !tab;
  elements.reloadButton.disabled = !tab;
  elements.historyButton.disabled = !tab;
}

function editorModeAction(editor?: DocumentEditor | null, path?: string): TranslationKey {
  if (documentViewMode === 'pages') return 'backToEditor';
  if (!editor?.isSource) return 'showSource';
  return shouldUseSourceEditor(editor.getMarkdown(), path) ? 'previewMarkdown' : 'showFormatted';
}

async function toggleActiveEditorMode(): Promise<void> {
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  const session = tab ? sessions.get(tab.id) : undefined;
  if (!tab || !session?.editor || !isMarkdownDocument(tab.path)) return;
  if (documentViewMode === 'pages') { setDocumentViewMode('flow'); return; }
  if (editorModeAction(session.editor, tab.path) === 'previewMarkdown') {
    setDocumentViewMode('pages', true);
    return;
  }
  const nextMode = session.editor.isSource ? 'visual' : 'source';
  if (!await session.editor.setMode?.(nextMode)) {
    setStatus(t('formattedUnavailable'), true);
    return;
  }
  state = { ...state, tabs: state.tabs.map((item) => item.id === tab.id ? { ...item, editorMode: nextMode } : item) };
  await persistState();
  updateHeader();
  session.editor.focus?.();
}

function compactDocumentLocation(path: string): string {
  const rootPrefix = state.rootPath ? `${state.rootPath.replace(/\/$/, '')}/` : '';
  const relative = rootPrefix && path.startsWith(rootPrefix) ? path.slice(rootPrefix.length) : path;
  const folders = relative.split('/').filter(Boolean).slice(0, -1);
  if (folders.length === 0) return state.rootPath ? t('currentFolder') : '';
  if (folders.length <= 2) return folders.join(' / ');
  return `${folders.slice(0, 2).join(' / ')} / …`;
}

function applyDocumentView(rerenderControls = true): void {
  if (!elements) return;
  boundRoot?.querySelector('.preview-label')?.classList.toggle('hidden', documentViewMode !== 'pages');
  elements.editorHost.classList.toggle('page-view', documentViewMode === 'pages');
  elements.editorHost.style.setProperty('--page-columns', String(pageColumns));
  elements.editorHost.dataset.pageColumns = String(pageColumns);
  elements.viewControls.querySelectorAll('[data-view-mode]').forEach((element) => {
    const active = element.getAttribute('data-view-mode') === documentViewMode;
    element.classList.toggle('active', active);
    element.setAttribute('aria-pressed', String(active));
  });
  elements.viewControls.querySelectorAll('[data-page-columns]').forEach((element) => {
    const active = Number(element.getAttribute('data-page-columns')) === pageColumns;
    element.classList.toggle('active', active);
    element.setAttribute('aria-pressed', String(active));
  });
  elements.viewControls.querySelector('.page-columns')?.classList.toggle('hidden', documentViewMode !== 'pages');
  elements.editorToolbarSlot.classList.toggle('preview-mode', documentViewMode === 'pages');
  schedulePagePreview();
  if (rerenderControls) render();
}

function renderPagePreview(): void {
  if (!elements) return;
  elements.editorHost.querySelector('.page-preview-grid')?.remove();
  if (documentViewMode !== 'pages') return;
  let source = elements.editorHost.querySelector<HTMLElement>('.document-editor .ProseMirror');
  if (!source && activeEditor?.isSource) {
    source = document.createElement('div');
    if (activeEditorPath && isMarkdownDocument(activeEditorPath)) {
      source.innerHTML = presentationHtml(markdownPreview(activeEditor.getMarkdown(), locale), activeEditorPath);
    } else {
      const pre = document.createElement('pre');
      pre.textContent = activeEditor.getMarkdown();
      source.append(pre);
    }
  }
  if (!source) return;

  const grid = document.createElement('div');
  grid.className = 'page-preview-grid';
  grid.dataset.pageColumns = String(pageColumns);
  grid.style.setProperty('--page-columns', String(pageColumns));
  grid.setAttribute('aria-label', text('pageColumnCount', pageColumns));
  elements.editorHost.append(grid);

  const createPage = (): HTMLElement => {
    const page = document.createElement('section');
    page.className = 'page-preview-sheet';
    const milkdown = document.createElement('div');
    milkdown.className = 'milkdown';
    const content = document.createElement('div');
    content.className = 'ProseMirror page-preview-content';
    milkdown.append(content);
    page.append(milkdown);
    grid.append(page);
    return content;
  };

  let pageContent = createPage();
  Array.from(source.children).forEach((node) => {
    if (pageContent.closest('.oversized')) pageContent = createPage();
    const clone = node.cloneNode(true);
    pageContent.append(clone);
    if (pageContent.scrollHeight > pageContent.clientHeight + 1 && pageContent.childElementCount > 1) {
      pageContent.removeChild(clone);
      pageContent = createPage();
      pageContent.append(clone);
    }
    // A table, code block or paragraph may be taller than a whole sheet.
    const content = pageContent;
    const fit = () => {
      if (content.scrollHeight > content.clientHeight + 1) content.closest('.page-preview-sheet')?.classList.add('oversized');
    };
    fit();
    if (clone instanceof Element) {
      for (const image of [clone, ...clone.querySelectorAll('img')]) {
        if (image instanceof HTMLImageElement && !image.complete) image.addEventListener('load', fit, { once: true });
      }
    }
  });
}

function schedulePagePreview(): void {
  if (pagePreviewFrame !== undefined) window.cancelAnimationFrame(pagePreviewFrame);
  pagePreviewFrame = window.requestAnimationFrame(() => {
    pagePreviewFrame = undefined;
    renderPagePreview();
  });
}

function setDocumentViewMode(mode: 'flow' | 'pages', temporary = false): void {
  const returning = documentViewMode === 'pages' && mode === 'flow';
  documentViewMode = mode;
  temporaryPreview = temporary;
  if (!temporary) window.localStorage.setItem('markdown-magic:view-mode', mode);
  if (mode === 'pages') boundRoot?.querySelector('.find-bar')?.remove();
  applyDocumentView();
  if (returning) activeEditor?.focus?.();
}

function setPageColumns(columns: number): void {
  pageColumns = [1, 2, 3].includes(columns) ? columns : 1;
  window.localStorage.setItem('markdown-magic:page-columns', String(pageColumns));
  applyDocumentView();
}

function readStoredZoomPercent(): number {
  return normalizeZoomPercent(Number(window.localStorage.getItem('markdown-magic:zoom-percent') ?? '100'));
}

function normalizeZoomPercent(value: number): number {
  return Math.min(300, Math.max(50, Number.isFinite(value) ? Math.round(value) : 100));
}

function parseZoomInput(raw: string): number | null {
  const normalized = raw.trim().replace('%', '').replace(',', '.');
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return normalizeZoomPercent(parsed <= 3 ? parsed * 100 : parsed);
}

function applyDocumentZoom(percent: number, persist = true): void {
  const safePercent = normalizeZoomPercent(percent);
  documentZoomPercent = safePercent;
  elements?.editorHost.style.setProperty('--document-scale', String(safePercent / 100));
  const input = document.querySelector<HTMLInputElement>('.zoom-input');
  if (input) input.value = `${safePercent}%`;
  if (persist) window.localStorage.setItem('markdown-magic:zoom-percent', String(safePercent));
  schedulePagePreview();
}

function changeZoom(direction: 'in' | 'out' | 'reset'): void {
  applyDocumentZoom(direction === 'reset' ? 100 : documentZoomPercent + (direction === 'in' ? 10 : -10));
}

function setStatus(message: string, isError = false): void {
  if (!elements || (statusError && !isError)) return;
  elements.statusMessage.textContent = message;
  elements.statusMessage.classList.toggle('is-error', isError);
  elements.status.classList.toggle('is-error', isError);
  elements.status.classList.add('is-visible');
  window.clearTimeout(statusDismissTimer);
  statusError = isError;
  if (!isError) statusDismissTimer = window.setTimeout(() => elements?.status.classList.remove('is-visible'), 2600);
}

function resolveStatus(): void {
  if (conflictedPaths.size) return;
  statusError = false;
  elements?.status.classList.remove('is-error', 'is-visible');
}

function destroyEditor(): void {
  detachActiveSession();
  for (const session of sessions.values()) {
    window.clearTimeout(session.timer);
    void session.editor?.destroy();
  }
  sessions.clear();
  elements?.editorHost.replaceChildren();
}

function mergeIncomingState(incoming: WorkspaceState): WorkspaceState {
  const next = normalizeState(incoming);
  const incomingByPath = new Map(next.tabs.map((tab) => [tab.path, tab]));
  const tabs = state.tabs.map((tab) => { incomingByPath.delete(tab.path); return tab; });
  tabs.push(...incomingByPath.values());
  const targetPath = next.tabs.find((tab) => tab.id === next.activeTabId)?.path;
  return { ...next, groups: [...state.groups, ...next.groups.filter((group) => !state.groups.some((old) => old.id === group.id))], tabs,
    activeTabId: tabs.find((tab) => tab.path === targetPath)?.id ?? state.activeTabId };
}

function suggestedDocumentName(content: string): string {
  const firstLine = content.split('\n').find((line) => line.trim()) ?? '';
  const title = firstLine.replace(/^#{1,6}\s+/, '').replace(/[\/\\:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 80);
  return title || t('untitled');
}

async function saveDocumentAs(operation: 'save' | 'move' | 'duplicate'): Promise<void> {
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  const session = tab ? sessions.get(tab.id) : undefined;
  if (!tab || !session) return;
  window.clearTimeout(session.timer);
  if (session.saving) await session.saving;
  if (session.editor) handleSessionChange(session, session.editor.getMarkdown());
  if (!await queueRecovery(session)) return;
  const content = session.content;
  const revision = session.revision;
  const oldPath = session.path;
  session.relocating = true;
  let result;
  try {
    if (!await saveConversations(oldPath)) return;
    result = await window.markdownMagic.saveDocumentAs({ tabId: tab.id, sourcePath: oldPath, content,
      suggestedName: tab.draft ? `${suggestedDocumentName(content)}.md` : tab.title, operation });
  } catch (error) { setStatus(errorMessage(error, t('saveFailed')), true); return; }
  finally { session.relocating = false; }
  if (result.canceled) return;
  if (!result.ok || !result.path) { setStatus(result.error ?? t('saveFailed'), true); return; }
  if (operation === 'duplicate') { await openDocument(result.path); return; }
  const path = result.path;
  session.path = path;
  session.mtime = result.mtimeMs ?? null;
  session.savedContent = result.content ?? content;
  session.savedRevision = revision;
  if (session.revision === revision && result.content !== undefined && result.content !== session.content) {
    session.suppress = true;
    try { await session.editor?.setMarkdown(result.content); session.content = result.content; }
    finally { session.suppress = false; }
  }
  await conversationWrites.get(oldPath);
  const sourceConversations = conversationsByPath.get(oldPath);
  if (sourceConversations) {
    const merged = await window.markdownMagic.readConversations(path);
    if (merged.ok && merged.data) {
      const live = new Map([...(conversationsByPath.get(path)?.threads ?? []), ...sourceConversations.threads].map(thread => [thread.id, thread]));
      const threads = merged.data.threads.map(thread => live.get(thread.id) ?? thread);
      const ids = new Set(threads.map(thread => thread.id));
      threads.push(...[...live.values()].filter(thread => !ids.has(thread.id)));
      conversationsByPath.set(path, { ...merged.data, threads }); conversationsByPath.delete(oldPath);
    } else { conversationErrors.add(path); setStatus(merged.error ?? t('conversationLoadFailed'), true); }
  }
  if (selectedConversation.has(oldPath)) { selectedConversation.set(path, selectedConversation.get(oldPath)!); selectedConversation.delete(oldPath); }
  session.editor?.setDocumentPath?.(path);
  state = { ...state, tabs: state.tabs.map((item) => item.id === tab.id ? { ...item, path, title: folderName(path), draft: false, missing: false, dirty: session.revision !== revision } : item) };
  if (activeEditor === session.editor) { activeEditorPath = path; activeEditorMtimeMs = session.mtime; }
  for (const map of [assistantUndoByPath, assistantMessagesByPath] as Map<string, unknown>[]) {
    if (map.has(oldPath)) { map.set(path, map.get(oldPath)); map.delete(oldPath); }
  }
  if (pinnedNavigationPaths.delete(oldPath)) { pinnedNavigationPaths.add(path); persistPinnedNavigation(); }
  conflictedPaths.delete(oldPath);
  forgetRecentDocument(oldPath);
  rememberRecentDocument(path);
  await session.recovery;
  await window.markdownMagic.clearRecovery(session.id, revision);
      session.recoveryFloor = Math.max(session.recoveryFloor, revision);
  if (session.revision !== revision) await queueRecovery(session);
  await persistState();
  await refreshDrafts();
  if (conversationsByPath.has(path)) await saveConversations(path);
  await loadFileTree();
  resolveStatus(); render();
}

function showDocumentMenu(): void {
  const title = elements?.documentTitle;
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  if (!title || !tab) return;
  closeTabMenu();
  title.setAttribute('aria-expanded', 'true');
  const menu = document.createElement('div');
  menu.className = 'context-menu document-menu';
  menu.setAttribute('role', 'menu');
  type MenuAction = [string, TranslationKey, string?];
  const groups: MenuAction[][] = [
    [['save', tab.draft ? 'nameAndSave' : 'save', '⌘S'], ['close-document', 'closeDocument', '⌘W']],
    tab.draft ? [] : [['save-as', 'saveAs'], ['rename-document', 'renameDocument'], ['move-document', 'moveDocument'], ['duplicate-document', 'duplicateDocument']],
    tab.draft ? [] : [
      ['favorite-document', pinnedNavigationPaths.has(tab.path) ? 'unpinItem' : 'pinItem'],
      ['reveal', 'revealDocument'], ['copy-file-path', 'copyFilePath'],
    ],
    [...(isMarkdownDocument(tab.path) ? [['toggle-editor-mode', editorModeAction(activeEditor, tab.path)] as MenuAction] : []), ['history', 'history'], ['reload', 'reload'], ['outline', 'outline']],
    [['copy-markdown', 'copyMarkdown'], ['copy-formatted', 'copyFormatted'], ['export-pdf', 'exportPDF'], ['print', 'printDocument']],
  ];
  menu.innerHTML = groups.filter((group) => group.length).map((group) => group.map(([action, label, shortcut]) => `<button type="button" role="menuitem" data-document-action="${action}">${t(label)}${shortcut ? `<small>${shortcut}</small>` : ''}</button>`).join('')).join('<hr role="separator">');
  document.body.append(menu);
  const rect = title.getBoundingClientRect();
  positionMenu(menu, rect.left, rect.bottom + 6);
  menu.addEventListener('click', (event) => {
    const action = eventElement(event)?.closest<HTMLElement>('[data-document-action]')?.dataset.documentAction;
    if (action) { closeTabMenu(); void runAction(action); }
  });
  const dismiss = (event: Event): void => { if (!menu.contains(event.target as Node) && !title.contains(event.target as Node)) closeTabMenu(); };
  const keydown = (event: KeyboardEvent): void => {
    if (moveMenuFocus(menu, event)) return;
    if (event.key === 'Escape') { closeTabMenu(); title.focus(); }
  };
  document.addEventListener('pointerdown', dismiss);
  document.addEventListener('keydown', keydown);
  menuDismiss = () => { menu.remove(); document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', keydown); };
  menu.querySelector<HTMLButtonElement>('button')?.focus();
}

function showFind(): void {
  if (documentViewMode === 'pages') setDocumentViewMode('flow');
  if (!activeEditor || !elements) return;
  let bar = boundRoot?.querySelector<HTMLElement>('.find-bar');
  if (!bar) {
    bar = document.createElement('div'); bar.className = 'find-bar'; bar.setAttribute('role', 'search');
    bar.innerHTML = `<input type="search" data-testid="find-input" aria-label="${t('findDocument')}" placeholder="${t('findDocument')}"><span class="find-count" role="status"></span><button class="icon-action" data-find-next aria-label="${t('findNext')}">↓</button><input data-testid="replace-input" aria-label="${t('replaceWith')}" placeholder="${t('replaceWith')}"><button class="ghost-action" data-action="replace-one">${t('replace')}</button><button class="ghost-action" data-action="replace-all">${t('replaceAll')}</button><button class="icon-action" data-find-close aria-label="${t('close')}">${iconMarkup(closeIcon)}</button>`;
    elements.editorHost.parentElement?.insertBefore(bar, elements.editorHost);
    bar.querySelector('[data-find-close]')?.addEventListener('click', () => { bar?.remove(); activeEditor?.focus?.(); });
    bar.querySelector('[data-find-next]')?.addEventListener('click', () => findNext());
    bar.querySelector('input')?.addEventListener('input', () => { findNext(); bar?.querySelector<HTMLInputElement>('input')?.focus(); });
    bar.addEventListener('keydown', (event) => { if (event.key === 'Escape') { bar?.remove(); activeEditor?.focus?.(); } if (event.key === 'Enter') { event.preventDefault(); findNext(event.shiftKey); } });
  }
  bar.querySelector<HTMLInputElement>('[data-testid="find-input"]')?.focus();
}

function findNext(backwards = false): void {
  const input = boundRoot?.querySelector<HTMLInputElement>('[data-testid="find-input"]');
  if (!input) { showFind(); return; }
  const result = activeEditor?.find?.(input.value, backwards);
  const counter = boundRoot?.querySelector('.find-count');
  if (counter) counter.textContent = result ? `${result.index} / ${result.count}` : '0 / 0';
}

function replaceFound(all: boolean): void {
  const query = boundRoot?.querySelector<HTMLInputElement>('[data-testid="find-input"]')?.value ?? '';
  const replacement = boundRoot?.querySelector<HTMLInputElement>('[data-testid="replace-input"]')?.value ?? '';
  if (!query) return;
  activeEditor?.replace?.(query, replacement, all);
  findNext();
}

function showOutline(): void {
  if (!elements) return;
  const existing = boundRoot?.querySelector('.outline-panel');
  if (existing) { existing.remove(); return; }
  const panel = document.createElement('nav'); panel.className = 'outline-panel'; panel.setAttribute('aria-label', t('outline'));
  const headings = activeEditor?.getHeadings?.() ?? [];
  panel.innerHTML = `<div class="outline-heading"><strong>${t('outline')}</strong><button class="icon-action" aria-label="${t('close')}">${iconMarkup(closeIcon)}</button></div>` + (headings.length ? headings.map((heading, index) => `<button class="outline-item" data-heading-index="${index}" style="--heading-level:${heading.level}">${escapeHtml(heading.text)}</button>`).join('') : `<p>${t('noHeadings')}</p>`);
  panel.querySelector('.icon-action')?.addEventListener('click', () => panel.remove());
  panel.addEventListener('click', (event) => { const index = eventElement(event)?.closest<HTMLElement>('[data-heading-index]')?.dataset.headingIndex; if (index !== undefined) activeEditor?.jumpToHeading?.(Number(index)); });
  elements.editorHost.parentElement?.append(panel);
}

async function insertImage(sourcePath?: string): Promise<void> {
  if (documentViewMode === 'pages') setDocumentViewMode('flow');
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  if (!tab) return;
  const session = sessions.get(tab.id);
  const result = await window.markdownMagic.importImage(tab.path, sourcePath);
  if (!result.ok) { if (result.error) setStatus(result.error, true); return; }
  if (result.markdown) session?.editor?.insertText?.(result.markdown);
}

async function insertImageFile(file: File): Promise<void> {
  const path = window.markdownMagic.getPathForFile?.(file) ?? '';
  await insertImage(path || 'clipboard');
}

async function printDocument(pdf: boolean): Promise<void> {
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  if (!tab || !activeEditor || activeEditorPath !== tab.path) return;
  const html = documentViewMode === 'pages' && activeEditor.isSource && isMarkdownDocument(tab.path)
    ? markdownPreview(activeEditor.getMarkdown(), locale)
    : activeEditor.getHTML?.() ?? `<pre>${escapeHtml(activeEditor.getMarkdown())}</pre>`;
  const result = await window.markdownMagic.printDocument(presentationHtml(html, tab.path), tab.title, pdf);
  if (!result.ok) setStatus(result.error ?? t('exportFailed'), true);
}

function compareConflict(tab: EditorTab, local: string, disk: string): Promise<boolean> {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div'); backdrop.className = 'dialog-backdrop';
    const dialog = document.createElement('div'); dialog.className = 'dialog comparison-dialog'; dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-label', t('compareConflict'));
    dialog.innerHTML = `<h2>${t('compareConflict')}</h2><p>${escapeHtml(tab.title)}</p><div class="comparison-columns"><section><h3>${t('localVersion')}</h3><pre>${escapeHtml(local)}</pre></section><section><h3>${t('diskVersion')}</h3><pre>${escapeHtml(disk)}</pre></section></div><div class="dialog-actions"><button class="ghost-action" data-compare-cancel>${t('cancel')}</button><button class="primary-action" data-overwrite-confirm>${t('overwriteCompared')}</button></div>`;
    const close = mountDialog(backdrop, dialog, { dismissible: false });
    const cancel = (): void => { close(); resolve(false); };
    const cancelButton = dialog.querySelector<HTMLButtonElement>('[data-compare-cancel]');
    cancelButton?.addEventListener('click', cancel);
    dialog.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); } });
    dialog.querySelector('[data-overwrite-confirm]')?.addEventListener('click', () => { close(); resolve(true); });
    cancelButton?.focus();
  });
}

async function runAction(action: string): Promise<void> {
  try { await performAction(action); }
  catch (error) { setStatus(errorMessage(error, t('saveFailed')), true); }
}

async function performAction(action: string): Promise<void> {
  if (action === 'document-menu') {
    if (document.querySelector('.document-menu')) closeTabMenu();
    else showDocumentMenu();
  }
  if (action === 'save-as' || action === 'rename-document') await saveDocumentAs(action === 'rename-document' ? 'move' : 'save');
  if (action === 'move-document') await saveDocumentAs('move');
  if (action === 'duplicate-document') await saveDocumentAs('duplicate');
  if (action === 'open-file') await chooseDocument();
  if (action === 'find') showFind();
  if (action === 'find-next') findNext();
  if (action === 'replace-one' || action === 'replace-all') replaceFound(action === 'replace-all');
  if (action === 'outline') showOutline();
  if (action === 'copy-markdown' && activeEditor) { await navigator.clipboard.writeText(activeEditor.getMarkdown()); setStatus(t('copied')); }
  if (action === 'copy-file-path') {
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    if (tab) { await navigator.clipboard.writeText(tab.path); setStatus(t('pathCopied')); }
  }
  if (action === 'toggle-editor-mode') await toggleActiveEditorMode();
  if (action === 'copy-formatted' && activeEditor) {
    const html = activeEditor.isSource && activeEditorPath && isMarkdownDocument(activeEditorPath)
      ? markdownPreview(activeEditor.getMarkdown(), locale)
      : activeEditor.getHTML?.() ?? `<pre>${escapeHtml(activeEditor.getMarkdown())}</pre>`;
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([activeEditor.getMarkdown()], { type: 'text/plain' }) })]);
    setStatus(t('copied'));
  }
  if (action === 'insert-image') await insertImage();
  if (action === 'print' || action === 'export-pdf') await printDocument(action === 'export-pdf');
  if (action === 'favorite-document') { const tab = state.tabs.find((item) => item.id === state.activeTabId); if (tab) togglePinnedNavigationPath(tab.path, false); }
  if (action === 'close-document' && state.activeTabId) await closeDocument(state.activeTabId);
  if (action === 'toggle-language') setLocale(locale === 'de' ? 'en' : 'de');
  if (action === 'cycle-theme') cycleTheme();
  if (action === 'choose-folder') await chooseFolder();
  if (action === 'toggle-sidebar') toggleSidebar();
  if (action === 'view-menu') showViewMenu();
  if (action === 'manage-folders') showFolderManager();
  if (action === 'settings') showSettings();
  if (action === 'clear-selection') clearNavigationSelection();
  if (action === 'reset-navigation') void resetNavigationView(state.rootPath, true);
  if (action === 'group-selected') await groupSelectedFiles();
  if (action === 'save') await saveActiveTab(true);
  if (action === 'reload') await reloadActiveDocument();
  if (action === 'discuss-selection') await discussSelection();
  if (action === 'assistant-note') await addLocalNote();
  if (action === 'history') await showHistory();
  if (action === 'conflict-center') await showConflictCenter();
  if (action === 'toggle-assistant') toggleAssistant();
  if (action === 'assistant-apply') await applyAssistantProposal();
  if (action === 'assistant-undo') await undoAssistantChange();
  const activeTab = state.tabs.find((item) => item.id === state.activeTabId);
  const activeProposal = activeTab ? pendingAssistantProposal(activeTab.path)?.proposal : undefined;
  if (action === 'assistant-copy' && activeProposal) {
    await navigator.clipboard.writeText(activeProposal.markdown);
    setStatus(t('assistantCopied'));
  }
  if (action === 'assistant-discard') {
    if (activeTab) discardAssistantProposal(activeTab.path);
    renderAssistant();
    setStatus(t('assistantDiscarded'));
  }
  if (action === 'assistant-clear') {
    if (activeTab) {
      await loadConversations(activeTab.path);
      if (conversationsByPath.has(activeTab.path)) { newConversation(activeTab.path); await saveConversations(activeTab.path); }
    }
    renderAssistant();
  }
  if (action === 'new-group') await createGroup();
  if (action === 'reveal') {
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    if (!tab) return;
    const result = await window.markdownMagic.revealInFinder(tab.path);
    if (!result.ok) setStatus(result.error ?? t('finderFailed'), true);
  }
  if (action === 'reveal-folder') {
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    if (!tab) return;
    const directoryPath = tab.path.slice(0, Math.max(0, tab.path.lastIndexOf('/')));
    const targetDirectory = directoryPath || '/';
    const result = await window.markdownMagic.revealInFinder(targetDirectory);
    if (!result.ok) setStatus(result.error ?? t('finderFailed'), true);
  }
  if (action === 'new-file') {
    await newDocument();
  }
}

async function openEmojiPanel(): Promise<void> {
  try {
    const result = await window.markdownMagic.showEmojiPanel();
    if (!result.ok) setStatus(result.error ?? t('emojiPanelFailed'), true);
  } catch (error) {
    setStatus(errorMessage(error, t('emojiPanelFailed')), true);
  }
}

export function filterFiles(entries: FileEntry[], search: string): FileEntry[] {
  const needle = search.trim().toLocaleLowerCase();
  return entries.filter((file) => file.relativePath.toLocaleLowerCase().includes(needle));
}

export function visibleTabsForState(workspace: WorkspaceState): WorkspaceState['tabs'] {
  return orderedTabs(workspace).filter((tab) => !tab.groupId || !workspace.groups.find((group) => group.id === tab.groupId)?.collapsed);
}

export function groupTabCount(workspace: WorkspaceState, groupId: string | null): number {
  return workspace.tabs.filter((tab) => tab.groupId === groupId).length;
}

function restoreSidebar(root: HTMLElement): void {
  const storedWidth = Number(window.localStorage.getItem('markdown-magic:sidebar-width') ?? '230');
  root.style.setProperty('--sidebar-width', `${Math.min(520, Math.max(210, Number.isFinite(storedWidth) ? storedWidth : 230))}px`);
  if (window.localStorage.getItem('markdown-magic:sidebar-collapsed') === '1') root.classList.add('sidebar-collapsed');
  updateSidebarToggle(root);
}

function toggleSidebar(): void {
  const root = boundRoot;
  if (!root) return;
  const collapsed = root.classList.toggle('sidebar-collapsed');
  window.localStorage.setItem('markdown-magic:sidebar-collapsed', collapsed ? '1' : '0');
  updateSidebarToggle(root);
}

function updateSidebarToggle(root: HTMLElement): void {
  const button = root.querySelector<HTMLButtonElement>('[data-action="toggle-sidebar"]');
  if (!button) return;
  button.setAttribute('aria-expanded', String(!root.classList.contains('sidebar-collapsed')));
}

function bindSidebarResizer(root: HTMLElement, listenerOptions: AddEventListenerOptions): void {
  const resizer = root.querySelector<HTMLElement>('.sidebar-resizer');
  if (!resizer) return;
  let resizing = false;

  const stopResizing = (): void => {
    if (!resizing) return;
    resizing = false;
    document.body.classList.remove('is-resizing-sidebar');
    const storedWidth = Number(root.style.getPropertyValue('--sidebar-width').replace('px', ''));
    if (Number.isFinite(storedWidth)) window.localStorage.setItem('markdown-magic:sidebar-width', String(storedWidth));
  };

  const updateSidebarWidth = (event: PointerEvent): void => {
    if (!resizing) return;
    const width = Math.min(520, Math.max(210, event.clientX));
    root.style.setProperty('--sidebar-width', `${width}px`);
  };

  resizer.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || root.classList.contains('sidebar-collapsed')) return;
    event.preventDefault();
    resizing = true;
    resizer.setPointerCapture(event.pointerId);
    document.body.classList.add('is-resizing-sidebar');
    updateSidebarWidth(event);
  }, listenerOptions);
  resizer.addEventListener('pointermove', updateSidebarWidth, listenerOptions);
  resizer.addEventListener('pointerup', stopResizing, listenerOptions);
  resizer.addEventListener('pointercancel', stopResizing, listenerOptions);
  window.addEventListener('pointermove', updateSidebarWidth, listenerOptions);
  window.addEventListener('pointerup', stopResizing, listenerOptions);
  window.addEventListener('pointercancel', stopResizing, listenerOptions);
  resizer.addEventListener('dblclick', () => {
    root.style.setProperty('--sidebar-width', '230px');
    window.localStorage.setItem('markdown-magic:sidebar-width', '230px');
  }, listenerOptions);
  resizer.addEventListener('keydown', (event) => {
    const current = Number(window.localStorage.getItem('markdown-magic:sidebar-width') ?? '230');
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Enter') return;
    event.preventDefault();
    const next = event.key === 'Enter' ? 230 : Math.min(520, Math.max(210, current + (event.key === 'ArrowLeft' ? -16 : 16)));
    root.style.setProperty('--sidebar-width', `${next}px`);
    window.localStorage.setItem('markdown-magic:sidebar-width', String(next));
  }, listenerOptions);
}

async function showHistory(): Promise<void> {
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  if (!tab) return;
  document.querySelector('#history-dialog')?.closest('.dialog-backdrop')?.remove();
  const backdrop = document.createElement('div'); backdrop.className = 'dialog-backdrop';
  const dialog = document.createElement('div'); dialog.id = 'history-dialog'; dialog.className = 'dialog history-dialog';
  dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'history-title');
  dialog.innerHTML = `<div class="dialog-header"><h2 id="history-title">${t('historyTitle')}</h2><button class="icon-action" data-cancel aria-label="${t('close')}">${iconMarkup(closeIcon)}</button></div><p>${t('historyDescription')}</p><form class="version-form"><label class="sr-only" for="version-name">${t('versionName')}</label><input id="version-name" maxlength="160" required placeholder="${t('versionName')}"><button class="primary-action compact-action" type="submit">${t('captureVersion')}</button></form><div class="history-list">${t('loading')}</div><section class="history-comparison" hidden><h3>${t('comparedToCurrent')}</h3><div class="version-diff diff-view"></div><details><summary>${t('showSource')}</summary><pre class="history-preview"></pre></details></section><div class="dialog-actions history-preview-actions" hidden><button class="ghost-action" data-history-copy>${t('openAsCopy')}</button><button class="primary-action" data-history-restore>${t('restoreVersion')}</button></div>`;
  const close = mountDialog(backdrop, dialog);
  dialog.querySelector('[data-cancel]')?.addEventListener('click', close);
  dialog.querySelector('.version-form')?.addEventListener('submit', async (event) => {
    event.preventDefault(); const input = dialog.querySelector<HTMLInputElement>('#version-name')!;
    const button = dialog.querySelector<HTMLButtonElement>('.version-form button')!; button.disabled = true;
    const result = await window.markdownMagic.recordVersion(tab.path, sessions.get(tab.id)?.editor?.getMarkdown() ?? '', input.value.trim());
    if (!result.ok) { button.disabled = false; setStatus(result.error ?? t('saveFailed'), true); return; }
    close(); await showHistory();
  });
  const result = await window.markdownMagic.listHistory(tab.path);
  const list = dialog.querySelector<HTMLElement>('.history-list')!;
  if (!result.entries?.length) { list.textContent = result.error ?? t('noHistory'); return; }
  const formatter = new Intl.DateTimeFormat(locale === 'de' ? 'de-DE' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' });
  list.innerHTML = result.entries.map((entry) => `<div class="history-item"><span><strong>${escapeHtml(entry.label || t(entry.reason === 'assistant-before' ? 'beforeAssistant' : entry.reason === 'before-restore' ? 'beforeRestore' : 'automaticVersion'))}</strong><small>${formatter.format(new Date(entry.timestamp))}</small></span><button class="ghost-action" data-history-preview="${escapeHtml(entry.id)}">${t('previewVersion')}</button></div>`).join('');
  let selectedContent: string | undefined;
  list.addEventListener('click', async (event) => {
    const id = eventElement(event)?.closest<HTMLElement>('[data-history-preview]')?.dataset.historyPreview;
    if (!id) return;
    const read = await window.markdownMagic.readHistory(tab.path, id);
    if (!read.ok || read.content === undefined) { setStatus(read.error ?? t('fileLoadFailed'), true); return; }
    selectedContent = read.content;
    const preview = dialog.querySelector<HTMLElement>('.history-preview')!;
    preview.textContent = selectedContent;
    dialog.querySelector<HTMLElement>('.history-comparison')!.hidden = false;
    const rows = createLineDiff(selectedContent, sessions.get(tab.id)?.editor?.getMarkdown() ?? '');
    dialog.querySelector<HTMLElement>('.version-diff')!.innerHTML = rows.length ? rows.map(row => `<div class="diff-line ${row.type}"><span>${row.type === 'added' ? '+' : row.type === 'removed' ? '−' : ''}</span><code>${escapeHtml(row.text)}</code></div>`).join('') : `<p>${t('assistantNoChanges')}</p>`;
    dialog.querySelector<HTMLElement>('.history-preview-actions')!.hidden = false;
  });
  dialog.querySelector('[data-history-copy]')?.addEventListener('click', () => { if (selectedContent !== undefined) { close(); void newDocument(selectedContent); } });
  dialog.querySelector('[data-history-restore]')?.addEventListener('click', async () => {
    const session = sessions.get(tab.id);
    if (selectedContent === undefined || !session?.editor) return;
    if (!window.confirm(text('reloadDirtyConfirm', tab.title))) return;
    if (!await queueRecovery(session)) return;
    const checkpoint = await window.markdownMagic.recordAssistantCheckpoint(tab.path, session.content, session.mtime ?? Date.now());
    if (!checkpoint.ok) { setStatus(checkpoint.error ?? t('saveFailed'), true); return; }
    await session.editor.setMarkdown(selectedContent);
    handleSessionChange(session, selectedContent);
    close();
    await saveSession(session, true);
    render();
  });
}

async function showSettings(): Promise<void> {
  document.querySelector('#settings-dialog')?.closest('.dialog-backdrop')?.remove();
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  const dialog = document.createElement('form');
  dialog.id = 'settings-dialog';
  dialog.className = 'dialog settings-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'settings-title');
  dialog.innerHTML = `
    <div class="dialog-header"><div><span class="document-kicker">${t('appName')}</span><h2 id="settings-title">${t('settingsTitle')}</h2></div><button type="button" class="icon-action" data-cancel aria-label="${t('closeDialog')}">${iconMarkup(closeIcon)}</button></div>
    <p class="settings-description">${t('settingsDescription')}</p>
    <div class="settings-list">
      <section><strong>${locale === 'de' ? 'Arbeitsbereich' : 'Workspace'}</strong><span title="${state.rootPath ? escapeHtml(state.rootPath) : 'Home'}">${state.rootPath ? escapeHtml(state.rootPath) : 'Home'}</span><div class="settings-actions"><button class="ghost-action" type="button" data-settings-folder>${t('chooseFolder')}</button></div></section>
      <section><strong>${t('assistant')}</strong><span>${assistantProviderLabel(assistantProvider)}</span><div class="settings-actions"><button class="ghost-action" type="button" data-settings-assistant>${locale === 'de' ? 'Anbieter & Chat öffnen' : 'Open provider & chat'}</button><button class="ghost-action" type="button" data-settings-assistant-status>${t('assistantProviderCheck')}</button></div></section>
      <div class="settings-connections"><h3>${t('assistantConnections')}</h3><p>${t('assistantDisconnectScope')}</p><div data-connection-list role="status">${t('loading')}</div></div>
      <section><strong>${t('language')} &amp; ${t('appearance')}</strong><span>${locale === 'de' ? 'Deutsch' : 'English'} · ${themeLabel()}</span><div class="settings-actions"><button type="button" class="ghost-action" data-settings-language>${locale === 'de' ? 'English' : 'Deutsch'}</button><button type="button" class="ghost-action" data-settings-theme>${themeLabel()}</button></div></section>
    </div>
    <div class="dialog-actions"><button type="button" class="ghost-action" data-settings-onboarding>${locale === 'de' ? 'Kurze Einführung' : 'Quick introduction'}</button><button type="button" class="primary-action" data-cancel>${t('close')}</button></div>
  `;
  const close = mountDialog(backdrop, dialog);
  dialog.querySelector('[data-settings-onboarding]')?.addEventListener('click', () => { close(); showOnboarding(); });
  dialog.querySelectorAll('[data-cancel]').forEach((button) => button.addEventListener('click', close));
  dialog.querySelector('[data-settings-language]')?.addEventListener('click', () => { close(); setLocale(locale === 'de' ? 'en' : 'de'); showSettings(); });
  dialog.querySelector('[data-settings-theme]')?.addEventListener('click', () => { cycleTheme(); close(); showSettings(); });
  dialog.querySelector('[data-settings-folder]')?.addEventListener('click', () => { close(); void chooseFolder(); });
  dialog.querySelector('[data-settings-assistant]')?.addEventListener('click', () => { close(); toggleAssistant(); });
  dialog.querySelector('[data-settings-assistant-status]')?.addEventListener('click', () => { void refreshAssistantProviderStatus(true).then(showSettings); });
  dialog.querySelector<HTMLButtonElement>('[data-settings-folder]')?.focus();
  const list = dialog.querySelector<HTMLElement>('[data-connection-list]')!;
  const statuses = await Promise.all((['claude', 'chatgpt'] as const).map(async provider => {
    try { return { provider, status: await window.markdownMagic.getAssistantStatus(true, provider) }; }
    catch { return { provider, status: { kind: provider, connected: false, enabled: true, installed: false, label: provider, detail: '' } as AssistantProviderStatus }; }
  }));
  if (!dialog.isConnected) return;
  list.removeAttribute('role');
  function renderConnection(provider: 'claude' | 'chatgpt', status: AssistantProviderStatus): string {
    return `<section class="settings-connection" data-connection-provider="${provider}"><div><strong>${assistantProviderLabel(provider)}</strong><span role="status">${status.enabled === false ? t('assistantDisconnected') : status.connected ? t('assistantConnected') : t('assistantNotConnected')}</span></div><div class="settings-actions"><button type="button" class="ghost-action" data-connection-toggle>${t(status.enabled === false ? 'assistantConnect' : 'assistantDisconnect')}</button><button type="button" class="ghost-action" data-connection-login>${t(status.installed ? 'assistantLogin' : 'assistantInstall')}</button><button type="button" class="ghost-action" data-connection-check>${t('assistantProviderCheck')}</button></div></section>`;
  }
  list.innerHTML = statuses.map(({ provider, status }) => renderConnection(provider, status)).join('');
  for (const item of statuses) {
    const row = list.querySelector<HTMLElement>(`[data-connection-provider="${item.provider}"]`)!;
    const bindRow = (): void => {
      row.querySelector('[data-connection-toggle]')?.addEventListener('click', async () => {
        row.querySelectorAll<HTMLButtonElement>('button').forEach(button => { button.disabled = true; });
        const result = await window.markdownMagic.setAssistantConnection(item.provider, item.status.enabled === false);
        if (!result.ok) setStatus(result.error ?? t('saveFailed'), true);
        await updateRow();
      });
      row.querySelector('[data-connection-login]')?.addEventListener('click', async () => {
        const result = await window.markdownMagic.setupAssistant(item.provider);
        setStatus(result.ok ? t('assistantSetupOpened') : result.error ?? t('assistantProposeFailed'), !result.ok);
      });
      row.querySelector('[data-connection-check]')?.addEventListener('click', () => { void updateRow(); });
    };
    const updateRow = async (): Promise<void> => {
      item.status = await window.markdownMagic.getAssistantStatus(true, item.provider);
      if (item.provider === assistantProvider) { assistantProviderStatus = item.status; if (assistantOpen) renderAssistant(); }
      if (!row.isConnected) return;
      const template = document.createElement('template'); template.innerHTML = renderConnection(item.provider, item.status);
      row.innerHTML = template.content.firstElementChild!.innerHTML; bindRow();
    };
    bindRow();
  }
}

function showShortcuts(): void {
  document.querySelector('#shortcuts-dialog')?.closest('.dialog-backdrop')?.remove();
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  const dialog = document.createElement('div');
  dialog.id = 'shortcuts-dialog';
  dialog.className = 'dialog shortcuts-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'shortcuts-title');
  const shortcutGroups: Array<{ title: TranslationKey; items: Array<{ label: TranslationKey; keys: string }> }> = [
    {
      title: 'shortcutGeneral',
      items: [
        { label: 'shortcutCommandPalette', keys: '⌘K' },
        { label: 'shortcutShortcuts', keys: '⌘/' },
        { label: 'settings', keys: '⌘,' },
      ],
    },
    {
      title: 'shortcutFiles',
      items: [
        { label: 'shortcutOpenFolder', keys: '⌘O' },
        { label: 'shortcutOpenFile', keys: '⇧⌘O' },
        { label: 'shortcutSave', keys: '⌘S' },
      ],
    },
    {
      title: 'shortcutTabs',
      items: [
        { label: 'shortcutCloseTab', keys: '⌘W' },
        { label: 'shortcutCloseGroup', keys: '⇧⌘W' },
        { label: 'shortcutRestoreTab', keys: '⇧⌘T' },
        { label: 'shortcutEmoji', keys: '⌥⌘E' },
      ],
    },
    {
      title: 'shortcutView',
      items: [
        { label: 'shortcutEditorView', keys: '⌥⌘1' },
        { label: 'shortcutPageView', keys: '⌥⌘2' },
        { label: 'shortcutZoomIn', keys: '⌘+' },
        { label: 'shortcutZoomOut', keys: '⌘−' },
        { label: 'shortcutZoomReset', keys: '⌘0' },
      ],
    },
  ];
  dialog.innerHTML = `
    <div class="dialog-header"><div><span class="document-kicker">${t('appName')}</span><h2 id="shortcuts-title">${t('shortcuts')}</h2></div><button type="button" class="icon-action" data-cancel aria-label="${t('closeDialog')}">${iconMarkup(closeIcon)}</button></div>
    <p class="settings-description">${t('shortcutsDescription')}</p>
    <div class="shortcut-groups">
      ${shortcutGroups.map((group) => `
        <section>
          <h3>${t(group.title)}</h3>
          <dl>
            ${group.items.map((item) => `<div><dt>${t(item.label)}</dt><dd><kbd>${item.keys}</kbd></dd></div>`).join('')}
          </dl>
        </section>
      `).join('')}
    </div>
    <div class="dialog-actions"><button type="button" class="primary-action" data-cancel>${t('close')}</button></div>
  `;
  const close = mountDialog(backdrop, dialog);
  dialog.querySelector('[data-cancel]')?.addEventListener('click', close);
  (dialog.querySelector('[data-cancel]') as HTMLButtonElement | null)?.focus();
}

function tabElementId(tabId: string): string {
  return `workspace-${tabId}`;
}

function mountDialog(backdrop: HTMLElement, dialog: HTMLElement, options: { dismissible?: boolean } = {}): () => void {
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    backdrop.remove();
    if (returnFocus?.isConnected) returnFocus.focus();
  };
  const focusableSelector = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [href], [tabindex]:not([tabindex="-1"])';
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && options.dismissible !== false) {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector)).filter((element) => !element.hidden && element.getClientRects().length > 0);
    if (focusable.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusable[0]!;
    const last = focusable.at(-1)!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  if (options.dismissible !== false) backdrop.addEventListener('click', (event) => { if (event.target === backdrop) close(); });
  dialog.tabIndex = -1;
  backdrop.append(dialog);
  document.body.append(backdrop);
  return close;
}

function setLocale(nextLocale: Locale): void {
  locale = nextLocale;
  void window.markdownMagic.setAppLanguage(locale);
  window.localStorage.setItem('markdown-magic:locale', locale);
  localizeStaticChrome();
  updateHeaderControls();
  render();
}

function localizeStaticChrome(): void {
  const root = boundRoot;
  if (!root) return;
  const brandButton = root.querySelector<HTMLButtonElement>('[data-action="toggle-sidebar"]');
  const settingsButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-action="settings"]')];
  const chooseFolder = root.querySelector<HTMLButtonElement>('[data-action="choose-folder"]');
  const searchInput = root.querySelector<HTMLInputElement>('.file-search');
  const navigationHeading = root.querySelector('.navigation-heading');
  const fileList = root.querySelector<HTMLElement>('.file-list');
  const groupRail = root.querySelector<HTMLElement>('.group-rail');
  const railLabel = groupRail?.querySelector<HTMLElement>('.rail-label');
  const emptyText = root.querySelector<HTMLElement>('.empty-state p');
  const emptyAction = root.querySelector<HTMLButtonElement>('.empty-state [data-action="choose-folder"]');
  const readyStatus = root.querySelector<HTMLElement>('.status-message');
  if (brandButton) { brandButton.title = t('toggleSidebar'); brandButton.setAttribute('aria-label', t('toggleSidebar')); }
  if (brandButton) brandButton.innerHTML = brandLockupMarkup();
  settingsButtons.forEach((button) => { button.title = t('settings'); button.setAttribute('aria-label', t('settings')); });
  if (chooseFolder) { chooseFolder.title = t('chooseFolderTitle'); chooseFolder.innerHTML = `<span class="action-icon">${iconMarkup(folderIcon)}</span><span>${t('chooseFolder')}</span>`; }
  updateFolderSwitcher();
  if (searchInput) { searchInput.placeholder = t('searchPlaceholder'); searchInput.setAttribute('aria-label', t('searchPlaceholder')); }
  if (navigationHeading) navigationHeading.innerHTML = `<strong>${t('navigationTitle')}</strong><small>${t('navigationSubtitle')}</small>`;
  if (fileList) fileList.setAttribute('aria-label', t('navigationSubtitle'));
  if (groupRail) groupRail.setAttribute('aria-label', t('workspaces'));
  if (railLabel) railLabel.textContent = t('workspaces');
  if (emptyText) emptyText.textContent = t('navigationSubtitle');
  if (emptyAction) emptyAction.textContent = t('chooseFolderTitle');
  if (readyStatus && !statusError) readyStatus.textContent = t('ready');
  const tabStrip = root.querySelector<HTMLElement>('.tab-strip');
  if (tabStrip) { tabStrip.setAttribute('aria-label', t('openFiles')); }
  const back = root.querySelector<HTMLButtonElement>('.preview-label button');
  if (back) back.innerHTML = `${t('backToEditor')} <kbd>Esc</kbd>`;
  const label = root.querySelector('[data-preview-label]');
  if (label) label.textContent = t('previewOnly');
  if (documentViewMode === 'pages') schedulePagePreview();
  const viewGroup = root.querySelector<HTMLElement>('.view-controls');
  if (viewGroup) {
    viewGroup.setAttribute('aria-label', t('pageView'));
    const flowButton = viewGroup.querySelector<HTMLButtonElement>('[data-view-mode="flow"]');
    const pageButton = viewGroup.querySelector<HTMLButtonElement>('[data-view-mode="pages"]');
    if (flowButton) flowButton.title = t('editorView');
    if (pageButton) pageButton.title = t('pageView');
    viewGroup.querySelectorAll<HTMLButtonElement>('[data-page-columns]').forEach((button) => {
      const label = text('pageColumnCount', Number(button.dataset.pageColumns));
      button.title = label;
      button.setAttribute('aria-label', label);
    });
  }
  const zoomGroup = root.querySelector<HTMLElement>('.zoom-controls');
  if (zoomGroup) {
    zoomGroup.setAttribute('aria-label', 'Zoom');
    const outButton = zoomGroup.querySelector<HTMLButtonElement>('[data-zoom="out"]');
    const inButton = zoomGroup.querySelector<HTMLButtonElement>('[data-zoom="in"]');
    const input = zoomGroup.querySelector<HTMLInputElement>('.zoom-input');
    if (outButton) outButton.title = t('zoomOut');
    if (inButton) inButton.title = t('zoomIn');
    if (input) input.setAttribute('aria-label', 'Zoom');
  }
  const actionLabels: Record<string, TranslationKey> = {
    'new-file': 'newFile',
    save: 'save',
    reload: 'reload',
    history: 'history',
  };
  Object.entries(actionLabels).forEach(([action, key]) => {
    const button = root.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
    if (!button) return;
    button.title = t(key);
    button.innerHTML = `<span>${iconMarkup(action === 'new-file' ? plusIcon : action === 'save' ? saveIcon : action === 'reload' ? refreshIcon : historyIcon)}</span><span>${t(key)}</span>`;
  });
  renderFileList();
}

function countUnassigned(): number {
  return groupTabCount(state, null);
}

function eventElement(event: Event): Element | null {
  return event.target instanceof Element ? event.target : null;
}

function colorLabel(color: GroupColor): string {
  return { blue: 'Blau', green: 'Grün', orange: 'Orange', pink: 'Pink', teal: 'Petrol' }[color];
}

function errorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (!message || isMissingFileError(message)) return fallback;
  return message;
}

function isMissingFileError(message: string | undefined): boolean {
  return Boolean(message && /(?:ENOENT|no such file or directory|file not found|datei nicht gefunden)/i.test(message));
}

function iconMarkup(svg: string): string {
  return svg.replace('<svg', '<svg aria-hidden="true" focusable="false"');
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}
