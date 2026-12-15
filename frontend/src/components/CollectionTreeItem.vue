<script setup lang="ts">
import type { CollectionItem } from '../types';
import { useI18n } from '../composables/useI18n';

const { t } = useI18n();

defineProps<{
  node: CollectionItem;
  activeId: number | null;
  depth?: number;
}>();

const emit = defineEmits<{
  select: [id: number];
  edit: [item: CollectionItem];
}>();
</script>

<template>
  <div>
    <div
      class="nav-item"
      :class="{ active: activeId === node.id }"
      :style="{ paddingLeft: `${10 + (depth || 0) * 14}px` }"
      @click="emit('select', node.id)"
    >
      <span style="display: flex; align-items: center; gap: 7px; min-width: 0">
        <span
          :style="{
            width: '8px',
            height: '8px',
            borderRadius: '50%',
            background: node.color || '#2563eb',
            flexShrink: 0,
          }"
        />
        <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">{{ node.name }}</span>
      </span>
      <span style="display: flex; align-items: center; gap: 4px">
        <span class="nav-count">{{ node.paperCount }}</span>
        <button
          class="btn btn-ghost btn-sm"
          style="padding: 1px 4px; font-size: 11px"
          data-testid="edit-collection-btn"
          :title="t('editCollection')"
          @click.stop="emit('edit', node)"
        >
          ✎
        </button>
      </span>
    </div>
    <template v-if="node.children && node.children.length > 0">
      <CollectionTreeItem
        v-for="child in node.children"
        :key="child.id"
        :node="child"
        :active-id="activeId"
        :depth="(depth || 0) + 1"
        @select="(id) => emit('select', id)"
        @edit="(item) => emit('edit', item)"
      />
    </template>
  </div>
</template>
