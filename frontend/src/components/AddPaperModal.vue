<script setup lang="ts">
import { ref } from 'vue';
import { api, ApiError } from '../services/api';
import type { CollectionItem, Paper } from '../types';

const props = defineProps<{
  collections: CollectionItem[];
  initialTab?: 'upload' | 'import' | 'manual';
}>();

const emit = defineEmits<{
  close: [];
  added: [paper: Paper | null, message: string];
}>();

const activeTab = ref<'upload' | 'import' | 'manual'>(props.initialTab || 'upload');
const selectedFiles = ref<File[]>([]);
const collectionId = ref<string>('');
const loading = ref(false);
const errorMsg = ref('');

// Upload optional metadata (for single file)
const uploadTitle = ref('');
const uploadDoi = ref('');
const uploadArxiv = ref('');

// Import by DOI / arXiv
const importType = ref<'doi' | 'arxiv'>('arxiv');
const identifier = ref('');

// Manual form
const manualTitle = ref('');
const manualAuthors = ref('');
const manualYear = ref('');
const manualVenue = ref('');
const manualDoi = ref('');
const manualArxiv = ref('');
const manualKeywords = ref('');
const manualAbstract = ref('');
const manualSourceUrl = ref('');

function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  selectedFiles.value = input.files ? Array.from(input.files) : [];
  errorMsg.value = '';
}

async function submitUpload() {
  if (selectedFiles.value.length === 0) {
    errorMsg.value = 'Please select one or more PDF files.';
    return;
  }
  loading.value = true;
  errorMsg.value = '';
  try {
    const fd = new FormData();
    for (const f of selectedFiles.value) {
      fd.append('files', f);
    }
    if (collectionId.value) fd.append('collectionId', collectionId.value);
    if (selectedFiles.value.length === 1) {
      if (uploadTitle.value.trim()) fd.append('title', uploadTitle.value.trim());
      if (uploadDoi.value.trim()) fd.append('doi', uploadDoi.value.trim());
      if (uploadArxiv.value.trim()) fd.append('arxivId', uploadArxiv.value.trim());
    }
    const res = await api.uploadPapers(fd);
    const first = res.paper || res.items?.[0] || null;
    const failedNote =
      res.failed && res.failed.length > 0
        ? ` (${res.failed.length} skipped: ${res.failed.map((f) => `${f.filename}: ${f.code}`).join(', ')})`
        : '';
    emit('added', first, `Uploaded ${res.items?.length || 1} paper(s). Processing queued.${failedNote}`);
  } catch (err) {
    errorMsg.value = err instanceof ApiError ? `[${err.code}] ${err.message}` : 'Upload failed.';
  } finally {
    loading.value = false;
  }
}

async function submitImport() {
  if (!identifier.value.trim()) {
    errorMsg.value = 'Please enter a DOI or arXiv ID.';
    return;
  }
  loading.value = true;
  errorMsg.value = '';
  try {
    const body =
      importType.value === 'doi'
        ? { doi: identifier.value.trim(), collectionId: collectionId.value ? Number(collectionId.value) : null }
        : { arxivId: identifier.value.trim(), collectionId: collectionId.value ? Number(collectionId.value) : null };
    const res = await api.importPaper(body);
    emit('added', res.paper, `Imported "${res.paper.title}".`);
  } catch (err) {
    errorMsg.value = err instanceof ApiError ? `[${err.code}] ${err.message}` : 'Import failed.';
  } finally {
    loading.value = false;
  }
}

async function submitManual() {
  if (!manualTitle.value.trim()) {
    errorMsg.value = 'Title is required.';
    return;
  }
  loading.value = true;
  errorMsg.value = '';
  try {
    const res = await api.createPaper({
      title: manualTitle.value.trim(),
      authors: manualAuthors.value,
      publicationYear: manualYear.value ? Number(manualYear.value) : null,
      venue: manualVenue.value.trim(),
      doi: manualDoi.value.trim() || null,
      arxivId: manualArxiv.value.trim() || null,
      keywords: manualKeywords.value,
      abstract: manualAbstract.value.trim(),
      sourceUrl: manualSourceUrl.value.trim(),
      collectionId: collectionId.value ? Number(collectionId.value) : null,
    });
    emit('added', res.paper, `Added "${res.paper.title}".`);
  } catch (err) {
    errorMsg.value = err instanceof ApiError ? `[${err.code}] ${err.message}` : 'Create failed.';
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')" data-testid="add-paper-modal">
    <div class="modal-box">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px">
        <strong style="font-size: 16px">Add Research Paper</strong>
        <button class="btn btn-sm" @click="emit('close')">✕</button>
      </div>

      <div class="tabs">
        <button class="tab-btn" :class="{ active: activeTab === 'upload' }" @click="activeTab = 'upload'; errorMsg = ''">
          Upload PDF
        </button>
        <button class="tab-btn" :class="{ active: activeTab === 'import' }" @click="activeTab = 'import'; errorMsg = ''">
          DOI / arXiv
        </button>
        <button class="tab-btn" :class="{ active: activeTab === 'manual' }" @click="activeTab = 'manual'; errorMsg = ''">
          Manual Entry
        </button>
      </div>

      <div v-if="errorMsg" class="alert alert-error" style="margin-bottom: 12px" data-testid="add-paper-error">
        <span>{{ errorMsg }}</span>
      </div>

      <!-- Collection Selector shared across tabs -->
      <div style="margin-bottom: 12px">
        <label class="field-label">Collection (optional)</label>
        <select v-model="collectionId" class="select">
          <option value="">None</option>
          <option v-for="c in collections" :key="c.id" :value="String(c.id)">{{ c.name }}</option>
        </select>
      </div>

      <form v-if="activeTab === 'upload'" class="form-grid" @submit.prevent="submitUpload">
        <div>
          <label class="field-label">PDF File(s) — max 50MB each</label>
          <input
            type="file"
            accept=".pdf,application/pdf"
            multiple
            class="input"
            data-testid="pdf-file-input"
            @change="onFileChange"
          />
          <div v-if="selectedFiles.length" style="font-size: 12px; color: var(--text-subtle); margin-top: 4px">
            {{ selectedFiles.map((f) => `${f.name} (${(f.size / 1024).toFixed(1)} KB)`).join(', ') }}
          </div>
        </div>
        <template v-if="selectedFiles.length <= 1">
          <div>
            <label class="field-label">Title (optional — extracted from PDF if omitted)</label>
            <input v-model="uploadTitle" class="input" placeholder="e.g., Attention Is All You Need" />
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px">
            <div>
              <label class="field-label">DOI (optional)</label>
              <input v-model="uploadDoi" class="input" placeholder="10.1145/..." />
            </div>
            <div>
              <label class="field-label">arXiv ID (optional)</label>
              <input v-model="uploadArxiv" class="input" placeholder="2309.06180" />
            </div>
          </div>
        </template>
        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px">
          <button class="btn" type="button" @click="emit('close')">Cancel</button>
          <button class="btn btn-primary" type="submit" :disabled="loading" data-testid="submit-upload-btn">
            {{ loading ? 'Uploading...' : 'Upload & Process' }}
          </button>
        </div>
      </form>

      <form v-else-if="activeTab === 'import'" class="form-grid" @submit.prevent="submitImport">
        <div style="display: flex; gap: 12px">
          <label style="display: flex; align-items: center; gap: 5px">
            <input v-model="importType" type="radio" value="arxiv" /> arXiv ID
          </label>
          <label style="display: flex; align-items: center; gap: 5px">
            <input v-model="importType" type="radio" value="doi" /> Crossref DOI
          </label>
        </div>
        <div>
          <label class="field-label">{{ importType === 'doi' ? 'DOI' : 'arXiv ID' }}</label>
          <input
            v-model="identifier"
            class="input"
            :placeholder="importType === 'doi' ? '10.1145/3600006.3613165' : '2309.06180'"
          />
          <div style="font-size: 12px; color: var(--text-subtle); margin-top: 4px">
            Fetches authoritative metadata from {{ importType === 'doi' ? 'Crossref' : 'arXiv' }}. Imported papers start in METADATA_ONLY state until a PDF is attached.
          </div>
        </div>
        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px">
          <button class="btn" type="button" @click="emit('close')">Cancel</button>
          <button class="btn btn-primary" type="submit" :disabled="loading">
            {{ loading ? 'Fetching...' : 'Import Metadata' }}
          </button>
        </div>
      </form>

      <form v-else class="form-grid" @submit.prevent="submitManual">
        <div>
          <label class="field-label">Title *</label>
          <input v-model="manualTitle" class="input" required data-testid="manual-title" />
        </div>
        <div>
          <label class="field-label">Authors (comma-separated)</label>
          <input v-model="manualAuthors" class="input" placeholder="Alice Kim, Bob Park" />
        </div>
        <div style="display: grid; grid-template-columns: 1fr 2fr; gap: 8px">
          <div>
            <label class="field-label">Year</label>
            <input v-model="manualYear" class="input" type="number" min="1800" max="2100" placeholder="2026" />
          </div>
          <div>
            <label class="field-label">Conference / Journal</label>
            <input v-model="manualVenue" class="input" placeholder="OSDI 2026" />
          </div>
        </div>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px">
          <div>
            <label class="field-label">DOI</label>
            <input v-model="manualDoi" class="input" placeholder="10.1145/..." />
          </div>
          <div>
            <label class="field-label">arXiv ID</label>
            <input v-model="manualArxiv" class="input" placeholder="2501.00001" />
          </div>
        </div>
        <div>
          <label class="field-label">Keywords (comma-separated)</label>
          <input v-model="manualKeywords" class="input" placeholder="LLM Serving, KV Cache" />
        </div>
        <div>
          <label class="field-label">Source URL</label>
          <input v-model="manualSourceUrl" class="input" placeholder="https://arxiv.org/abs/..." />
        </div>
        <div>
          <label class="field-label">Abstract</label>
          <textarea v-model="manualAbstract" class="textarea" rows="3" />
        </div>
        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px">
          <button class="btn" type="button" @click="emit('close')">Cancel</button>
          <button class="btn btn-primary" type="submit" :disabled="loading" data-testid="submit-manual-btn">
            {{ loading ? 'Saving...' : 'Create Paper' }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>
