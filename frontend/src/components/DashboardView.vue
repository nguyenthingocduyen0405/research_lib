<script setup lang="ts">
import type { DashboardData } from '../types';
import { useI18n } from '../composables/useI18n';

defineProps<{
  dashboard: DashboardData | null;
}>();

const emit = defineEmits<{
  openPaper: [paperId: number];
  selectCollection: [collectionId: number];
  selectRank: [rank: string];
}>();

const { t } = useI18n();

function rankBadgeClass(rank: string | null | undefined): string {
  if (rank === 'A*') return 'badge-rank-astar';
  if (rank === 'A') return 'badge-rank-a';
  if (rank === 'B') return 'badge-rank-b';
  if (rank === 'C') return 'badge-rank-c';
  return '';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso: string | null): string {
  if (!iso) return '-';
  return new Date(iso).toLocaleDateString();
}
</script>

<template>
  <div class="dashboard-scroll" data-testid="dashboard-view">
    <div v-if="!dashboard" class="card">{{ t('loadingDashboard') }}</div>
    <template v-else>
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">{{ t('totalPapers') }}</div>
          <div class="kpi-value">{{ dashboard.summary.totalPapers }}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">{{ t('unread') }}</div>
          <div class="kpi-value">{{ dashboard.summary.readingCounts.UNREAD || 0 }}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">{{ t('reading') }}</div>
          <div class="kpi-value" style="color: var(--accent)">
            {{ dashboard.summary.readingCounts.READING || 0 }}
          </div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">{{ t('completed') }}</div>
          <div class="kpi-value" style="color: var(--success)">
            {{ dashboard.summary.readingCounts.COMPLETED || 0 }}
          </div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">{{ t('totalNotes') }}</div>
          <div class="kpi-value">{{ dashboard.summary.totalNotes }}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">{{ t('citationsTotalLabel') }}</div>
          <div class="kpi-value">{{ (dashboard.summary.totalCitations || 0).toLocaleString() }}</div>
        </div>
      </div>

      <div class="dash-two-col">
        <div class="card">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px">
            <strong>{{ t('storage') }}</strong>
            <span style="font-size: 12.5px; color: var(--text-muted)">
              {{ formatBytes(dashboard.storage.usedBytes) }} / {{ formatBytes(dashboard.storage.quotaBytes) }}
              ({{ dashboard.storage.usagePercent }}%)
            </span>
          </div>
          <div class="progress-track" style="height: 10px">
            <div class="progress-fill" :style="{ width: `${Math.min(100, dashboard.storage.usagePercent)}%` }" />
          </div>

          <div style="margin-top: 18px">
            <strong style="display: block; margin-bottom: 10px">{{ t('byCollection') }}</strong>
            <div v-if="dashboard.collections.length === 0" style="color: var(--text-subtle); font-size: 13px">
              -
            </div>
            <div v-else style="display: flex; flex-direction: column; gap: 8px">
              <div
                v-for="col in dashboard.collections"
                :key="col.id"
                style="display: flex; align-items: center; gap: 10px; cursor: pointer"
                @click="emit('selectCollection', col.id)"
              >
                <span :style="{ width: '8px', height: '8px', borderRadius: '50%', background: col.color }" />
                <span style="flex: 1; font-size: 13px">{{ col.name }}</span>
                <span class="badge">{{ col.paperCount }}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="card">
          <strong style="display: block; margin-bottom: 10px">{{ t('byVenueRank') }}</strong>
          <div style="display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 18px">
            <button
              v-for="rk in (['A*', 'A', 'B', 'C'] as const)"
              :key="rk"
              class="badge"
              :class="rankBadgeClass(rk)"
              style="cursor: pointer; padding: 5px 10px; font-size: 12.5px"
              @click="emit('selectRank', rk)"
            >
              CORE {{ rk }} · {{ dashboard.summary.venueRankCounts?.[rk] ?? 0 }}
            </button>
            <button
              class="badge"
              style="cursor: pointer; padding: 5px 10px; font-size: 12.5px; border: 1px solid var(--border)"
              @click="emit('selectRank', 'UNRANKED')"
            >
              {{ t('venueRankUnranked') }} · {{ dashboard.summary.venueRankCounts?.UNRANKED ?? 0 }}
            </button>
          </div>

          <strong style="display: block; margin-bottom: 12px">{{ t('readingActivity') }}</strong>
          <div v-if="dashboard.activity.length === 0" style="color: var(--text-subtle); font-size: 13px">
            {{ t('noReadingActivity') }}
          </div>
          <div v-else style="display: flex; align-items: flex-end; gap: 8px; height: 140px; padding-top: 12px">
            <div
              v-for="day in dashboard.activity"
              :key="day.day"
              style="flex: 1; display: flex; flex-direction: column; align-items: center; gap: 4px; height: 100%"
            >
              <div style="flex: 1; width: 100%; display: flex; align-items: flex-end; justify-content: center">
                <div
                  :title="`${day.day}: ${day.events}`"
                  :style="{
                    width: '70%',
                    maxWidth: '28px',
                    height: `${Math.max(12, Math.min(100, day.events * 22))}%`,
                    background: 'var(--accent)',
                    borderRadius: '4px 4px 0 0',
                  }"
                />
              </div>
              <span style="font-size: 10.5px; color: var(--text-subtle)">{{ day.day.slice(5) }}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="dash-two-col">
        <div class="card">
          <strong style="display: block; margin-bottom: 10px">{{ t('recentAdded') }}</strong>
          <div v-if="dashboard.recentAdded.length === 0" style="color: var(--text-subtle)">-</div>
          <div v-else style="display: flex; flex-direction: column; gap: 8px">
            <div
              v-for="item in dashboard.recentAdded"
              :key="item.id"
              class="paper-card"
              style="padding: 9px 11px"
              @click="emit('openPaper', item.id)"
            >
              <div style="font-weight: 600; font-size: 13.5px">{{ item.title }}</div>
              <div style="font-size: 12px; color: var(--text-muted); display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-top: 3px">
                <span>{{ item.venue || '-' }} {{ item.publicationYear ? `· ${item.publicationYear}` : '' }}</span>
                <span style="display: flex; gap: 4px; align-items: center">
                  <span v-if="item.venueRank" class="badge" :class="rankBadgeClass(item.venueRank)">{{ item.venueRank }}</span>
                  <span class="badge" :class="`badge-${item.processingStatus.toLowerCase()}`">{{ t(`status_${item.processingStatus}`) }}</span>
                </span>
              </div>
            </div>
          </div>
        </div>

        <div class="card">
          <strong style="display: block; margin-bottom: 10px">{{ t('recentRead') }}</strong>
          <div v-if="dashboard.recentRead.length === 0" style="color: var(--text-subtle)">-</div>
          <div v-else style="display: flex; flex-direction: column; gap: 8px">
            <div
              v-for="item in dashboard.recentRead"
              :key="item.id"
              class="paper-card"
              style="padding: 9px 11px"
              @click="emit('openPaper', item.id)"
            >
              <div style="font-weight: 600; font-size: 13.5px">{{ item.title }}</div>
              <div style="font-size: 12px; color: var(--text-muted); display: flex; justify-content: space-between; margin-top: 3px">
                <span>{{ t('pageWord') }} {{ item.currentPage }}{{ item.totalPages ? ` / ${item.totalPages}` : '' }} ({{ item.progressPercent }}%)</span>
                <span>{{ formatDate(item.lastReadAt) }}</span>
              </div>
              <div class="progress-track" style="margin-top: 6px; height: 5px">
                <div class="progress-fill" :style="{ width: `${item.progressPercent}%` }" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
