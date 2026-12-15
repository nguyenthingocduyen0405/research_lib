<script setup lang="ts">
import { ref } from 'vue';
import { api, ApiError, setToken } from '../services/api';
import { useI18n } from '../composables/useI18n';
import type { Lang, User } from '../types';

const emit = defineEmits<{
  authenticated: [user: User];
}>();

const { lang, langOptions, t, formatApiError, setLang } = useI18n();
const mode = ref<'login' | 'signup'>('login');
const email = ref('');
const password = ref('');
const name = ref('');
const loading = ref(false);
const errorMsg = ref('');

async function submit() {
  errorMsg.value = '';
  loading.value = true;
  try {
    const res =
      mode.value === 'login'
        ? await api.login({ email: email.value, password: password.value })
        : await api.signup({
            email: email.value,
            password: password.value,
            name: name.value,
            preferredLanguage: lang.value,
          });
    setToken(res.token);
    emit('authenticated', res.user);
  } catch (err) {
    if (err instanceof ApiError) {
      errorMsg.value = formatApiError(err.code, err.message);
    } else {
      errorMsg.value = t('networkError');
    }
  } finally {
    loading.value = false;
  }
}

function fillDemo() {
  mode.value = 'login';
  email.value = 'alice@researchhub.dev';
  password.value = 'research1234!';
}
</script>

<template>
  <div class="auth-page">
    <div class="auth-card card">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px">
        <div class="brand">
          <span class="brand-mark">R</span>
          <div>
            <div>{{ t('appTitle') }}</div>
            <div style="font-size: 12px; font-weight: 400; color: var(--text-subtle)">{{ t('appSubtitle') }}</div>
          </div>
        </div>
        <select
          class="select"
          style="width: auto; padding: 4px 8px; font-size: 12.5px"
          aria-label="Language"
          data-testid="auth-lang-select"
          :value="lang"
          @change="(e) => setLang((e.target as HTMLSelectElement).value as Lang)"
        >
          <option v-for="opt in langOptions" :key="opt.code" :value="opt.code">
            {{ opt.label }}
          </option>
        </select>
      </div>

      <div class="tabs" style="margin-bottom: 16px">
        <button class="tab-btn" :class="{ active: mode === 'login' }" @click="mode = 'login'; errorMsg = ''">
          {{ t('login') }}
        </button>
        <button class="tab-btn" :class="{ active: mode === 'signup' }" @click="mode = 'signup'; errorMsg = ''">
          {{ t('signup') }}
        </button>
      </div>

      <div v-if="errorMsg" class="alert alert-error" style="margin-bottom: 14px" data-testid="auth-error">
        <span>{{ errorMsg }}</span>
      </div>

      <form class="form-grid" @submit.prevent="submit">
        <div v-if="mode === 'signup'">
          <label class="field-label">{{ t('name') }}</label>
          <input v-model="name" class="input" type="text" required placeholder="Alice Kim" data-testid="auth-name" />
        </div>

        <div>
          <label class="field-label">{{ t('email') }}</label>
          <input
            v-model="email"
            class="input"
            type="email"
            required
            placeholder="alice@researchhub.dev"
            data-testid="auth-email"
          />
        </div>

        <div>
          <label class="field-label">{{ t('password') }}</label>
          <input
            v-model="password"
            class="input"
            type="password"
            required
            minlength="8"
            placeholder="••••••••"
            data-testid="auth-password"
          />
        </div>

        <button class="btn btn-primary" type="submit" :disabled="loading" data-testid="auth-submit">
          {{ loading ? '...' : mode === 'login' ? t('login') : t('signup') }}
        </button>
      </form>

      <div
        style="
          margin-top: 16px;
          padding-top: 12px;
          border-top: 1px solid var(--border);
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 8px;
          font-size: 12px;
          color: var(--text-subtle);
        "
      >
        <span>{{ t('demoAccountHint') }}</span>
        <button class="btn btn-sm" type="button" @click="fillDemo">{{ t('demoBtn') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.auth-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.auth-card {
  width: 100%;
  max-width: 420px;
  padding: 24px;
}
</style>
