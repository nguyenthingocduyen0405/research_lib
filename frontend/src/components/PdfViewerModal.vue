<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api, ApiError } from '../services/api';
import { useI18n } from '../composables/useI18n';
import type { Paper } from '../types';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const props = defineProps<{
  paper: Paper;
  versionId?: number;
}>();

const emit = defineEmits<{
  close: [];
  progressUpdated: [currentPage: number, totalPages: number];
}>();

const { t, formatApiError } = useI18n();
const canvasRef = ref<HTMLCanvasElement | null>(null);
const loading = ref(true);
const errorMsg = ref('');
const currentPage = ref(Math.max(1, props.paper.reading?.currentPage || 1));
const totalPages = ref(1);
const scale = ref(1.25);

let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
let saveTimer: number | null = null;

async function renderPage(pageNum: number) {
  if (!pdfDoc || !canvasRef.value) return;
  const page = await pdfDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale: scale.value });
  const canvas = canvasRef.value;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  canvas.height = viewport.height;
  canvas.width = viewport.width;

  await page.render({ canvasContext: ctx, viewport }).promise;
  page.cleanup();
}

function scheduleSaveProgress(pageNum: number) {
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(async () => {
    try {
      await api.updateReading(props.paper.id, {
        currentPage: pageNum,
        totalPages: totalPages.value,
      });
      emit('progressUpdated', pageNum, totalPages.value);
    } catch {
      // non-blocking
    }
  }, 500);
}

async function goToPage(pageNum: number) {
  const clamped = Math.max(1, Math.min(totalPages.value, pageNum));
  currentPage.value = clamped;
  await renderPage(clamped);
  scheduleSaveProgress(clamped);
}

async function changeScale(delta: number) {
  scale.value = Math.max(0.6, Math.min(2.5, Math.round((scale.value + delta) * 100) / 100));
  await renderPage(currentPage.value);
}

async function downloadPdf() {
  try {
    const blob = await api.downloadPdfBlob(props.paper.id, props.versionId);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = props.paper.originalFilename || `${props.paper.title}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t('errDownloadPdf');
  }
}

async function loadDocument() {
  loading.value = true;
  errorMsg.value = '';
  try {
    const buffer = await api.fetchPdfArrayBuffer(props.paper.id, props.versionId);
    const task = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      isEvalSupported: false,
    });
    pdfDoc = await task.promise;
    totalPages.value = pdfDoc.numPages;
    const startPage = Math.max(1, Math.min(totalPages.value, currentPage.value));
    currentPage.value = startPage;
    loading.value = false;
    await renderPage(startPage);
    scheduleSaveProgress(startPage);
  } catch (err) {
    loading.value = false;
    errorMsg.value = err instanceof ApiError ? formatApiError(err.code, err.message) : t('errRenderPdf');
  }
}

onMounted(loadDocument);

onBeforeUnmount(() => {
  if (saveTimer) window.clearTimeout(saveTimer);
  if (pdfDoc) pdfDoc.destroy();
});

watch(
  () => props.versionId,
  () => {
    if (pdfDoc) {
      pdfDoc.destroy();
      pdfDoc = null;
    }
    loadDocument();
  }
);
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')" data-testid="pdf-viewer-modal">
    <div class="modal-box modal-xl">
      <div
        style="
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 10px 16px;
          border-bottom: 1px solid var(--border);
          background: var(--surface);
        "
      >
        <div style="font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
          {{ paper.title }}
        </div>
        <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0">
          <button class="btn btn-sm" :disabled="currentPage <= 1" @click="goToPage(currentPage - 1)">◀</button>
          <span style="font-size: 13px" data-testid="pdf-page-indicator">{{ currentPage }} / {{ totalPages }}</span>
          <button class="btn btn-sm" :disabled="currentPage >= totalPages" @click="goToPage(currentPage + 1)">▶</button>
          <button class="btn btn-sm" @click="changeScale(-0.2)">−</button>
          <span style="font-size: 12px; width: 42px; text-align: center">{{ Math.round(scale * 100) }}%</span>
          <button class="btn btn-sm" @click="changeScale(0.2)">+</button>
          <button class="btn btn-sm" @click="downloadPdf">{{ t('downloadPdf') }}</button>
          <button class="btn btn-sm btn-primary" @click="emit('close')">✕</button>
        </div>
      </div>

      <div
        style="
          flex: 1;
          overflow: auto;
          background: #334155;
          display: flex;
          justify-content: center;
          align-items: flex-start;
          padding: 20px;
        "
      >
        <div v-if="loading" style="color: #fff; padding: 40px">{{ t('loadingPdf') }}</div>
        <div v-else-if="errorMsg" class="alert alert-error" style="max-width: 520px">{{ errorMsg }}</div>
        <canvas v-show="!loading && !errorMsg" ref="canvasRef" style="background: #fff; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35)" />
      </div>
    </div>
  </div>
</template>
