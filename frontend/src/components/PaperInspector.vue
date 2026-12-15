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

const { t } = useI18n();
const activeTab = ref<'overview' | 'reading' | 'notes' | 'relations' | 'versions' | 'citations'>('overview');

// Metadata editing state (optimistic locking via paper.version)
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

// Reading progress state
const readingForm = ref({
  status: 'UNREAD',
  currentPage: 1,
  totalPages: '' as string | number,
  progressPercent: 0,
});

// Notes state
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

// Relations state
const relations = ref<PaperRelation[]>([]);
const newRelTargetId = ref('');
const newRelType = ref('RELATED');
const newRelReason = ref('');

// New tag / collection add
const addColId = ref('');
const addTagName = ref('');

// New version upload
const newVersionFile = ref<File | null>(null);
const newVersionNote = ref('');
const uploadingVersion = ref(false);

// Citations
const citationFormat = ref<'bibtex' | 'ris'>('bibtex');
const citationText = ref('');
const copiedFlag = ref(false);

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
    emit('notify', 'success', 'Metadata saved.');
  } catch (err) {
    if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
      metaConflict.value = true;
      emit('notify', 'warning', `[${err.code}] ${err.message}`);
    } else if (err instanceof ApiError) {
      emit('notify', 'error', `[${err.code}] ${err.message}`);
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
    emit('notify', 'success', 'Reading progress updated.');
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', `[${err.code}] ${err.message}`);
  }
}

async function addToCollection() {
  if (!addColId.value) return;
  try {
    await api.addPaperToCollection(Number(addColId.value), props.paper.id);
    addColId.value = '';
    await reloadPaper();
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', `[${err.code}] ${err.message}`);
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
    if (err instanceof ApiError) emit('notify', 'error', `[${err.code}] ${err.message}`);
  }
}

async function detachTag(tid: number) {
  await api.detachTagFromPaper(props.paper.id, tid);
  await reloadPaper();
}

async function createNewNote() {
  try {
    const res = await api.createNote(props.paper.id, { title: `Research Note ${notes.value.length + 1}` });
    notes.value.unshift(res.note);
    selectNote(res.note);
    emit('notify', 'success', 'Created new research note.');
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', `[${err.code}] ${err.message}`);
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
    emit('notify', 'success', `Note saved (v${res.note.version}).`);
  } catch (err) {
    if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
      noteConflict.value = true;
      emit('notify', 'warning', `[${err.code}] ${err.message}`);
    } else if (err instanceof ApiError) {
      emit('notify', 'error', `[${err.code}] ${err.message}`);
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
  emit('notify', 'success', 'Note deleted.');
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
    emit('notify', 'success', 'Paper relation added.');
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', `[${err.code}] ${err.message}`);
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
    emit('notify', 'success', 'New PDF version uploaded and queued for processing.');
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', `[${err.code}] ${err.message}`);
  } finally {
    uploadingVersion.value = false;
  }
}

async function retryJob() {
  try {
    const res = await api.retryProcessing(props.paper.id);
    emit('updated', res.paper);
    emit('notify', 'success', 'Processing job re-queued.');
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', `[${err.code}] ${err.message}`);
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
    if (err instanceof ApiError) emit('notify', 'error', `[${err.code}] ${err.message}`);
  }
}

async function softDelete() {
  await api.softDeletePaper(props.paper.id);
  emit('deleted', props.paper.id);
  emit('notify', 'success', 'Moved paper to trash.');
}

async function restore() {
  try {
    const res = await api.restorePaper(props.paper.id);
    emit('restored', res.paper);
    emit('notify', 'success', 'Paper restored from trash.');
  } catch (err) {
    if (err instanceof ApiError) emit('notify', 'error', `[${err.code}] ${err.message}`);
  }
}

async function permanentDelete() {
  await api.permanentDeletePaper(props.paper.id);
  emit('deleted', props.paper.id);
  emit('notify', 'success', 'Permanently deleted paper and reclaimed storage quota.');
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
          <span class="badge" :class="`badge-${paper.processingStatus.toLowerCase()}`" data-testid="paper-processing-status">
            {{ paper.processingStatus }}
          </span>
          <span class="badge" :class="`badge-${(paper.reading?.status || 'unread').toLowerCase()}`">
            {{ paper.reading?.status || 'UNREAD' }}
          </span>
          <span style="font-size: 12px; color: var(--text-subtle)">v{{ paper.version }}</span>
        </div>
        <h2 style="margin: 0; font-size: 17px; line-height: 1.35">{{ paper.title }}</h2>
        <div style="font-size: 12.5px; color: var(--text-muted); margin-top: 3px">
          {{ paper.authorsText || 'Unknown authors' }}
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
      <span>Processing error: {{ paper.processingError }}</span>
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
        <label class="field-label">Title</label>
        <input v-model="metaForm.title" class="input" :disabled="isTrash" />
      </div>
      <div>
        <label class="field-label">Authors (comma-separated)</label>
        <input v-model="metaForm.authors" class="input" :disabled="isTrash" />
      </div>
      <div style="display: grid; grid-template-columns: 1fr 2fr; gap: 8px">
        <div>
          <label class="field-label">Publication Year</label>
          <input v-model="metaForm.publicationYear" class="input" type="number" :disabled="isTrash" />
        </div>
        <div>
          <label class="field-label">Conference / Journal</label>
          <input v-model="metaForm.venue" class="input" :disabled="isTrash" />
        </div>
      </div>
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px">
        <div>
          <label class="field-label">DOI</label>
          <input v-model="metaForm.doi" class="input" :disabled="isTrash" />
        </div>
        <div>
          <label class="field-label">arXiv ID</label>
          <input v-model="metaForm.arxivId" class="input" :disabled="isTrash" />
        </div>
      </div>
      <div>
        <label class="field-label">Keywords</label>
        <input v-model="metaForm.keywords" class="input" :disabled="isTrash" />
      </div>
      <div>
        <label class="field-label">Source URL</label>
        <input v-model="metaForm.sourceUrl" class="input" :disabled="isTrash" />
      </div>
      <div>
        <label class="field-label">Abstract</label>
        <textarea v-model="metaForm.abstract" class="textarea" rows="4" :disabled="isTrash" />
      </div>

      <div v-if="!isTrash" style="display: flex; justify-content: flex-end">
        <button class="btn btn-primary" :disabled="savingMeta" data-testid="save-meta-btn" @click="saveMetadata">
          {{ savingMeta ? '...' : t('save') }}
        </button>
      </div>

      <!-- Collections & Tags assignment -->
      <div v-if="!isTrash" style="border-top: 1px solid var(--border); padding-top: 12px; display: flex; flex-direction: column; gap: 10px">
        <div>
          <div class="field-label">Collections</div>
          <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px">
            <span v-for="c in paper.collections" :key="c.id" class="badge">
              {{ c.name }}
              <button style="border: none; background: none; cursor: pointer; padding: 0 2px" @click="removeFromCollection(c.id)">×</button>
            </span>
          </div>
          <div style="display: flex; gap: 6px">
            <select v-model="addColId" class="select" style="max-width: 240px">
              <option value="">Add to collection...</option>
              <option v-for="c in collections" :key="c.id" :value="String(c.id)">{{ c.name }}</option>
            </select>
            <button class="btn btn-sm" @click="addToCollection">Add</button>
          </div>
        </div>

        <div>
          <div class="field-label">Tags</div>
          <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px">
            <span v-for="tg in paper.tags" :key="tg.id" class="badge">
              #{{ tg.name }}
              <button style="border: none; background: none; cursor: pointer; padding: 0 2px" @click="detachTag(tg.id)">×</button>
            </span>
          </div>
          <div style="display: flex; gap: 6px">
            <input v-model="addTagName" class="input" style="max-width: 240px" placeholder="Add tag name..." @keyup.enter="attachTag" />
            <button class="btn btn-sm" @click="attachTag">Tag</button>
          </div>
        </div>
      </div>
    </div>

    <!-- READING TAB -->
    <div v-else-if="activeTab === 'reading'" class="card form-grid">
      <div>
        <label class="field-label">Reading Status</label>
        <div style="display: flex; gap: 8px">
          <button
            v-for="st in ['UNREAD', 'READING', 'COMPLETED']"
            :key="st"
            class="btn btn-sm"
            :class="{ 'btn-primary': readingForm.status === st }"
            @click="readingForm.status = st"
          >
            {{ st }}
          </button>
        </div>
      </div>
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px">
        <div>
          <label class="field-label">Current Page</label>
          <input v-model.number="readingForm.currentPage" class="input" type="number" min="1" />
        </div>
        <div>
          <label class="field-label">Total Pages</label>
          <input v-model="readingForm.totalPages" class="input" type="number" min="1" />
        </div>
      </div>
      <div>
        <label class="field-label">Progress: {{ readingForm.progressPercent }}%</label>
        <input v-model.number="readingForm.progressPercent" type="range" min="0" max="100" style="width: 100%" />
      </div>
      <div style="font-size: 12px; color: var(--text-subtle)">
        Last read: {{ paper.reading?.lastReadAt ? new Date(paper.reading.lastReadAt).toLocaleString() : 'Never' }}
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
        No research notes yet. Click "+ {{ t('newNote') }}" to start structured reading notes.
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
            {{ notePreview ? 'Edit' : 'Preview' }}
          </button>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px">
          <div>
            <label class="field-label">Research Problem</label>
            <textarea v-model="noteForm.researchProblem" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">Motivation</label>
            <textarea v-model="noteForm.motivation" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">Proposed Method</label>
            <textarea v-model="noteForm.proposedMethod" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">Contributions</label>
            <textarea v-model="noteForm.contributions" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">Experimental Results</label>
            <textarea v-model="noteForm.experimentalResults" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">Limitations</label>
            <textarea v-model="noteForm.limitations" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">Future Work</label>
            <textarea v-model="noteForm.futureWork" class="textarea" rows="2" />
          </div>
          <div>
            <label class="field-label">Research Ideas</label>
            <textarea v-model="noteForm.researchIdeas" class="textarea" rows="2" />
          </div>
        </div>

        <div>
          <label class="field-label">Markdown Notes</label>
          <div v-if="notePreview" class="markdown-preview" v-html="renderedMarkdown" />
          <textarea
            v-else
            v-model="noteForm.contentMarkdown"
            class="textarea"
            rows="5"
            placeholder="Write detailed markdown notes..."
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
        <div v-if="relations.length === 0" style="color: var(--text-subtle)">No linked papers yet.</div>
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
        <strong style="font-size: 13px">Link Related Paper</strong>
        <div style="display: grid; grid-template-columns: 2fr 1fr; gap: 8px">
          <select v-model="newRelTargetId" class="select">
            <option value="">Select target paper...</option>
            <option v-for="op in otherPapers" :key="op.id" :value="String(op.id)">
              {{ op.title }} ({{ op.publicationYear || '-' }})
            </option>
          </select>
          <select v-model="newRelType" class="select">
            <option value="RELATED">RELATED</option>
            <option value="EXTENDS">EXTENDS</option>
            <option value="CITES">CITES</option>
            <option value="CONTRADICTS">CONTRADICTS</option>
            <option value="SURVEYS">SURVEYS</option>
          </select>
        </div>
        <input v-model="newRelReason" class="input" placeholder="Why are these papers related?" />
        <div style="display: flex; justify-content: flex-end">
          <button class="btn btn-primary btn-sm" @click="addRelation">Link Paper</button>
        </div>
      </div>
    </div>

    <!-- VERSIONS TAB -->
    <div v-else-if="activeTab === 'versions'" class="card form-grid">
      <div v-if="!paper.versions || paper.versions.length === 0" style="color: var(--text-subtle)">
        No PDF versions uploaded yet. Attach the first PDF below.
      </div>
      <div v-else style="display: flex; flex-direction: column; gap: 8px">
        <div
          v-for="v in paper.versions"
          :key="v.id"
          style="display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 10px; border: 1px solid var(--border); border-radius: 6px"
        >
          <div>
            <strong>v{{ v.versionNumber }}</strong>
            <span class="badge" style="margin-left: 6px" :class="`badge-${v.status.toLowerCase()}`">{{ v.status }}</span>
            <span v-if="v.id === paper.currentVersionId" class="badge badge-ready" style="margin-left: 4px">CURRENT</span>
            <div style="font-size: 12px; color: var(--text-muted); margin-top: 3px">
              {{ v.file.originalFilename }} · {{ (v.file.sizeBytes / 1024).toFixed(1) }} KB
              <span v-if="v.file.pageCount"> · {{ v.file.pageCount }} pages</span>
              · SHA256: {{ v.file.sha256.slice(0, 12) }}…
            </div>
            <div v-if="v.changeNote" style="font-size: 12px; color: var(--text-subtle)">{{ v.changeNote }}</div>
          </div>
          <div style="display: flex; gap: 6px">
            <button class="btn btn-sm" @click="emit('openPdf', paper, v.id)">View</button>
            <button class="btn btn-sm" @click="downloadCurrentPdf(v.id)">Download</button>
          </div>
        </div>
      </div>

      <div style="border-top: 1px solid var(--border); padding-top: 12px" class="form-grid">
        <strong style="font-size: 13px">Upload New Version</strong>
        <input
          type="file"
          accept=".pdf,application/pdf"
          class="input"
          @change="(e) => (newVersionFile = (e.target as HTMLInputElement).files?.[0] || null)"
        />
        <input v-model="newVersionNote" class="input" placeholder="Change note (e.g., Camera-ready revision)" />
        <div style="display: flex; justify-content: flex-end">
          <button class="btn btn-primary btn-sm" :disabled="!newVersionFile || uploadingVersion" @click="uploadVersion">
            {{ uploadingVersion ? 'Uploading...' : 'Upload Version' }}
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
