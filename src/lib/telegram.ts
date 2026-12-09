import { applyThemeToDocument, getSavedThemePreference, type ThemeMode } from './theme.ts';

interface TelegramWebAppHaptic {
  impactOccurred?: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
  notificationOccurred?: (type: 'error' | 'success' | 'warning') => void;
  selectionChanged?: () => void;
}

interface TelegramWebAppInstance {
  initData?: string;
  platform?: string;
  colorScheme?: 'light' | 'dark';
  ready?: () => void;
  expand?: () => void;
  openTelegramLink?: (url: string) => void;
  HapticFeedback?: TelegramWebAppHaptic;
  onEvent?: (eventType: string, callback: () => void) => void;
  offEvent?: (eventType: string, callback: () => void) => void;
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebAppInstance;
    };
  }
}

let cachedInitData = '';

function extractInitDataFromHash(): string {
  if (typeof window === 'undefined') return '';
  try {
    const hash = window.location.hash.replace(/^#/, '');
    if (!hash) return '';
    const params = new URLSearchParams(hash);
    return params.get('tgWebAppData') || '';
  } catch {
    return '';
  }
}

export function getTelegramWebApp(): TelegramWebAppInstance | null {
  if (typeof window === 'undefined') return null;
  return window.Telegram?.WebApp ?? null;
}

export function getTelegramInitData(): string {
  const fromSdk = getTelegramWebApp()?.initData?.trim();
  if (fromSdk) {
    cachedInitData = fromSdk;
    return fromSdk;
  }

  if (cachedInitData) {
    return cachedInitData;
  }

  const fromHash = extractInitDataFromHash().trim();
  if (fromHash) {
    cachedInitData = fromHash;
    return fromHash;
  }

  return '';
}

/**
 * Returns true only when actually launched inside a Telegram Mini App client
 * (telegram-web-app.js defines window.Telegram.WebApp even in regular browsers,
 * with empty initData and platform === 'unknown').
 */
export function isInsideTelegramMiniApp(): boolean {
  if (getTelegramInitData().length > 0) {
    return true;
  }
  const platform = getTelegramWebApp()?.platform;
  return Boolean(platform && platform !== 'unknown');
}

export function initTelegramMiniApp(onThemeSync?: (theme: ThemeMode) => void): () => void {
  const tg = getTelegramWebApp();
  if (!tg) return () => {};

  // Eagerly cache initData from SDK or URL hash on initial mount
  getTelegramInitData();

  try {
    tg.ready?.();
    tg.expand?.();
  } catch {
    // Ignore outside Telegram
  }

  const syncTheme = () => {
    if (getSavedThemePreference()) {
      return;
    }
    if (tg.colorScheme === 'dark' || tg.colorScheme === 'light') {
      applyThemeToDocument(tg.colorScheme);
      onThemeSync?.(tg.colorScheme);
    }
  };

  if (isInsideTelegramMiniApp()) {
    syncTheme();
    tg.onEvent?.('themeChanged', syncTheme);
    return () => {
      tg.offEvent?.('themeChanged', syncTheme);
    };
  }

  return () => {};
}

export function hapticSelect(): void {
  if (!isInsideTelegramMiniApp()) return;
  try {
    getTelegramWebApp()?.HapticFeedback?.selectionChanged?.();
  } catch {
    // Ignore
  }
}

export function hapticNotify(type: 'success' | 'warning' | 'error'): void {
  if (!isInsideTelegramMiniApp()) return;
  try {
    getTelegramWebApp()?.HapticFeedback?.notificationOccurred?.(type);
  } catch {
    // Ignore
  }
}
