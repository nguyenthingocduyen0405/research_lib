<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { api, ApiError } from '../services/api';
import { useI18n } from '../composables/useI18n';
import type { CollectionItem, Paper, PaperRelation, ResearchNote, TagItem } from '../types';

const props = defineProps<{
  paper: Paper;
  allPapers: Paper[];
  collections: CollectionItem[];
  tags: TagItem[];
  isTrash?: boolean;
}>();

const emit = defineEmits<{
  updated: [paper: Paper];
  deleted: [paperId: number];
  restored: [paper: Paper];
  openPdf: [paper: Paper, versionId?: number];
  notify: [type: 'success' | 'error' | 'warning', text: string];
}>();

const { t, formatApiError } = useI18n();
const activeTab = ref<'overview' | 'reading' | 'notes' | 'relations' | 'versions' | 'citations'>('overview');

const metaForm = ref({
  title: '',
  authors: '',
  abstract: '',
  publicationYear: '',
  venue: '',
  doi: '',
  arxivId: '',
  keywords: '',
  sourceUrl: '',
  version: 1,
});
const metaConflict = ref(false);
const savingMeta = ref(false);

const readingForm = ref({
  status: 'UNREAD',
  currentPage: 1,
  totalPages: '' as string | number,
  progressPercent: 0,
});

const notes = ref<ResearchNote[]>([]);
const selectedNoteId = ref<number | null>(null);
const notePreview = ref(false);
const noteConflict = ref(false);
const noteForm = ref({
  title: '',
  researchProblem: '',
  motivation: '',
  proposedMethod: '',
  contributions: '',
  experimentalResults: '',
  limitations: '',
  futureWork: '',
  researchIdeas: '',
  contentMarkdown: '',
  version: 1,
});

const relations = ref<PaperRelation[]>([]);
const newRelTargetId = ref('');
const newRelType = ref('RELATED');
const newRelReason = ref('');

const addColId = ref('');
const addTagName = ref('');

const newVersionFile = ref<File | null>(null);
const newVersionNote = ref('');
const uploadingVersion = ref(false);

const citationFormat = ref<'bibtex' | 'ris'>('bibtex');
const citationText = ref('');
const copiedFlag = ref(false);
const enrichingMetrics = ref(false);

function rankBadgeClass(rank: string | null | undefined): string {
  if (rank === 'A*') return 'badge-rank-astar';
  if (rank === 'A') return 'badge-rank-a';
  if (rank === 'B') return 'badge-rank-b';
  if (rank === 'C') return 'badge-rank-c';
  return '';
}

async function refreshMetrics() {
  enrichingMetrics.value = true;
  try {
    const res = await api.enrichPaper(props.paper.id);
    emit('updated', res.paper);
    if (res.enrichment.matchedOpenAlex || res.enrichment.venueRank) {
      emit('notify', 'success', t('msgMetricsEnriched'));
    } else {
      emit('notify', 'warning', t('msgMetricsNotFound'));
    }
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', formatApiError(err.code, err.message));
  } finally {
    enrichingMetrics.value = false;
  }
}

const renderedMarkdown = computed(() => {
  const html = marked.parse(noteForm.value.contentMarkdown || '', { async: false }) as string;
  return DOMPurify.sanitize(html);
});

const otherPapers = computed(() => props.allPapers.filter((p) => p.id !== props.paper.id));

function syncFormsFromPaper(p: Paper) {
  metaForm.value = {
    title: p.title,
    authors: (p.authors || []).join(', '),
    abstract: p.abstract || '',
    publicationYear: p.publicationYear ? String(p.publicationYear) : '',
    venue: p.venue || '',
    doi: p.doi || '',
    arxivId: p.arxivId || '',
    keywords: (p.keywords || []).join(', '),
    sourceUrl: p.sourceUrl || '',
    version: p.version,
  };
  metaConflict.value = false;

  readingForm.value = {
    status: p.reading?.status || 'UNREAD',
    currentPage: p.reading?.currentPage || 1,
    totalPages: p.reading?.totalPages ?? p.pageCount ?? '',
    progressPercent: p.reading?.progressPercent || 0,
  };
}

function selectNote(note: ResearchNote | null) {
  selectedNoteId.value = note ? note.id : null;
  noteConflict.value = false;
  if (note) {
    noteForm.value = {
      title: note.title,
      researchProblem: note.researchProblem,
      motivation: note.motivation,
      proposedMethod: note.proposedMethod,
      contributions: note.contributions,
      experimentalResults: note.experimentalResults,
      limitations: note.limitations,
      futureWork: note.futureWork,
      researchIdeas: note.researchIdeas,
      contentMarkdown: note.contentMarkdown,
      version: note.version,
    };
  }
}

async function loadSubResources(paperId: number) {
  if (props.isTrash) return;
  try {
    const [notesRes, relRes, citRes] = await Promise.all([
      api.listNotes(paperId),
      api.listRelations(paperId),
      api.getCitation(paperId, citationFormat.value),
    ]);
    notes.value = notesRes.items;
    selectNote(notes.value[0] || null);
    relations.value = relRes.items;
    citationText.value = citRes.content;
  } catch {
    // ignore partial failures
  }
}

watch(
  () => props.paper.id,
  (id) => {
    syncFormsFromPaper(props.paper);
    loadSubResources(id);
  },
  { immediate: true }
);

watch(
  () => props.paper,
  (p) => {
    syncFormsFromPaper(p);
  }
);

watch(citationFormat, async () => {
  try {
    const res = await api.getCitation(props.paper.id, citationFormat.value);
    citationText.value = res.content;
  } catch {
    // ignore
  }
});

async function saveMetadata() {
  savingMeta.value = true;
  metaConflict.value = false;
  try {
    const res = await api.updatePaper(props.paper.id, {
      title: metaForm.value.title,
      authors: metaForm.value.authors,
      abstract: metaForm.value.abstract,
      publicationYear: metaForm.value.publicationYear ? Number(metaForm.value.publicationYear) : null,
      venue: metaForm.value.venue,
      doi: metaForm.value.doi || null,
      arxivId: metaForm.value.arxivId || null,
      keywords: metaForm.value.keywords,
      sourceUrl: metaForm.value.sourceUrl,
      version: metaForm.value.version,
    });
    emit('updated', res.paper);
    emit('notify', 'success', t('msgMetaSaved'));
  } catch (err) {
    if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
      metaConflict.value = true;
      emit('notify', 'warning', formatApiError(err.code, err.message));
    } else if (err instanceof ApiError) {
      emit('notify', 'error', formatApiError(err.code, err.message));
    }
  } finally {
    savingMeta.value = false;
  }
}

async function reloadPaper() {
  const res = await api.getPaper(props.paper.id);
  emit('updated', res.paper);
  metaConflict.value = false;
}

async function toggleFav() {
  const res = await api.toggleFavorite(props.paper.id);
  emit('updated', { ...props.paper, isFavorite: res.isFavorite });
}

async function saveReading() {
  try {
    const res = await api.updateReading(props.paper.id, {
      status: readingForm.value.status,
      currentPage: Number(readingForm.value.currentPage) || 1,
      totalPages: readingForm.value.totalPages ? Number(readingForm.value.totalPages) : null,
      progressPercent: Number(readingForm.value.progressPercent) || 0,
    });
    emit('updated', { ...props.paper, reading: res.reading });
    emit('notify', 'success', t('msgReadingSaved'));
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', formatApiError(err.code, err.message));
  }
}

async function addToCollection() {
  if (!addColId.value) return;
  try {
    await api.addPaperToCollection(Number(addColId.value), props.paper.id);
    addColId.value = '';
    await reloadPaper();
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', formatApiError(err.code, err.message));
  }
}

async function removeFromCollection(cid: number) {
  await api.removePaperFromCollection(cid, props.paper.id);
  await reloadPaper();
}

async function attachTag() {
  if (!addTagName.value.trim()) return;
  try {
    await api.attachTagToPaper(props.paper.id, { tagName: addTagName.value.trim() });
    addTagName.value = '';
    await reloadPaper();
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', formatApiError(err.code, err.message));
  }
}

async function detachTag(tid: number) {
  await api.detachTagFromPaper(props.paper.id, tid);
  await reloadPaper();
}

async function createNewNote() {
  try {
    const res = await api.createNote(props.paper.id, { title: `${t('notesTab')} ${notes.value.length + 1}` });
    notes.value.unshift(res.note);
    selectNote(res.note);
    emit('notify', 'success', t('msgNoteCreated'));
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', formatApiError(err.code, err.message));
  }
}

async function saveNote() {
  if (!selectedNoteId.value) return;
  noteConflict.value = false;
  try {
    const res = await api.updateNote(selectedNoteId.value, { ...noteForm.value });
    const idx = notes.value.findIndex((n) => n.id === res.note.id);
    if (idx !== -1) notes.value[idx] = res.note;
    selectNote(res.note);
    emit('notify', 'success', `${t('msgNoteSaved')} (v${res.note.version})`);
  } catch (err) {
    if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
      noteConflict.value = true;
      emit('notify', 'warning', formatApiError(err.code, err.message));
    } else if (err instanceof ApiError) {
      emit('notify', 'error', formatApiError(err.code, err.message));
    }
  }
}

async function reloadNotes() {
  const res = await api.listNotes(props.paper.id);
  notes.value = res.items;
  const found = notes.value.find((n) => n.id === selectedNoteId.value) || notes.value[0] || null;
  selectNote(found);
}

async function deleteSelectedNote() {
  if (!selectedNoteId.value) return;
  await api.deleteNote(selectedNoteId.value);
  notes.value = notes.value.filter((n) => n.id !== selectedNoteId.value);
  selectNote(notes.value[0] || null);
  emit('notify', 'success', t('msgNoteDeleted'));
}

async function addRelation() {
  if (!newRelTargetId.value) return;
  try {
    await api.createRelation(props.paper.id, {
      targetPaperId: Number(newRelTargetId.value),
      relationType: newRelType.value,
      reason: newRelReason.value.trim(),
    });
    newRelTargetId.value = '';
    newRelReason.value = '';
    const res = await api.listRelations(props.paper.id);
    relations.value = res.items;
    emit('notify', 'success', t('msgRelationAdded'));
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', formatApiError(err.code, err.message));
  }
}

async function removeRelation(relId: number) {
  await api.deleteRelation(relId);
  relations.value = relations.value.filter((r) => r.id !== relId);
}

async function uploadVersion() {
  if (!newVersionFile.value) return;
  uploadingVersion.value = true;
  try {
    const fd = new FormData();
    fd.append('file', newVersionFile.value);
    if (newVersionNote.value.trim()) fd.append('changeNote', newVersionNote.value.trim());
    const res = await api.uploadNewVersion(props.paper.id, fd);
    newVersionFile.value = null;
    newVersionNote.value = '';
    emit('updated', res.paper);
    emit('notify', 'success', t('msgVersionUploaded'));
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', formatApiError(err.code, err.message));
  } finally {
    uploadingVersion.value = false;
  }
}

async function retryJob() {
  try {
    const res = await api.retryProcessing(props.paper.id);
    emit('updated', res.paper);
    emit('notify', 'success', t('msgRetryQueued'));
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', formatApiError(err.code, err.message));
  }
}

async function downloadCurrentPdf(versionId?: number) {
  try {
    const blob = await api.downloadPdfBlob(props.paper.id, versionId);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = props.paper.originalFilename || `${props.paper.title}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', formatApiError(err.code, err.message));
  }
}

async function softDelete() {
  await api.softDeletePaper(props.paper.id);
  emit('deleted', props.paper.id);
  emit('notify', 'success', t('msgMovedToTrash'));
}

async function restore() {
  try {
    const res = await api.restorePaper(props.paper.id);
    emit('restored', res.paper);
    emit('notify', 'success', t('msgRestored'));
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', formatApiError(err.code, err.message));
  }
}

async function permanentDelete() {
  await api.permanentDeletePaper(props.paper.id);
  emit('deleted', props.paper.id);
  emit('notify', 'success', t('msgPermDeleted'));
}

async function copyCitation() {
  await navigator.clipboard.writeText(citationText.value);
  copiedFlag.value = true;
  setTimeout(() => (copiedFlag.value = false), 1500);
}
</script>

<template>
  <div class="inspector-pane" data-testid="paper-inspector">
    <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; margin-bottom: 10px">
      <div style="min-width: 0">
        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 5px">
          <span v-if="paper.venueRank" class="badge" :class="rankBadgeClass(paper.venueRank)" data-testid="paper-venue-rank">
            CORE {{ paper.venueRank }}
          </span>
          <span class="badge" :class="`badge-${paper.processingStatus.toLowerCase()}`" data-testid="paper-processing-status">
            {{ t(`status_${paper.processingStatus}`) }}
          </span>
          <span class="badge" :class="`badge-${(paper.reading?.status || 'unread').toLowerCase()}`">
            {{ t(`read_${paper.reading?.status || 'UNREAD'}`) }}
          </span>
          <span style="font-size: 12px; color: var(--text-subtle)">v{{ paper.version }}</span>
        </div>
        <h2 style="margin: 0; font-size: 17px; line-height: 1.35">{{ paper.title }}</h2>
        <div style="font-size: 12.5px; color: var(--text-muted); margin-top: 3px">
          {{ paper.authorsText || t('unknownAuthors') }}
          <span v-if="paper.venue"> · {{ paper.venue }}</span>
          <span v-if="paper.publicationYear"> ({{ paper.publicationYear }})</span>
        </div>
      </div>

      <div style="display: flex; gap: 6px; flex-wrap: wrap; flex-shrink: 0">
        <template v-if="!isTrash">
          <button class="btn btn-sm" @click="toggleFav" :title="t('favorites')">
            {{ paper.isFavorite ? '★' : '☆' }}
          </button>
          <button
            v-if="paper.hasPdf || paper.currentVersionId"
            class="btn btn-sm btn-primary"
            data-testid="open-pdf-btn"
            @click="emit('openPdf', paper)"
          >
            {{ t('openPdf') }}
          </button>
          <button
            v-if="paper.hasPdf || paper.currentVersionId"
            class="btn btn-sm"
            @click="downloadCurrentPdf()"
          >
            {{ t('downloadPdf') }}
          </button>
          <button v-if="paper.processingStatus === 'FAILED'" class="btn btn-sm" @click="retryJob">
            {{ t('retry') }}
          </button>
          <button class="btn btn-sm btn-danger" data-testid="soft-delete-btn" @click="softDelete">
            {{ t('delete') }}
          </button>
        </template>
        <template v-else>
          <button class="btn btn-sm btn-primary" data-testid="restore-paper-btn" @click="restore">
            {{ t('restore') }}
          </button>
          <button class="btn btn-sm btn-danger" data-testid="perm-delete-btn" @click="permanentDelete">
            {{ t('permanentDelete') }}
          </button>
        </template>
      </div>
    </div>

    <div v-if="paper.processingError" class="alert alert-error" style="margin-bottom: 10px">
      <span>{{ t('processingErrorPrefix') }}: {{ paper.processingError }}</span>
    </div>

    <!-- ACADEMIC METRICS STRIP (Auto-Enriched via OpenAlex + CORE) -->
    <div v-if="!isTrash" class="metrics-strip" data-testid="academic-metrics-strip">
      <div class="metrics-items">
        <div class="metric-item">
          <span class="metric-label">{{ t('venueRankLabel') }}</span>
          <span class="metric-val">
            <span v-if="paper.venueRank" class="badge" :class="rankBadgeClass(paper.venueRank)">
              CORE {{ paper.venueRank }}
            </span>
            <span v-else style="color: var(--text-subtle); font-weight: 500">-</span>
          </span>
        </div>
        <div class="metric-item">
          <span class="metric-label">{{ t('citationsLabel') }}</span>
          <span class="metric-val" data-testid="paper-citation-count">
            {{ paper.citationCount !== null && paper.citationCount !== undefined ? paper.citationCount.toLocaleString() : '-' }}
          </span>
        </div>
        <div class="metric-item">
          <span class="metric-label">{{ t('venueIf2yrLabel') }}</span>
          <span class="metric-val" data-testid="paper-venue-if">
            {{ paper.venueIf2yr !== null && paper.venueIf2yr !== undefined ? paper.venueIf2yr.toFixed(2) : '-' }}
          </span>
        </div>
      </div>
      <button
        class="btn btn-sm"
        :disabled="enrichingMetrics"
        data-testid="refresh-metrics-btn"
        @click="refreshMetrics"
      >
        {{ enrichingMetrics ? t('refreshingMetrics') : t('refreshMetrics') }}
      </button>
    </div>

    <div class="tabs" v-if="!isTrash">
      <button class="tab-btn" :class="{ active: activeTab === 'overview' }" @click="activeTab = 'overview'">
        {{ t('overview') }}
      </button>
      <button class="tab-btn" :class="{ active: activeTab === 'reading' }" @click="activeTab = 'reading'">
        {{ t('readingTab') }}
      </button>
      <button class="tab-btn" :class="{ active: activeTab === 'notes' }" data-testid="tab-notes" @click="activeTab = 'notes'">
        {{ t('notesTab') }} ({{ notes.length }})
      </button>
      <button class="tab-btn" :class="{ active: activeTab === 'relations' }" @click="activeTab = 'relations'">
        {{ t('relationsTab') }} ({{ relations.length }})
      </button>
      <button class="tab-btn" :class="{ active: activeTab === 'versions' }" @click="activeTab = 'versions'">
        {{ t('versionsTab') }} ({{ paper.versions?.length || 0 }})
      </button>
      <button class="tab-btn" :class="{ active: activeTab === 'citations' }" data-testid="tab-citations" @click="activeTab = 'citations'">
        {{ t('citationsTab') }}
      </button>
    </div>

    <!-- OVERVIEW / METADATA TAB -->
    <div v-if="activeTab === 'overview' || isTrash" class="card form-grid">
      <div v-if="metaConflict" class="alert alert-warning">
        <span>{{ t('versionConflictHint') }}</span>
        <button class="btn btn-sm" @click="reloadPaper">{{ t('reloadLatest') }}</button>
      </div>

      <div>
        <label class="field-label">{{ t('fieldTitle') }}</label>
        <input v-model="metaForm.title" class="input" :disabled="isTrash" />
      </div>
      <div>
        <label class="field-label">{{ t('fieldAuthors') }}</label>
        <input v-model="metaForm.authors" class="input" :disabled="isTrash" />
      </div>
      <div style="display: grid; grid-template-columns: 1fr 2fr; gap: 8px">
        <div>
          <label class="field-label">{{ t('fieldYear') }}</label>
          <input v-model="metaForm.publicationYear" class="input" type="number" :disabled="isTrash" />
        </div>
        <div>
          <label class="field-label">{{ t('fieldVenue') }}</label>
          <input v-model="metaForm.venue" class="input" :disabled="isTrash" />
        </div>
      </div>
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px">
        <div>
          <label class="field-label">{{ t('fieldDoi') }}</label>
          <input v-model="metaForm.doi" class="input" :disabled="isTrash" />
        </div>
        <div>
          <label class="field-label">{{ t('fieldArxiv') }}</label>
          <input v-model="metaForm.arxivId" class="input" :disabled="isTrash" />
        </div>
      </div>
      <div>
        <label class="field-label">{{ t('fieldKeywords') }}</label>
        <input v-model="metaForm.keywords" class="input" :disabled="isTrash" />
      </div>
      <div>
        <label class="field-label">{{ t('fieldSourceUrl') }}</label>
        <input v-model="metaForm.sourceUrl" class="input" :disabled="isTrash" />
      </div>
      <div>
        <label class="field-label">{{ t('fieldAbstract') }}</label>
        <textarea v-model="metaForm.abstract" class="textarea" rows="4" :disabled="isTrash" />
      </div>

      <div v-if="!isTrash" style="display: flex; justify-content: flex-end">
        <button class="btn btn-primary" :disabled="savingMeta" data-testid="save-meta-btn" @click="saveMetadata">
          {{ savingMeta ? t('saving') : t('save') }}
        </button>
      </div>

      <div v-if="!isTrash" style="border-top: 1px solid var(--border); padding-top: 12px; display: flex; flex-direction: column; gap: 10px">
        <div>
          <div class="field-label">{{ t('collections') }}</div>
          <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px">
            <span v-for="c in paper.collections" :key="c.id" class="badge">
              {{ c.name }}
              <button style="border: none; background: none; cursor: pointer; padding: 0 2px" @click="removeFromCollection(c.id)">×</button>
            </span>
          </div>
          <div style="display: flex; gap: 6px">
            <select v-model="addColId" class="select" style="max-width: 240px">
              <option value="">{{ t('addToCollectionOpt') }}</option>
              <option v-for="c in collections" :key="c.id" :value="String(c.id)">{{ c.name }}</option>
            </select>
            <button class="btn btn-sm" @click="addToCollection">{{ t('add') }}</button>
          </div>
        </div>

        <div>
          <div class="field-label">{{ t('tags') }}</div>
          <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px">
            <span v-for="tg in paper.tags" :key="tg.id" class="badge">
              #{{ tg.name }}
              <button style="border: none; background: none; cursor: pointer; padding: 0 2px" @click="detachTag(tg.id)">×</button>
            </span>
          </div>
          <div style="display: flex; gap: 6px">
            <input v-model="addTagName" class="input" style="max-width: 240px" :placeholder="t('addTagPlaceholder')" @keyup.enter="attachTag" />
            <button class="btn btn-sm" @click="attachTag">{{ t('tagAction') }}</button>
          </div>
        </div>
      </div>
    </div>

    <!-- READING TAB -->
    <div v-else-if="activeTab === 'reading'" class="card form-grid">
      <div>
        <label class="field-label">{{ t('readingStatusLabel') }}</label>
        <div style="display: flex; gap: 8px">
          <button
            v-for="st in ['UNREAD', 'READING', 'COMPLETED']"
            :key="st"
            class="btn btn-sm"
            :class="{ 'btn-primary': readingForm.status === st }"
            @click="readingForm.status = st"
          >
            {{ t(`read_${st}`) }}
          </button>
        </div>
      </div>
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px">
        <div>
          <label class="field-label">{{ t('currentPageLabel') }}</label>
          <input v-model.number="readingForm.currentPage" class="input" type="number" min="1" />
        </div>
        <div>
          <label class="field-label">{{ t('totalPagesLabel') }}</label>
          <input v-model="readingForm.totalPages" class="input" type="number" min="1" />
        </div>
      </div>
      <div>
        <label class="field-label">{{ t('progressLabel') }}: {{ readingForm.progressPercent }}%</label>
        <input v-model.number="readingForm.progressPercent" type="range" min="0" max="100" style="width: 100%" />
      </div>
      <div style="font-size: 12px; color: var(--text-subtle)">
        {{ t('lastReadLabel') }}: {{ paper.reading?.lastReadAt ? new Date(paper.reading.lastReadAt).toLocaleString() : t('neverRead') }}
      </div>
      <div style="display: flex; justify-content: flex-end">
        <button class="btn btn-primary" data-testid="save-reading-btn" @click="saveReading">{{ t('save') }}</button>
      </div>
    </div>

    <!-- RESEARCH NOTES TAB -->
    <div v-else-if="activeTab === 'notes'" class="form-grid">
      <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap">
        <div style="display: flex; gap: 6px; flex-wrap: wrap">
          <button
            v-for="n in notes"
            :key="n.id"
            class="btn btn-sm"
            :class="{ 'btn-primary': selectedNoteId === n.id }"
            @click="selectNote(n)"
          >
            {{ n.title }} (v{{ n.version }})
          </button>
        </div>
        <button class="btn btn-sm btn-primary" data-testid="create-note-btn" @click="createNewNote">+ {{ t('newNote') }}</button>
      </div>

      <div v-if="!selectedNoteId" class="card" style="color: var(--text-subtle)">
        {{ t('noNotesYet') }}
      </div>

      <div v-else class="card form-grid">
        <div v-if="noteConflict" class="alert alert-warning" data-testid="note-conflict-alert">
          <span>{{ t('versionConflictHint') }}</span>
          <button class="btn btn-sm" @click="reloadNotes">{{ t('reloadLatest') }}</button>
        </div>

        <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px">
          <input v-model="noteForm.title" class="input" style="font-weight: 600" data-testid="note-title-input" />
          <span class="badge">v{{ noteForm.version }}</span>
          <button class="btn btn-sm" @click="notePreview = !notePreview">
            {{ notePreview ? t('edit') : t('preview') }}
          </button>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px">
          <div>
            <label class="field-label">{{ t('noteProblem') }}</label>
            <textarea v-model="noteForm.researchProblem" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">{{ t('noteMotivation') }}</label>
            <textarea v-model="noteForm.motivation" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">{{ t('noteMethod') }}</label>
            <textarea v-model="noteForm.proposedMethod" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">{{ t('noteContributions') }}</label>
            <textarea v-model="noteForm.contributions" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">{{ t('noteResults') }}</label>
            <textarea v-model="noteForm.experimentalResults" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">{{ t('noteLimitations') }}</label>
            <textarea v-model="noteForm.limitations" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">{{ t('noteFutureWork') }}</label>
            <textarea v-model="noteForm.futureWork" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">{{ t('noteIdeas') }}</label>
            <textarea v-model="noteForm.researchIdeas" class="textarea" rows="2" />
          </div>
        </div>

        <div>
          <label class="field-label">{{ t('noteMarkdownLabel') }}</label>
          <div v-if="notePreview" class="markdown-preview" v-html="renderedMarkdown" />
          <textarea
            v-else
            v-model="noteForm.contentMarkdown"
            class="textarea"
            rows="5"
            :placeholder="t('noteMarkdownPlaceholder')"
            data-testid="note-markdown-input"
          />
        </div>

        <div style="display: flex; justify-content: space-between">
          <button class="btn btn-sm btn-danger" @click="deleteSelectedNote">{{ t('delete') }}</button>
          <button class="btn btn-primary" data-testid="save-note-btn" @click="saveNote">{{ t('save') }}</button>
        </div>
      </div>
    </div>

    <!-- RELATIONS TAB -->
    <div v-else-if="activeTab === 'relations'" class="card form-grid">
      <div style="display: flex; flex-direction: column; gap: 8px">
        <div v-if="relations.length === 0" style="color: var(--text-subtle)">{{ t('noRelationsYet') }}</div>
        <div
          v-for="rel in relations"
          :key="rel.id"
          style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; padding: 10px; border: 1px solid var(--border); border-radius: 6px"
        >
          <div>
            <span class="badge">{{ rel.relationType }}</span>
            <strong style="margin-left: 6px">
              {{ rel.direction === 'OUTGOING' ? rel.targetTitle : rel.sourceTitle }}
            </strong>
            <div style="font-size: 12.5px; color: var(--text-muted); margin-top: 4px">{{ rel.reason || '-' }}</div>
          </div>
          <button class="btn btn-sm btn-danger" @click="removeRelation(rel.id)">×</button>
        </div>
      </div>

      <div style="border-top: 1px solid var(--border); padding-top: 12px" class="form-grid">
        <strong style="font-size: 13px">{{ t('linkRelatedTitle') }}</strong>
        <div style="display: grid; grid-template-columns: 2fr 1fr; gap: 8px">
          <select v-model="newRelTargetId" class="select">
            <option value="">{{ t('selectTargetPaper') }}</option>
            <option v-for="op in otherPapers" :key="op.id" :value="String(op.id)">
              {{ op.title }} ({{ op.publicationYear || '-' }})
            </option>
          </select>
          <select v-model="newRelType" class="select">
            <option value="RELATED">{{ t('relRelated') }}</option>
            <option value="EXTENDS">{{ t('relExtends') }}</option>
            <option value="CITES">{{ t('relCites') }}</option>
            <option value="CONTRADICTS">{{ t('relContradicts') }}</option>
            <option value="SURVEYS">{{ t('relSurveys') }}</option>
          </select>
        </div>
        <input v-model="newRelReason" class="input" :placeholder="t('relationReasonPlaceholder')" />
        <div style="display: flex; justify-content: flex-end">
          <button class="btn btn-primary btn-sm" @click="addRelation">{{ t('linkPaperBtn') }}</button>
        </div>
      </div>
    </div>

    <!-- VERSIONS TAB -->
    <div v-else-if="activeTab === 'versions'" class="card form-grid">
      <div v-if="!paper.versions || paper.versions.length === 0" style="color: var(--text-subtle)">
        {{ t('noVersionsYet') }}
      </div>
      <div v-else style="display: flex; flex-direction: column; gap: 8px">
        <div
          v-for="v in paper.versions"
          :key="v.id"
          style="display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 10px; border: 1px solid var(--border); border-radius: 6px"
        >
          <div>
            <strong>v{{ v.versionNumber }}</strong>
            <span class="badge" style="margin-left: 6px" :class="`badge-${v.status.toLowerCase()}`">{{ t(`status_${v.status}`) }}</span>
            <span v-if="v.id === paper.currentVersionId" class="badge badge-ready" style="margin-left: 4px">{{ t('currentBadge') }}</span>
            <div style="font-size: 12px; color: var(--text-muted); margin-top: 3px">
              {{ v.file.originalFilename }} · {{ (v.file.sizeBytes / 1024).toFixed(1) }} KB
              <span v-if="v.file.pageCount"> · {{ v.file.pageCount }} {{ t('pagesUnit') }}</span>
              · SHA256: {{ v.file.sha256.slice(0, 12) }}…
            </div>
            <div v-if="v.changeNote" style="font-size: 12px; color: var(--text-subtle)">{{ v.changeNote }}</div>
          </div>
          <div style="display: flex; gap: 6px">
            <button class="btn btn-sm" @click="emit('openPdf', paper, v.id)">{{ t('view') }}</button>
            <button class="btn btn-sm" @click="downloadCurrentPdf(v.id)">{{ t('downloadPdf') }}</button>
          </div>
        </div>
      </div>

      <div style="border-top: 1px solid var(--border); padding-top: 12px" class="form-grid">
        <strong style="font-size: 13px">{{ t('uploadNewVersionTitle') }}</strong>
        <label
          class="input"
          style="display: flex; align-items: center; gap: 10px; cursor: pointer; position: relative"
        >
          <input
            type="file"
            accept=".pdf,application/pdf"
            style="position: absolute; width: 1px; height: 1px; opacity: 0; overflow: hidden"
            @change="(e) => (newVersionFile = (e.target as HTMLInputElement).files?.[0] || null)"
          />
          <span class="btn btn-sm" style="pointer-events: none">{{ t('choosePdfBtn') }}</span>
          <span style="font-size: 13px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
            {{ newVersionFile ? `${newVersionFile.name} (${(newVersionFile.size / 1024).toFixed(1)} KB)` : t('noFileSelected') }}
          </span>
        </label>
        <input v-model="newVersionNote" class="input" :placeholder="t('changeNotePlaceholder')" />
        <div style="display: flex; justify-content: flex-end">
          <button class="btn btn-primary btn-sm" :disabled="!newVersionFile || uploadingVersion" @click="uploadVersion">
            {{ uploadingVersion ? t('uploading') : t('uploadVersionBtn') }}
          </button>
        </div>
      </div>
    </div>

    <!-- CITATIONS TAB -->
    <div v-else-if="activeTab === 'citations'" class="card form-grid">
      <div style="display: flex; justify-content: space-between; align-items: center">
        <div style="display: flex; gap: 6px">
          <button class="btn btn-sm" :class="{ 'btn-primary': citationFormat === 'bibtex' }" @click="citationFormat = 'bibtex'">
            BibTeX
          </button>
          <button class="btn btn-sm" :class="{ 'btn-primary': citationFormat === 'ris' }" @click="citationFormat = 'ris'">
            RIS
          </button>
        </div>
        <button class="btn btn-sm btn-primary" @click="copyCitation">
          {{ copiedFlag ? t('copied') : t('copy') }}
        </button>
      </div>
      <pre class="code-block" data-testid="citation-output">{{ citationText }}</pre>
    </div>
  </div>
</template>
