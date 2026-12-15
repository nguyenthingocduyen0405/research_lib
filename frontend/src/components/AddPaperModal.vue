<script setup lang="ts">
import { ref } from 'vue';
import { api, ApiError } from '../services/api';
import { useI18n } from '../composables/useI18n';
import type { CollectionItem, Paper } from '../types';

const props = defineProps<{
  collections: CollectionItem[];
  initialTab?: 'upload' | 'import' | 'manual';
}>();

const emit = defineEmits<{
  close: [];
  added: [paper: Paper | null, message: string];
}>();

const { t, formatApiError } = useI18n();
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
    errorMsg.value = t('errSelectPdf');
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
        ? ` (${res.failed.map((f) => `${f.filename}: ${f.code}`).join(', ')})`
        : '';
    emit('added', first, `${t('msgUploadedQueued')}${failedNote}`);
  } catch (err) {
    errorMsg.value = err instanceof ApiError ? formatApiError(err.code, err.message) : t('errUploadFailed');
  } finally {
    loading.value = false;
  }
}

async function submitImport() {
  if (!identifier.value.trim()) {
    errorMsg.value = t('errEnterId');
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
    emit('added', res.paper, `${t('msgImportedPaper')} "${res.paper.title}"`);
  } catch (err) {
    errorMsg.value = err instanceof ApiError ? formatApiError(err.code, err.message) : t('errImportFailed');
  } finally {
    loading.value = false;
  }
}

async function submitManual() {
  if (!manualTitle.value.trim()) {
    errorMsg.value = t('errTitleReq');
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
    emit('added', res.paper, `${t('msgCreatedPaper')} "${res.paper.title}"`);
  } catch (err) {
    errorMsg.value = err instanceof ApiError ? formatApiError(err.code, err.message) : t('errCreateFailed');
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')" data-testid="add-paper-modal">
    <div class="modal-box">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px">
        <strong style="font-size: 16px">{{ t('addPaperTitle') }}</strong>
        <button class="btn btn-sm" @click="emit('close')">✕</button>
      </div>

      <div class="tabs">
        <button class="tab-btn" :class="{ active: activeTab === 'upload' }" @click="activeTab = 'upload'; errorMsg = ''">
          {{ t('uploadPdf') }}
        </button>
        <button class="tab-btn" :class="{ active: activeTab === 'import' }" @click="activeTab = 'import'; errorMsg = ''">
          {{ t('importDoi') }}
        </button>
        <button class="tab-btn" :class="{ active: activeTab === 'manual' }" @click="activeTab = 'manual'; errorMsg = ''">
          {{ t('manualEntry') }}
        </button>
      </div>

      <div v-if="errorMsg" class="alert alert-error" style="margin-bottom: 12px" data-testid="add-paper-error">
        <span>{{ errorMsg }}</span>
      </div>

      <div style="margin-bottom: 12px">
        <label class="field-label">{{ t('fieldCollectionOpt') }}</label>
        <select v-model="collectionId" class="select">
          <option value="">{{ t('noneOption') }}</option>
          <option v-for="c in collections" :key="c.id" :value="String(c.id)">{{ c.name }}</option>
        </select>
      </div>

      <form v-if="activeTab === 'upload'" class="form-grid" @submit.prevent="submitUpload">
        <div>
          <label class="field-label">{{ t('pdfFilesLabel') }}</label>
          <label
            class="input"
            style="display: flex; align-items: center; gap: 10px; cursor: pointer; position: relative"
          >
            <input
              type="file"
              accept=".pdf,application/pdf"
              multiple
              data-testid="pdf-file-input"
              style="position: absolute; width: 1px; height: 1px; opacity: 0; overflow: hidden"
              @change="onFileChange"
            />
            <span class="btn btn-sm" style="pointer-events: none">{{ t('choosePdfBtn') }}</span>
            <span style="font-size: 13px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
              {{
                selectedFiles.length
                  ? selectedFiles.map((f) => `${f.name} (${(f.size / 1024).toFixed(1)} KB)`).join(', ')
                  : t('noFileSelected')
              }}
            </span>
          </label>
        </div>
        <template v-if="selectedFiles.length <= 1">
          <div>
            <label class="field-label">{{ t('optionalTitleLabel') }}</label>
            <input v-model="uploadTitle" class="input" placeholder="Attention Is All You Need" />
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px">
            <div>
              <label class="field-label">{{ t('optionalDoiLabel') }}</label>
              <input v-model="uploadDoi" class="input" placeholder="10.1145/..." />
            </div>
            <div>
              <label class="field-label">{{ t('optionalArxivLabel') }}</label>
              <input v-model="uploadArxiv" class="input" placeholder="2309.06180" />
            </div>
          </div>
        </template>
        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px">
          <button class="btn" type="button" @click="emit('close')">{{ t('cancel') }}</button>
          <button class="btn btn-primary" type="submit" :disabled="loading" data-testid="submit-upload-btn">
            {{ loading ? t('uploading') : t('uploadAndProcess') }}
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
          <label class="field-label">{{ importType === 'doi' ? t('fieldDoi') : t('fieldArxiv') }}</label>
          <input
            v-model="identifier"
            class="input"
            :placeholder="importType === 'doi' ? '10.1145/3600006.3613165' : '2309.06180'"
          />
          <div style="font-size: 12px; color: var(--text-subtle); margin-top: 4px">
            {{ importType === 'doi' ? t('importHintCrossref') : t('importHintArxiv') }}
          </div>
        </div>
        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px">
          <button class="btn" type="button" @click="emit('close')">{{ t('cancel') }}</button>
          <button class="btn btn-primary" type="submit" :disabled="loading">
            {{ loading ? t('fetching') : t('importMetadataBtn') }}
          </button>
        </div>
      </form>

      <form v-else class="form-grid" @submit.prevent="submitManual">
        <div>
          <label class="field-label">{{ t('fieldTitleReq') }}</label>
          <input v-model="manualTitle" class="input" required data-testid="manual-title" />
        </div>
        <div>
          <label class="field-label">{{ t('fieldAuthors') }}</label>
          <input v-model="manualAuthors" class="input" placeholder="Alice Kim, Bob Park" />
        </div>
        <div style="display: grid; grid-template-columns: 1fr 2fr; gap: 8px">
          <div>
            <label class="field-label">{{ t('fieldYear') }}</label>
            <input v-model="manualYear" class="input" type="number" min="1800" max="2100" placeholder="2026" />
          </div>
          <div>
            <label class="field-label">{{ t('fieldVenue') }}</label>
            <input v-model="manualVenue" class="input" placeholder="OSDI 2026" />
          </div>
        </div>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px">
          <div>
            <label class="field-label">{{ t('fieldDoi') }}</label>
            <input v-model="manualDoi" class="input" placeholder="10.1145/..." />
          </div>
          <div>
            <label class="field-label">{{ t('fieldArxiv') }}</label>
            <input v-model="manualArxiv" class="input" placeholder="2501.00001" />
          </div>
        </div>
        <div>
          <label class="field-label">{{ t('fieldKeywords') }}</label>
          <input v-model="manualKeywords" class="input" placeholder="LLM Serving, KV Cache" />
        </div>
        <div>
          <label class="field-label">{{ t('fieldSourceUrl') }}</label>
          <input v-model="manualSourceUrl" class="input" placeholder="https://arxiv.org/abs/..." />
        </div>
        <div>
          <label class="field-label">{{ t('fieldAbstract') }}</label>
          <textarea v-model="manualAbstract" class="textarea" rows="3" />
        </div>
        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px">
          <button class="btn" type="button" @click="emit('close')">{{ t('cancel') }}</button>
          <button class="btn btn-primary" type="submit" :disabled="loading" data-testid="submit-manual-btn">
            {{ loading ? t('saving') : t('createPaperBtn') }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>
