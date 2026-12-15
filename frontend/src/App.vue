<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { api, ApiError, getToken, setToken } from './services/api';
import { useI18n } from './composables/useI18n';
import type {
  CollectionItem,
  DashboardData,
  Lang,
  Paper,
  ReadingHistoryItem,
  TagItem,
  User,
} from './types';
import AuthView from './components/AuthView.vue';
import DashboardView from './components/DashboardView.vue';
import CollectionTreeItem from './components/CollectionTreeItem.vue';
import PaperInspector from './components/PaperInspector.vue';
import AddPaperModal from './components/AddPaperModal.vue';
import PdfViewerModal from './components/PdfViewerModal.vue';

const { lang, langOptions, t, formatApiError, setLang } = useI18n();

function onLangChange(e: Event) {
  const next = (e.target as HTMLSelectElement).value as Lang;
  setLang(next);
  if (user.value) {
    api.updateMe({ preferredLanguage: next }).catch(() => {});
  }
}

// Theme state
const theme = ref<'light' | 'dark'>((localStorage.getItem('researchhub_theme') as 'light' | 'dark') || 'light');
function applyTheme(next: 'light' | 'dark') {
  theme.value = next;
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('researchhub_theme', next);
}
function toggleTheme() {
  applyTheme(theme.value === 'light' ? 'dark' : 'light');
}

// Auth state
const user = ref<User | null>(null);
const authChecked = ref(false);
const mobileSidebarOpen = ref(false);
const sidebarCollapsed = ref(localStorage.getItem('researchhub_sidebar_collapsed') === '1');

// Resizable split pane (paper list vs inspector)
const splitPaneRef = ref<HTMLElement | null>(null);
const savedSplitPct = Number(localStorage.getItem('researchhub_split_pct'));
const listPanePercent = ref(
  Number.isFinite(savedSplitPct) && savedSplitPct >= 28 && savedSplitPct <= 64 ? savedSplitPct : 46
);
const isResizingSplit = ref(false);

function startSplitResize(e: PointerEvent) {
  if (!splitPaneRef.value) return;
  e.preventDefault();
  isResizingSplit.value = true;
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';

  const onMove = (ev: PointerEvent) => {
    if (!splitPaneRef.value) return;
    const rect = splitPaneRef.value.getBoundingClientRect();
    if (rect.width <= 0) return;
    const minLeftPct = Math.max(26, (280 / rect.width) * 100);
    const maxLeftPct = Math.min(64, ((rect.width - 380) / rect.width) * 100);
    const pct = ((ev.clientX - rect.left) / rect.width) * 100;
    const clamped =
      Math.round(Math.max(minLeftPct, Math.min(Math.max(minLeftPct, maxLeftPct), pct)) * 10) / 10;
    listPanePercent.value = clamped;
  };

  const onUp = () => {
    isResizingSplit.value = false;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    localStorage.setItem('researchhub_split_pct', String(listPanePercent.value));
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

function resetSplitResize() {
  listPanePercent.value = 46;
  localStorage.setItem('researchhub_split_pct', '46');
}

function toggleSidebar() {
  if (window.innerWidth <= 768) {
    mobileSidebarOpen.value = !mobileSidebarOpen.value;
  } else {
    sidebarCollapsed.value = !sidebarCollapsed.value;
    localStorage.setItem('researchhub_sidebar_collapsed', sidebarCollapsed.value ? '1' : '0');
  }
}

// Active section & filters
type ViewMode = 'dashboard' | 'library' | 'history' | 'trash';
const viewMode = ref<ViewMode>('library');
const searchQuery = ref('');
const filterCollectionId = ref<number | null>(null);
const filterTagId = ref<number | null>(null);
const filterReadingStatus = ref<string>('');
const filterFavorite = ref(false);
const filterYear = ref('');
const filterVenueRank = ref('');
const sortBy = ref('newest');
const currentPage = ref(1);

function rankBadgeClass(rank: string | null | undefined): string {
  if (rank === 'A*') return 'badge-rank-astar';
  if (rank === 'A') return 'badge-rank-a';
  if (rank === 'B') return 'badge-rank-b';
  if (rank === 'C') return 'badge-rank-c';
  return '';
}

// Data state
const dashboard = ref<DashboardData | null>(null);
const collections = ref<CollectionItem[]>([]);
const collectionTree = ref<CollectionItem[]>([]);
const tags = ref<TagItem[]>([]);
const papers = ref<Paper[]>([]);
const papersMeta = ref({ page: 1, limit: 20, total: 0, totalPages: 1 });
const selectedPaper = ref<Paper | null>(null);
const readingHistory = ref<ReadingHistoryItem[]>([]);

// Bulk selection for citation export
const selectedIds = ref<number[]>([]);
const bulkExportModal = ref<{ open: boolean; format: 'bibtex' | 'ris'; content: string }>({
  open: false,
  format: 'bibtex',
  content: '',
});

// Modals
const addPaperModal = ref<{ open: boolean; tab: 'upload' | 'import' | 'manual' }>({
  open: false,
  tab: 'upload',
});
const pdfModal = ref<{ open: boolean; paper: Paper | null; versionId?: number }>({
  open: false,
  paper: null,
});
const collectionModal = ref<{
  open: boolean;
  editingId: number | null;
  name: string;
  description: string;
  color: string;
  parentId: string;
  error: string;
}>({
  open: false,
  editingId: null,
  name: '',
  description: '',
  color: '#2563eb',
  parentId: '',
  error: '',
});
const newTagModal = ref<{ open: boolean; name: string; color: string; error: string }>({
  open: false,
  name: '',
  color: '#4f46e5',
  error: '',
});

// Notification banner (never cleared by load functions!)
const banner = ref<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);
function notify(type: 'success' | 'error' | 'warning', text: string) {
  banner.value = { type, text };
}

const quotaPercent = computed(() => {
  const used = user.value?.usedBytes ?? dashboard.value?.storage.usedBytes ?? 0;
  const quota = user.value?.quotaBytes ?? dashboard.value?.storage.quotaBytes ?? 1;
  return Math.min(100, Math.round((used / Math.max(1, quota)) * 1000) / 10);
});

function formatBytes(bytes: number | undefined): string {
  const b = bytes || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

async function refreshUserAndMeta() {
  const [meRes, colRes, tagRes, dashRes] = await Promise.all([
    api.me(),
    api.listCollections(),
    api.listTags(),
    api.getDashboard(),
  ]);
  user.value = meRes.user;
  collections.value = colRes.items;
  collectionTree.value = colRes.tree;
  tags.value = tagRes.items;
  dashboard.value = dashRes;
}

async function loadPapers() {
  if (!user.value) return;
  try {
    if (viewMode.value === 'trash') {
      const res = await api.listTrash(currentPage.value, 20);
      papers.value = res.items;
      papersMeta.value = res.meta;
      return;
    }
    const res = await api.listPapers({
      search: searchQuery.value.trim() || undefined,
      collectionId: filterCollectionId.value ?? undefined,
      tagId: filterTagId.value ?? undefined,
      readingStatus: filterReadingStatus.value || undefined,
      favorite: filterFavorite.value ? 'true' : undefined,
      year: filterYear.value || undefined,
      venueRank: filterVenueRank.value || undefined,
      sort: sortBy.value,
      page: currentPage.value,
      limit: 20,
    });
    papers.value = res.items;
    papersMeta.value = res.meta;
  } catch (err) {
    if (err instanceof ApiError) notify('error', formatApiError(err.code, err.message));
  }
}

async function loadHistory() {
  try {
    const res = await api.getReadingHistory(1, 50);
    readingHistory.value = res.items;
  } catch (err) {
    if (err instanceof ApiError) notify('error', formatApiError(err.code, err.message));
  }
}

async function openPaperDetail(paperId: number, includeDeleted = false) {
  try {
    const res = await api.getPaper(paperId, includeDeleted);
    selectedPaper.value = res.paper;
  } catch (err) {
    if (err instanceof ApiError) notify('error', formatApiError(err.code, err.message));
  }
}

function resetFiltersAndGoLibrary(opts: {
  collectionId?: number | null;
  tagId?: number | null;
  readingStatus?: string;
  favorite?: boolean;
  venueRank?: string;
} = {}) {
  viewMode.value = 'library';
  filterCollectionId.value = opts.collectionId ?? null;
  filterTagId.value = opts.tagId ?? null;
  filterReadingStatus.value = opts.readingStatus ?? '';
  filterFavorite.value = Boolean(opts.favorite);
  filterVenueRank.value = opts.venueRank ?? '';
  currentPage.value = 1;
  selectedIds.value = [];
  mobileSidebarOpen.value = false;
  loadPapers();
}

function openDashboard() {
  viewMode.value = 'dashboard';
  mobileSidebarOpen.value = false;
  refreshUserAndMeta();
}

function openTrash() {
  viewMode.value = 'trash';
  selectedPaper.value = null;
  currentPage.value = 1;
  mobileSidebarOpen.value = false;
  loadPapers();
}

function openHistory() {
  viewMode.value = 'history';
  mobileSidebarOpen.value = false;
  loadHistory();
}

let searchDebounce: number | null = null;
watch(searchQuery, () => {
  if (viewMode.value !== 'library') viewMode.value = 'library';
  if (searchDebounce) window.clearTimeout(searchDebounce);
  searchDebounce = window.setTimeout(() => {
    currentPage.value = 1;
    loadPapers();
  }, 250);
});

watch([filterYear, filterVenueRank, sortBy], () => {
  if (viewMode.value === 'library') {
    currentPage.value = 1;
    loadPapers();
  }
});

async function onAuthenticated(authedUser: User) {
  user.value = authedUser;
  if (authedUser.preferredLanguage) setLang(authedUser.preferredLanguage);
  await refreshUserAndMeta();
  await loadPapers();
  if (papers.value[0]) {
    await openPaperDetail(papers.value[0].id);
  }
}

async function handleLogout() {
  await api.logout().catch(() => {});
  setToken(null);
  user.value = null;
  selectedPaper.value = null;
  papers.value = [];
  banner.value = null;
}

// Paper lifecycle handlers
let processingPollTimer: number | null = null;
function stopProcessingPoll() {
  if (processingPollTimer !== null) {
    window.clearTimeout(processingPollTimer);
    processingPollTimer = null;
  }
}

function pollPaperUntilSettled(paperId: number, attemptsLeft = 12) {
  stopProcessingPoll();
  if (attemptsLeft <= 0) return;
  processingPollTimer = window.setTimeout(async () => {
    try {
      const res = await api.getPaper(paperId);
      if (selectedPaper.value?.id === paperId) {
        selectedPaper.value = res.paper;
      }
      await loadPapers();
      const st = res.paper.processingStatus;
      if (st === 'UPLOADING' || st === 'PENDING' || st === 'PROCESSING') {
        pollPaperUntilSettled(paperId, attemptsLeft - 1);
      } else {
        await refreshUserAndMeta();
      }
    } catch {
      // stop polling if deleted or network interrupted
    }
  }, 1200);
}

async function onPaperAdded(paper: Paper | null, message: string) {
  addPaperModal.value.open = false;
  notify('success', message);
  await refreshUserAndMeta();
  viewMode.value = 'library';
  await loadPapers();
  if (paper) {
    await openPaperDetail(paper.id);
    if (
      paper.processingStatus === 'UPLOADING' ||
      paper.processingStatus === 'PENDING' ||
      paper.processingStatus === 'PROCESSING'
    ) {
      pollPaperUntilSettled(paper.id);
    }
  }
}

async function onPaperUpdated(updated: Paper) {
  selectedPaper.value = updated;
  await loadPapers();
  await refreshUserAndMeta();
  if (
    updated.processingStatus === 'UPLOADING' ||
    updated.processingStatus === 'PENDING' ||
    updated.processingStatus === 'PROCESSING'
  ) {
    pollPaperUntilSettled(updated.id);
  }
}

async function onPaperDeleted(paperId: number) {
  if (selectedPaper.value?.id === paperId) selectedPaper.value = null;
  await loadPapers();
  await refreshUserAndMeta();
}

async function onPaperRestored(restored: Paper) {
  selectedPaper.value = null;
  await loadPapers();
  await refreshUserAndMeta();
  viewMode.value = 'library';
  await loadPapers();
  await openPaperDetail(restored.id);
}

// Collections modal
function openCreateCollection() {
  collectionModal.value = {
    open: true,
    editingId: null,
    name: '',
    description: '',
    color: '#2563eb',
    parentId: '',
    error: '',
  };
}

function openEditCollection(col: CollectionItem) {
  collectionModal.value = {
    open: true,
    editingId: col.id,
    name: col.name,
    description: col.description,
    color: col.color,
    parentId: col.parentId ? String(col.parentId) : '',
    error: '',
  };
}

async function saveCollection() {
  collectionModal.value.error = '';
  try {
    const payload = {
      name: collectionModal.value.name,
      description: collectionModal.value.description,
      color: collectionModal.value.color,
      parentId: collectionModal.value.parentId ? Number(collectionModal.value.parentId) : null,
    };
    if (collectionModal.value.editingId) {
      await api.updateCollection(collectionModal.value.editingId, payload);
      notify('success', t('msgCollectionUpdated'));
    } else {
      await api.createCollection(payload);
      notify('success', t('msgCollectionCreated'));
    }
    collectionModal.value.open = false;
    await refreshUserAndMeta();
  } catch (err) {
    collectionModal.value.error = err instanceof ApiError ? formatApiError(err.code, err.message) : t('errCreateFailed');
  }
}

async function deleteEditingCollection() {
  if (!collectionModal.value.editingId) return;
  try {
    await api.deleteCollection(collectionModal.value.editingId);
    if (filterCollectionId.value === collectionModal.value.editingId) filterCollectionId.value = null;
    collectionModal.value.open = false;
    notify('success', t('msgCollectionDeleted'));
    await refreshUserAndMeta();
    await loadPapers();
  } catch (err) {
    collectionModal.value.error = err instanceof ApiError ? formatApiError(err.code, err.message) : t('errCreateFailed');
  }
}

// Tags modal
async function saveNewTag() {
  newTagModal.value.error = '';
  try {
    await api.createTag({ name: newTagModal.value.name, color: newTagModal.value.color });
    newTagModal.value = { open: false, name: '', color: '#4f46e5', error: '' };
    await refreshUserAndMeta();
    notify('success', t('msgTagCreated'));
  } catch (err) {
    newTagModal.value.error = err instanceof ApiError ? formatApiError(err.code, err.message) : t('errCreateFailed');
  }
}

// Bulk citation export
function toggleBulkId(id: number) {
  if (selectedIds.value.includes(id)) {
    selectedIds.value = selectedIds.value.filter((x) => x !== id);
  } else {
    selectedIds.value.push(id);
  }
}

async function openBulkExport(format: 'bibtex' | 'ris' = 'bibtex') {
  if (selectedIds.value.length === 0) return;
  try {
    const res = await api.exportBulkCitations(selectedIds.value, format);
    bulkExportModal.value = { open: true, format, content: res.content };
  } catch (err) {
    if (err instanceof ApiError) notify('error', formatApiError(err.code, err.message));
  }
}

onMounted(async () => {
  applyTheme(theme.value);
  if (getToken()) {
    try {
      await refreshUserAndMeta();
      await loadPapers();
      if (papers.value[0]) {
        await openPaperDetail(papers.value[0].id);
      }
    } catch {
      setToken(null);
      user.value = null;
    }
  }
  authChecked.value = true;
});
</script>

<template>
  <div v-if="!authChecked" style="padding: 40px; text-align: center; color: var(--text-subtle)">
    {{ t('loadingApp') }}
  </div>

  <AuthView v-else-if="!user" @authenticated="onAuthenticated" />

  <div v-else class="workspace" data-testid="workspace">
    <!-- TOP BAR -->
    <header class="topbar">
      <div class="topbar-left">
        <button
          class="btn btn-sm btn-ghost"
          style="padding: 4px 7px"
          :title="t('toggleSidebar')"
          data-testid="toggle-sidebar-btn"
          @click="toggleSidebar"
        >
          ☰
        </button>
        <div class="brand" style="cursor: pointer" @click="openDashboard">
          <span class="brand-mark">R</span>
          <span>{{ t('appTitle') }}</span>
        </div>
      </div>

      <div class="topbar-search">
        <input
          v-model="searchQuery"
          class="input"
          type="search"
          :placeholder="t('searchPlaceholder')"
          data-testid="global-search"
        />
      </div>

      <div class="topbar-actions">
        <button
          class="btn btn-primary btn-sm"
          data-testid="open-upload-btn"
          @click="addPaperModal = { open: true, tab: 'upload' }"
        >
          + {{ t('addPaper') }}
        </button>
        <a class="btn btn-sm" href="/api-docs" target="_blank" rel="noreferrer">{{ t('apiDocs') }}</a>
        <button class="btn btn-sm" @click="toggleTheme" :title="theme === 'light' ? t('darkMode') : t('lightMode')">
          {{ theme === 'light' ? '☾' : '☀' }}
        </button>
        <select
          class="select"
          style="width: auto; padding: 4px 8px; font-size: 12.5px"
          aria-label="Language"
          data-testid="lang-select"
          :value="lang"
          @change="onLangChange"
        >
          <option v-for="opt in langOptions" :key="opt.code" :value="opt.code">
            {{ opt.label }}
          </option>
        </select>
        <span style="font-size: 13px; color: var(--text-muted)" data-testid="user-name">{{ user.name }}</span>
        <button class="btn btn-sm" @click="handleLogout">{{ t('logout') }}</button>
      </div>
    </header>

    <div class="shell-body" :class="{ 'sidebar-collapsed': sidebarCollapsed }">
      <!-- LEFT SIDEBAR -->
      <aside class="sidebar" :class="{ 'mobile-open': mobileSidebarOpen }">
        <div>
          <button class="nav-item" :class="{ active: viewMode === 'dashboard' }" data-testid="nav-dashboard" @click="openDashboard">
            <span>{{ t('dashboard') }}</span>
          </button>
          <button
            class="nav-item"
            :class="{
              active:
                viewMode === 'library' &&
                !filterCollectionId &&
                !filterTagId &&
                !filterReadingStatus &&
                !filterFavorite,
            }"
            data-testid="nav-all-papers"
            @click="resetFiltersAndGoLibrary()"
          >
            <span>{{ t('allPapers') }}</span>
            <span class="nav-count">{{ dashboard?.summary.totalPapers ?? 0 }}</span>
          </button>
          <button
            class="nav-item"
            :class="{ active: viewMode === 'library' && filterFavorite }"
            @click="resetFiltersAndGoLibrary({ favorite: true })"
          >
            <span>★ {{ t('favorites') }}</span>
            <span class="nav-count">{{ dashboard?.summary.favoritePapers ?? 0 }}</span>
          </button>
          <button
            class="nav-item"
            :class="{ active: viewMode === 'library' && filterReadingStatus === 'UNREAD' }"
            @click="resetFiltersAndGoLibrary({ readingStatus: 'UNREAD' })"
          >
            <span>{{ t('unread') }}</span>
            <span class="nav-count">{{ dashboard?.summary.readingCounts.UNREAD ?? 0 }}</span>
          </button>
          <button
            class="nav-item"
            :class="{ active: viewMode === 'library' && filterReadingStatus === 'READING' }"
            @click="resetFiltersAndGoLibrary({ readingStatus: 'READING' })"
          >
            <span>{{ t('reading') }}</span>
            <span class="nav-count">{{ dashboard?.summary.readingCounts.READING ?? 0 }}</span>
          </button>
          <button
            class="nav-item"
            :class="{ active: viewMode === 'library' && filterReadingStatus === 'COMPLETED' }"
            @click="resetFiltersAndGoLibrary({ readingStatus: 'COMPLETED' })"
          >
            <span>{{ t('completed') }}</span>
            <span class="nav-count">{{ dashboard?.summary.readingCounts.COMPLETED ?? 0 }}</span>
          </button>
          <button class="nav-item" :class="{ active: viewMode === 'history' }" @click="openHistory">
            <span>{{ t('readingHistory') }}</span>
          </button>
          <button class="nav-item" :class="{ active: viewMode === 'trash' }" data-testid="nav-trash" @click="openTrash">
            <span>{{ t('trash') }}</span>
            <span class="nav-count">{{ dashboard?.summary.trashedPapers ?? 0 }}</span>
          </button>
        </div>

        <!-- Hierarchical Collections -->
        <div>
          <div class="sidebar-section-header">
            <span>{{ t('collections') }}</span>
            <button class="btn btn-ghost btn-sm" style="padding: 1px 6px" data-testid="new-collection-btn" @click="openCreateCollection">
              +
            </button>
          </div>
          <CollectionTreeItem
            v-for="node in collectionTree"
            :key="node.id"
            :node="node"
            :active-id="viewMode === 'library' ? filterCollectionId : null"
            @select="(cid) => resetFiltersAndGoLibrary({ collectionId: cid })"
            @edit="openEditCollection"
          />
        </div>

        <!-- Tags -->
        <div>
          <div class="sidebar-section-header">
            <span>{{ t('tags') }}</span>
            <button class="btn btn-ghost btn-sm" style="padding: 1px 6px" @click="newTagModal.open = true">+</button>
          </div>
          <div style="display: flex; flex-wrap: wrap; gap: 5px; padding: 0 6px">
            <button
              v-for="tg in tags"
              :key="tg.id"
              class="badge"
              style="border: none; cursor: pointer"
              :style="filterTagId === tg.id && viewMode === 'library' ? { background: 'var(--accent)', color: '#fff' } : {}"
              @click="resetFiltersAndGoLibrary({ tagId: tg.id })"
            >
              #{{ tg.name }} ({{ tg.paperCount }})
            </button>
          </div>
        </div>

        <!-- Storage Quota Footer -->
        <div style="margin-top: auto; padding: 10px 8px 4px; border-top: 1px solid var(--border)">
          <div style="display: flex; justify-content: space-between; font-size: 11.5px; color: var(--text-subtle); margin-bottom: 5px">
            <span>{{ t('storage') }}</span>
            <span>{{ formatBytes(user.usedBytes) }} / {{ formatBytes(user.quotaBytes) }}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" :style="{ width: `${quotaPercent}%` }" />
          </div>
        </div>
      </aside>

      <!-- MAIN AREA -->
      <main class="main-area">
        <div v-if="banner" class="banner-bar">
          <div class="alert" :class="`alert-${banner.type}`" data-testid="global-banner">
            <span>{{ banner.text }}</span>
            <button class="btn btn-ghost btn-sm" @click="banner = null">✕</button>
          </div>
        </div>

        <!-- DASHBOARD -->
        <DashboardView
          v-if="viewMode === 'dashboard'"
          :dashboard="dashboard"
          @open-paper="(pid) => { viewMode = 'library'; loadPapers(); openPaperDetail(pid); }"
          @select-collection="(cid) => resetFiltersAndGoLibrary({ collectionId: cid })"
          @select-rank="(rk) => resetFiltersAndGoLibrary({ venueRank: rk })"
        />

        <!-- READING HISTORY -->
        <div v-else-if="viewMode === 'history'" class="dashboard-scroll">
          <div class="card">
            <h2 style="margin: 0 0 12px; font-size: 16px">{{ t('readingHistory') }}</h2>
            <div v-if="readingHistory.length === 0" style="color: var(--text-subtle)">{{ t('noReadingHistory') }}</div>
            <div v-else style="display: flex; flex-direction: column; gap: 8px">
              <div
                v-for="item in readingHistory"
                :key="item.id"
                class="paper-card"
                @click="viewMode = 'library'; loadPapers(); openPaperDetail(item.paperId)"
              >
                <div style="display: flex; justify-content: space-between; gap: 8px">
                  <strong>{{ item.paperTitle }}</strong>
                  <span style="font-size: 12px; color: var(--text-subtle)">
                    {{ new Date(item.recordedAt).toLocaleString() }}
                  </span>
                </div>
                <div style="font-size: 12.5px; color: var(--text-muted); margin-top: 4px">
                  {{ t(`read_${item.fromStatus || 'UNREAD'}`) }} → <strong>{{ t(`read_${item.toStatus}`) }}</strong>
                  <span v-if="item.pageNumber"> · {{ t('pageWord') }} {{ item.pageNumber }}</span>
                  <span v-if="item.progressPercent !== null"> ({{ item.progressPercent }}%)</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- LIBRARY & TRASH SPLIT PANE -->
        <div
          v-else
          ref="splitPaneRef"
          class="split-pane"
          :style="{ '--list-pane-pct': `${listPanePercent}%` }"
        >
          <section class="paper-list-pane">
            <div class="list-toolbar">
              <strong style="font-size: 13.5px; margin-right: auto">
                {{ viewMode === 'trash' ? t('trash') : t('allPapers') }}
                <span style="color: var(--text-subtle); font-weight: 400">({{ papersMeta.total }})</span>
              </strong>

              <template v-if="viewMode === 'library'">
                <button
                  v-if="selectedIds.length > 0"
                  class="btn btn-sm btn-primary"
                  @click="openBulkExport('bibtex')"
                >
                  {{ t('exportSelected') }} ({{ selectedIds.length }})
                </button>
                <input
                  v-model="filterYear"
                  class="input"
                  style="width: 78px; padding: 4px 7px; font-size: 12.5px"
                  type="number"
                  :placeholder="t('yearPlaceholder')"
                />
                <select
                  v-model="filterVenueRank"
                  class="select"
                  style="width: auto; padding: 4px 8px; font-size: 12.5px"
                  data-testid="filter-venue-rank"
                >
                  <option value="">{{ t('venueRankAll') }}</option>
                  <option value="A*">CORE A*</option>
                  <option value="A">CORE A</option>
                  <option value="B">CORE B</option>
                  <option value="C">CORE C</option>
                  <option value="UNRANKED">{{ t('venueRankUnranked') }}</option>
                </select>
                <select v-model="sortBy" class="select" style="width: auto; padding: 4px 8px; font-size: 12.5px" data-testid="sort-select">
                  <option value="newest">{{ t('sortNewest') }}</option>
                  <option value="updated">{{ t('sortUpdated') }}</option>
                  <option value="citations_desc">{{ t('sortCitationsDesc') }}</option>
                  <option value="impact_desc">{{ t('sortImpactDesc') }}</option>
                  <option value="rank_desc">{{ t('sortRankDesc') }}</option>
                  <option value="year_desc">{{ t('sortYearDesc') }}</option>
                  <option value="title_asc">{{ t('sortTitleAsc') }}</option>
                  <option value="relevance">{{ t('sortRelevance') }}</option>
                  <option value="last_read">{{ t('sortLastRead') }}</option>
                </select>
              </template>
            </div>

            <div class="paper-list-scroll" data-testid="paper-list">
              <div v-if="papers.length === 0" style="padding: 36px 16px; text-align: center; color: var(--text-subtle)">
                {{ t('noPapers') }}
              </div>

              <div
                v-for="p in papers"
                :key="p.id"
                class="paper-card"
                :class="{ selected: selectedPaper?.id === p.id }"
                :data-testid="`paper-item-${p.id}`"
                @click="openPaperDetail(p.id, viewMode === 'trash')"
              >
                <div style="display: flex; align-items: flex-start; gap: 8px">
                  <input
                    v-if="viewMode === 'library'"
                    type="checkbox"
                    :checked="selectedIds.includes(p.id)"
                    style="margin-top: 3px"
                    @click.stop="toggleBulkId(p.id)"
                  />
                  <div style="flex: 1; min-width: 0">
                    <div class="paper-card-title">
                      <span v-if="p.isFavorite" style="color: #eab308; margin-right: 4px">★</span>
                      {{ p.title }}
                    </div>
                    <div class="paper-card-meta">
                      {{ p.authorsText || t('unknownAuthors') }}
                      <span v-if="p.venue"> · {{ p.venue }}</span>
                      <span v-if="p.publicationYear"> · {{ p.publicationYear }}</span>
                    </div>
                    <div class="paper-card-tags">
                      <span v-if="p.venueRank" class="badge" :class="rankBadgeClass(p.venueRank)">
                        {{ p.venueRank }}
                      </span>
                      <span v-if="p.citationCount !== null && p.citationCount !== undefined" class="badge badge-metric">
                        {{ t('citationsLabel') }} {{ p.citationCount.toLocaleString() }}
                      </span>
                      <span v-if="p.venueIf2yr !== null && p.venueIf2yr !== undefined" class="badge badge-metric">
                        {{ t('venueIfShort') }} {{ p.venueIf2yr.toFixed(1) }}
                      </span>
                      <span class="badge" :class="`badge-${p.processingStatus.toLowerCase()}`">
                        {{ t(`status_${p.processingStatus}`) }}
                      </span>
                      <span class="badge" :class="`badge-${(p.reading?.status || 'unread').toLowerCase()}`">
                        {{ t(`read_${p.reading?.status || 'UNREAD'}`) }}
                        <template v-if="p.reading?.progressPercent"> {{ p.reading.progressPercent }}%</template>
                      </span>
                      <span v-for="c in p.collections.slice(0, 2)" :key="c.id" class="badge">{{ c.name }}</span>
                      <span v-for="tg in p.tags.slice(0, 2)" :key="tg.id" class="badge">#{{ tg.name }}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- Pagination -->
            <div
              v-if="papersMeta.totalPages > 1"
              style="
                display: flex;
                justify-content: space-between;
                align-items: center;
                padding: 8px 14px;
                border-top: 1px solid var(--border);
                font-size: 12.5px;
              "
            >
              <button class="btn btn-sm" :disabled="currentPage <= 1" @click="currentPage--; loadPapers()">{{ t('prev') }}</button>
              <span>{{ t('pageWord') }} {{ papersMeta.page }} / {{ papersMeta.totalPages }}</span>
              <button
                class="btn btn-sm"
                :disabled="currentPage >= papersMeta.totalPages"
                @click="currentPage++; loadPapers()"
              >
                {{ t('next') }}
              </button>
            </div>
          </section>

          <div
            class="split-resizer"
            :class="{ dragging: isResizingSplit }"
            role="separator"
            aria-orientation="vertical"
            :title="t('resizeSplitHint')"
            data-testid="split-resizer"
            @pointerdown="startSplitResize"
            @dblclick="resetSplitResize"
          />

          <PaperInspector
            v-if="selectedPaper"
            :paper="selectedPaper"
            :all-papers="papers"
            :collections="collections"
            :tags="tags"
            :is-trash="viewMode === 'trash'"
            @updated="onPaperUpdated"
            @deleted="onPaperDeleted"
            @restored="onPaperRestored"
            @open-pdf="(p, vid) => (pdfModal = { open: true, paper: p, versionId: vid })"
            @notify="notify"
          />
          <div
            v-else
            class="inspector-pane"
            style="align-items: center; justify-content: center; color: var(--text-subtle); text-align: center"
          >
            {{ t('selectPaperHint') }}
          </div>
        </div>
      </main>
    </div>

    <!-- ADD PAPER MODAL -->
    <AddPaperModal
      v-if="addPaperModal.open"
      :collections="collections"
      :initial-tab="addPaperModal.tab"
      @close="addPaperModal.open = false"
      @added="onPaperAdded"
    />

    <!-- PDF VIEWER MODAL -->
    <PdfViewerModal
      v-if="pdfModal.open && pdfModal.paper"
      :paper="pdfModal.paper"
      :version-id="pdfModal.versionId"
      @close="pdfModal.open = false"
      @progress-updated="() => { if (selectedPaper) openPaperDetail(selectedPaper.id); loadPapers(); }"
    />

    <!-- COLLECTION CREATE / EDIT MODAL -->
    <div v-if="collectionModal.open" class="modal-backdrop" @click.self="collectionModal.open = false">
      <div class="modal-box">
        <strong style="display: block; font-size: 16px; margin-bottom: 12px">
          {{ collectionModal.editingId ? t('editCollection') : t('newCollection') }}
        </strong>
        <div v-if="collectionModal.error" class="alert alert-error" style="margin-bottom: 10px" data-testid="collection-error">
          <span>{{ collectionModal.error }}</span>
        </div>
        <form class="form-grid" @submit.prevent="saveCollection">
          <div>
            <label class="field-label">{{ t('collectionName') }}</label>
            <input v-model="collectionModal.name" class="input" required data-testid="collection-name-input" />
          </div>
          <div>
            <label class="field-label">{{ t('parentCollection') }}</label>
            <select v-model="collectionModal.parentId" class="select" data-testid="collection-parent-select">
              <option value="">{{ t('rootNone') }}</option>
              <option v-for="c in collections" :key="c.id" :value="String(c.id)">{{ c.name }}</option>
            </select>
          </div>
          <div>
            <label class="field-label">{{ t('description') }}</label>
            <input v-model="collectionModal.description" class="input" />
          </div>
          <div>
            <label class="field-label">{{ t('color') }}</label>
            <input v-model="collectionModal.color" type="color" style="width: 48px; height: 32px; border: none" />
          </div>
          <div style="display: flex; justify-content: space-between; margin-top: 6px">
            <button
              v-if="collectionModal.editingId"
              class="btn btn-danger btn-sm"
              type="button"
              @click="deleteEditingCollection"
            >
              {{ t('delete') }}
            </button>
            <div style="display: flex; gap: 8px; margin-left: auto">
              <button class="btn" type="button" @click="collectionModal.open = false">{{ t('cancel') }}</button>
              <button class="btn btn-primary" type="submit" data-testid="collection-save-btn">{{ t('save') }}</button>
            </div>
          </div>
        </form>
      </div>
    </div>

    <!-- NEW TAG MODAL -->
    <div v-if="newTagModal.open" class="modal-backdrop" @click.self="newTagModal.open = false">
      <div class="modal-box" style="max-width: 380px">
        <strong style="display: block; font-size: 15px; margin-bottom: 10px">{{ t('newTag') }}</strong>
        <div v-if="newTagModal.error" class="alert alert-error" style="margin-bottom: 10px">
          <span>{{ newTagModal.error }}</span>
        </div>
        <form class="form-grid" @submit.prevent="saveNewTag">
          <input v-model="newTagModal.name" class="input" required :placeholder="t('tagPlaceholder')" />
          <div style="display: flex; justify-content: flex-end; gap: 8px">
            <button class="btn" type="button" @click="newTagModal.open = false">{{ t('cancel') }}</button>
            <button class="btn btn-primary" type="submit">{{ t('save') }}</button>
          </div>
        </form>
      </div>
    </div>

    <!-- BULK CITATION EXPORT MODAL -->
    <div v-if="bulkExportModal.open" class="modal-backdrop" @click.self="bulkExportModal.open = false">
      <div class="modal-box">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px">
          <strong>{{ t('exportSelected') }} ({{ selectedIds.length }})</strong>
          <div style="display: flex; gap: 6px">
            <button
              class="btn btn-sm"
              :class="{ 'btn-primary': bulkExportModal.format === 'bibtex' }"
              @click="openBulkExport('bibtex')"
            >
              BibTeX
            </button>
            <button
              class="btn btn-sm"
              :class="{ 'btn-primary': bulkExportModal.format === 'ris' }"
              @click="openBulkExport('ris')"
            >
              RIS
            </button>
            <button class="btn btn-sm" @click="bulkExportModal.open = false">✕</button>
          </div>
        </div>
        <pre class="code-block" style="max-height: 55vh">{{ bulkExportModal.content }}</pre>
      </div>
    </div>
  </div>
</template>
