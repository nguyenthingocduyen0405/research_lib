<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api, ApiError } from '../services/api';
import { useI18n } from '../composables/useI18n';
import type { LlmQuotaInfo, Paper, PaperSummary } from '../types';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const props = defineProps<{
  paper: Paper;
  versionId?: number;
}>();

const emit = defineEmits<{
  close: [];
  progressUpdated: [currentPage: number, totalPages: number];
}>();

const { lang, langOptions, t, formatApiError } = useI18n();
const canvasRef = ref<HTMLCanvasElement | null>(null);
const canvasPaneRef = ref<HTMLElement | null>(null);
const loading = ref(true);
const errorMsg = ref('');
const currentPage = ref(Math.max(1, props.paper.reading?.currentPage || 1));
const totalPages = ref(1);
const scale = ref(1.0);

// Split summary panel state
const showSummary = ref(true);
const readerBodyRef = ref<HTMLElement | null>(null);
const pdfPanePercent = ref(56);
const isResizing = ref(false);

const summaryLoading = ref(false);
const summaryStreaming = ref(false);
const summaryData = ref<PaperSummary | null>(null);
const summaryCached = ref(false);
const summaryFallback = ref(false);
const summaryWarningCode = ref<string | null>(null);
const summaryError = ref('');
const summaryHasContent = ref(true);
const summaryPdfProcessing = ref(false);
const summaryKeptPrevious = ref(false);
const summaryJustFinished = ref(false);
const summaryElapsedSec = ref(0);
const summaryQuota = ref<LlmQuotaInfo | null>(null);
const collapsedSections = ref<Record<number, boolean>>({});
const copiedSummary = ref(false);

const activeLangLabel = computed(
  () => langOptions.find((o) => o.code === lang.value)?.label || lang.value.toUpperCase()
);

const outlookGroups = computed(() => {
  const summary = summaryData.value;
  if (!summary || summary.provider !== 'gemini' || summaryStreaming.value) return [];
  return [
    { key: 'limitations', title: t('outlookLimitations'), items: summary.outlook?.limitations ?? null },
    { key: 'futureWork', title: t('outlookFutureWork'), items: summary.outlook?.futureWork ?? null },
  ].map((group) => ({
    ...group,
    note:
      group.items === null
        ? t(summary.outlook ? 'outlookUnverified' : 'outlookMissing')
        : group.items.length === 0
          ? t(summary.truncated ? 'outlookNoneTruncated' : 'outlookNone')
          : '',
  }));
});

let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
let saveTimer: number | null = null;
let summaryRequestSeq = 0;
let summaryAbort: AbortController | null = null;
let summaryPollTimer: number | null = null;
let summaryElapsedTimer: number | null = null;

function stopSummaryClock() {
  if (summaryElapsedTimer) window.clearInterval(summaryElapsedTimer);
  summaryElapsedTimer = null;
}

function startSummaryClock() {
  stopSummaryClock();
  const startedAt = Date.now();
  summaryElapsedSec.value = 0;
  summaryElapsedTimer = window.setInterval(() => {
    summaryElapsedSec.value = Math.floor((Date.now() - startedAt) / 1000);
  }, 1000);
}

const PDF_PROCESSING_STATUSES = ['UPLOADING', 'PENDING', 'PROCESSING'];

function startReaderResize(e: PointerEvent) {
  if (!readerBodyRef.value) return;
  e.preventDefault();
  isResizing.value = true;
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';

  const onMove = (ev: PointerEvent) => {
    if (!readerBodyRef.value) return;
    const rect = readerBodyRef.value.getBoundingClientRect();
    if (rect.width <= 0) return;
    const minPct = Math.max(30, (340 / rect.width) * 100);
    const maxPct = Math.min(70, ((rect.width - 340) / rect.width) * 100);
    const pct = ((ev.clientX - rect.left) / rect.width) * 100;
    pdfPanePercent.value =
      Math.round(Math.max(minPct, Math.min(Math.max(minPct, maxPct), pct)) * 10) / 10;
  };

  const onUp = () => {
    isResizing.value = false;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

function resetReaderResize() {
  pdfPanePercent.value = 56;
}

function toggleSection(idx: number) {
  collapsedSections.value = {
    ...collapsedSections.value,
    [idx]: !collapsedSections.value[idx],
  };
}

async function loadOrGenerateSummary(force = false, isRecovery = false) {
  if (summaryAbort) {
    summaryAbort.abort();
    summaryAbort = null;
  }
  if (summaryPollTimer) {
    window.clearTimeout(summaryPollTimer);
    summaryPollTimer = null;
  }
  const reqId = ++summaryRequestSeq;
  const targetLang = lang.value;
  // A failed regeneration must not replace a good AI summary with the extractive outline
  const previous =
    summaryData.value?.provider === 'gemini' &&
    summaryData.value.id !== null &&
    summaryData.value.language === targetLang
      ? summaryData.value
      : null;
  summaryKeptPrevious.value = false;
  summaryJustFinished.value = false;
  stopSummaryClock();
  summaryPdfProcessing.value = false;
  summaryLoading.value = true;
  summaryStreaming.value = false;
  summaryError.value = '';
  summaryWarningCode.value = null;

  try {
    if (!force) {
      // First check PostgreSQL cache (0 tokens spent)
      const cachedRes = await api.getPaperSummary(props.paper.id, targetLang);
      if (reqId !== summaryRequestSeq) return;
      summaryQuota.value = cachedRes.quota;
      summaryHasContent.value = cachedRes.hasContent !== false;

      if (cachedRes.summary) {
        summaryData.value = cachedRes.summary;
        summaryCached.value = true;
        summaryFallback.value = false;
        collapsedSections.value = {};
        return;
      }

      if (cachedRes.hasContent === false) {
        summaryData.value = null;
        // The worker is still extracting text: check again until it is ready
        if (PDF_PROCESSING_STATUSES.includes(cachedRes.processingStatus || '')) {
          summaryPdfProcessing.value = true;
          summaryPollTimer = window.setTimeout(() => loadOrGenerateSummary(false), 3000);
        }
        return;
      }
    }

    summaryData.value = null;
    summaryCached.value = false;
    summaryFallback.value = false;
    summaryStreaming.value = true;
    startSummaryClock();

    const controller = new AbortController();
    summaryAbort = controller;

    const genRes = await api.streamPaperSummary(
      props.paper.id,
      { language: targetLang, force },
      {
        signal: controller.signal,
        onPartial: (partial) => {
          if (reqId !== summaryRequestSeq) return;
          summaryData.value = {
            id: null,
            paperId: props.paper.id,
            paperVersionId: props.paper.currentVersionId,
            language: targetLang,
            overview: partial.overview || '',
            sections: partial.sections || [],
            outlook: null,
            provider: 'gemini',
            model: partial.model || 'gemini-3.5-flash-lite',
            inputTokens: 0,
            outputTokens: 0,
            truncated: false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
        },
      }
    );
    if (reqId !== summaryRequestSeq) return;
    const keepPrevious = genRes.fallback && previous !== null;
    summaryData.value = keepPrevious ? previous : genRes.summary;
    summaryCached.value = keepPrevious || genRes.cached;
    summaryFallback.value = genRes.fallback && !keepPrevious;
    summaryKeptPrevious.value = keepPrevious;
    summaryJustFinished.value = !genRes.fallback;
    summaryWarningCode.value = genRes.warningCode;
    summaryQuota.value = genRes.quota;
    collapsedSections.value = {};
  } catch (err) {
    if (reqId !== summaryRequestSeq) return;
    if (err instanceof DOMException && err.name === 'AbortError') return;
    // The connection broke, not the AI: the server still finishes and saves the summary.
    // Loading again returns the saved one or joins the running generation, at no extra AI cost.
    if (!(err instanceof ApiError) && !force && !isRecovery) {
      await loadOrGenerateSummary(false, true);
      return;
    }
    // Drop half-streamed content: show the last complete summary, or only the error
    summaryData.value = previous;
    summaryCached.value = previous !== null;
    if (err instanceof ApiError) {
      summaryError.value = formatApiError(err.code, err.message);
    } else {
      summaryError.value = t('networkError');
    }
  } finally {
    if (reqId === summaryRequestSeq) {
      summaryLoading.value = false;
      summaryStreaming.value = false;
      stopSummaryClock();
      summaryAbort = null;
    }
  }
}

async function copySummaryMarkdown() {
  if (!summaryData.value) return;
  const lines = [
    `# ${props.paper.title}`,
    '',
    summaryData.value.overview,
    '',
    ...summaryData.value.sections.flatMap((sec) => [
      `## ${sec.heading}`,
      ...sec.keyPoints.map((pt) => `- ${pt}`),
      '',
    ]),
    ...outlookGroups.value.flatMap((group) => [
      `## ${group.title}`,
      ...(group.items?.length
        ? group.items.map((item) => `- ${item.point}\n  > ${item.quote}`)
        : [group.note]),
      '',
    ]),
  ];
  await navigator.clipboard.writeText(lines.join('\n').trim());
  copiedSummary.value = true;
  setTimeout(() => (copiedSummary.value = false), 1500);
}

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
    // Auto-fit PDF page cleanly inside the left reader pane without horizontal clipping
    if (canvasPaneRef.value) {
      const firstPage = await pdfDoc.getPage(startPage);
      const baseVp = firstPage.getViewport({ scale: 1 });
      const availWidth = Math.max(320, canvasPaneRef.value.clientWidth - 44);
      if (baseVp.width > 0) {
        const fitted = Math.round(Math.max(0.65, Math.min(1.25, availWidth / baseVp.width)) * 100) / 100;
        scale.value = fitted;
      }
      firstPage.cleanup();
    }
    loading.value = false;
    await renderPage(startPage);
    scheduleSaveProgress(startPage);
  } catch (err) {
    loading.value = false;
    errorMsg.value = err instanceof ApiError ? formatApiError(err.code, err.message) : t('errRenderPdf');
  }
}

onMounted(() => {
  loadDocument();
  loadOrGenerateSummary(false);
});

onBeforeUnmount(() => {
  if (saveTimer) window.clearTimeout(saveTimer);
  if (summaryPollTimer) window.clearTimeout(summaryPollTimer);
  stopSummaryClock();
  summaryRequestSeq += 1; // stops a pending cache check from starting a generation after close
  if (summaryAbort) summaryAbort.abort();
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

// Also covers a language change made while the pane was hidden
let summaryRequestedLang = lang.value;
watch([lang, showSummary], () => {
  if (showSummary.value && summaryRequestedLang !== lang.value) {
    summaryRequestedLang = lang.value;
    loadOrGenerateSummary(false);
  }
});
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
        <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0; flex-wrap: wrap">
          <button class="btn btn-sm" :disabled="currentPage <= 1" @click="goToPage(currentPage - 1)">◀</button>
          <span style="font-size: 13px" data-testid="pdf-page-indicator">{{ currentPage }} / {{ totalPages }}</span>
          <button class="btn btn-sm" :disabled="currentPage >= totalPages" @click="goToPage(currentPage + 1)">▶</button>
          <button class="btn btn-sm" @click="changeScale(-0.2)">−</button>
          <span style="font-size: 12px; width: 42px; text-align: center">{{ Math.round(scale * 100) }}%</span>
          <button class="btn btn-sm" @click="changeScale(0.2)">+</button>
          <button
            class="btn btn-sm"
            :class="{ 'btn-primary': showSummary }"
            data-testid="toggle-summary-pane"
            @click="showSummary = !showSummary"
          >
            {{ t('toggleSummaryPane') }}
          </button>
          <button class="btn btn-sm" @click="downloadPdf">{{ t('downloadPdf') }}</button>
          <button class="btn btn-sm btn-primary" @click="emit('close')">✕</button>
        </div>
      </div>

      <div
        ref="readerBodyRef"
        class="pdf-reader-body"
        :class="{ 'summary-hidden': !showSummary }"
        :style="{ '--pdf-pane-pct': `${pdfPanePercent}%` }"
      >
        <!-- LEFT: ORIGINAL PDF CANVAS -->
        <div ref="canvasPaneRef" class="pdf-canvas-pane">
          <div v-if="loading" style="color: #fff; padding: 40px">{{ t('loadingPdf') }}</div>
          <div v-else-if="errorMsg" class="alert alert-error" style="max-width: 520px">{{ errorMsg }}</div>
          <canvas
            v-show="!loading && !errorMsg"
            ref="canvasRef"
            style="background: #fff; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35)"
          />
        </div>

        <!-- MIDDLE RESIZER -->
        <div
          v-if="showSummary"
          class="split-resizer"
          :class="{ dragging: isResizing }"
          role="separator"
          aria-orientation="vertical"
          :title="t('resizeSplitHint')"
          @pointerdown="startReaderResize"
          @dblclick="resetReaderResize"
        />

        <!-- RIGHT: SECTION-BY-SECTION SUMMARY PANE -->
        <aside v-if="showSummary" class="pdf-summary-pane" data-testid="pdf-summary-pane">
          <div class="pdf-summary-header">
            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
              <strong style="font-size: 13.5px">{{ t('summaryPaneTitle') }}</strong>
              <span class="badge">{{ activeLangLabel }}</span>
              <span v-if="summaryStreaming" class="badge badge-pending">{{ t('summaryStreamingBadge') }}</span>
              <span v-else-if="summaryCached" class="badge badge-ready">{{ t('summaryCachedBadge') }}</span>
              <span v-else-if="summaryJustFinished && summaryData" class="badge badge-ready" data-testid="summary-done-badge">
                ✓ {{ t('summaryDoneBadge') }} ({{ summaryData.sections.length }})
              </span>
              <span v-else-if="summaryFallback" class="badge badge-warning">{{ t('summaryFallbackBadge') }}</span>
            </div>
            <div style="display: flex; align-items: center; gap: 6px">
              <button v-if="summaryData" class="btn btn-sm" @click="copySummaryMarkdown">
                {{ copiedSummary ? t('copied') : t('copy') }}
              </button>
              <button
                class="btn btn-sm"
                :disabled="summaryLoading || !summaryHasContent"
                data-testid="regenerate-summary-btn"
                @click="loadOrGenerateSummary(true)"
              >
                {{ summaryLoading ? t('summaryStreamingBadge') : t('summaryRegenerate') }}
              </button>
            </div>
          </div>

          <!-- Stays above the scroll area so it is visible wherever the reader is -->
          <div v-if="summaryStreaming" class="summary-progress" data-testid="summary-progress">
            <span class="summary-spinner" aria-hidden="true" />
            <div style="flex: 1; min-width: 0">
              <div role="status" style="font-weight: 600">
                {{ summaryData?.sections.length ? t('summaryWritingSections') : t('summaryReadingPaper') }}
              </div>
              <div style="font-size: 12px; color: var(--text-muted)">
                {{ t('summarySectionsDone') }}: {{ summaryData?.sections.length || 0 }} · {{ summaryElapsedSec }}s
                <template v-if="summaryElapsedSec >= 20"> · {{ t('summarySlowHint') }}</template>
              </div>
            </div>
          </div>

          <div class="pdf-summary-scroll">
            <div v-if="summaryError" class="alert alert-error" data-testid="summary-error">
              <span>{{ summaryError }}</span>
              <button class="btn btn-sm" @click="loadOrGenerateSummary(false)">{{ t('summaryRetry') }}</button>
            </div>

            <div v-if="summaryWarningCode" class="alert alert-warning" data-testid="summary-warning-banner">
              <span>
                {{ summaryKeptPrevious ? t('summaryKeptPrevious') : t(`warn_${summaryWarningCode}`) }}
                <template v-if="summaryQuota && summaryQuota.cooldownSeconds > 0">
                  ({{ t('summaryCooldownPrefix') }}: {{ summaryQuota.cooldownSeconds }}s)
                </template>
              </span>
            </div>

            <template v-if="summaryLoading && !summaryData">
              <div v-for="n in 3" :key="n" class="summary-skeleton" aria-hidden="true"><i /><i /><i /></div>
            </template>

            <div v-else-if="!summaryHasContent" class="card" style="color: var(--text-subtle); font-size: 13px">
              {{ summaryPdfProcessing ? t('summaryPdfProcessing') : t('summaryNoContent') }}
            </div>

            <template v-else-if="summaryData">
              <div v-if="summaryData.truncated" class="alert alert-warning" style="font-size: 12px; padding: 8px 10px">
                <span>{{ t('summaryTruncatedNote') }}</span>
              </div>

              <!-- Overview Card -->
              <div v-if="summaryData.overview" class="card" style="padding: 12px 14px" data-testid="summary-overview">
                <div style="font-size: 11.5px; font-weight: 700; color: var(--accent); margin-bottom: 5px; text-transform: uppercase">
                  {{ t('summaryOverview') }}
                </div>
                <div style="font-size: 13px; line-height: 1.6; color: var(--text)">
                  {{ summaryData.overview }}
                </div>
              </div>

              <!-- Section-by-Section Cards -->
              <div
                v-for="(sec, idx) in summaryData.sections"
                :key="idx"
                class="summary-section-card"
                data-testid="summary-section-card"
              >
                <button class="summary-section-head" type="button" @click="toggleSection(idx)">
                  <span>{{ sec.heading }}</span>
                  <span style="font-size: 11px; color: var(--text-subtle)">
                    {{ collapsedSections[idx] ? '▸' : '▾' }}
                  </span>
                </button>
                <ul v-show="!collapsedSections[idx]" class="summary-section-list">
                  <li v-for="(pt, pIdx) in sec.keyPoints" :key="pIdx">{{ pt }}</li>
                </ul>
              </div>
              <!-- Limitations & future work, each backed by a verified quote from the paper -->
              <div v-if="outlookGroups.length" class="summary-section-card summary-outlook" data-testid="summary-outlook">
                <div v-for="group in outlookGroups" :key="group.key" :data-testid="`outlook-${group.key}`">
                  <div class="summary-outlook-title">{{ group.title }}</div>
                  <ul v-if="group.items?.length" class="summary-section-list">
                    <li v-for="(item, iIdx) in group.items" :key="iIdx">
                      {{ item.point }}
                      <div class="summary-quote">“{{ item.quote }}”</div>
                    </li>
                  </ul>
                  <div v-else class="summary-outlook-note">{{ group.note }}</div>
                </div>
              </div>
              <!-- Placeholder for the section being written: the summary is not finished yet -->
              <div v-if="summaryStreaming" class="summary-skeleton" aria-hidden="true"><i /><i /><i /></div>
            </template>
          </div>

          <div class="pdf-summary-footer">
            <span>
              <template v-if="summaryData">
                {{ summaryData.model }}
                <template v-if="summaryData.inputTokens || summaryData.outputTokens">
                  · {{ t('summaryTokensLabel') }}: {{ (summaryData.inputTokens + summaryData.outputTokens).toLocaleString() }}
                </template>
              </template>
            </span>
            <span v-if="summaryQuota" data-testid="summary-quota-footer">
              {{ t('summaryQuotaLabel') }}: {{ summaryQuota.usedToday }} / {{ summaryQuota.dailyLimit }}
            </span>
          </div>
        </aside>
      </div>
    </div>
  </div>
</template>
