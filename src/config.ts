import { existsSync, mkdirSync } from 'fs';

const env = (k: string, d?: string) => process.env[k] ?? d ?? '';

export const Config = {
  PORT: Number(env('PORT', '8080')),
  MAX_WORKERS: Number(env('MAX_WORKERS', '4')),
  FFMPEG_THREADS: Number(env('FFMPEG_THREADS', '4')),
  JOB_MAX_RETRIES: Number(env('JOB_MAX_RETRIES', '2')),
  STABILISE_SEC: Number(env('STABILISE_SEC', '20')),
  RESCAN_INTERVAL_SEC: Number(env('RESCAN_INTERVAL_SEC', '3600')),
  WATCH_DIRS: env('WATCH_DIRS', '').split(/[\n,]+/).map(s => s.trim()).filter(Boolean),
  EXCLUDE_GLOB: env('EXCLUDE_GLOB', '*.tmp.mkv').split(',').map(s => s.trim()).filter(Boolean),
  VIDEO_CRF: Number(env('VIDEO_CRF', '20')),
  VIDEO_PRESET: env('VIDEO_PRESET', 'veryfast'),
  VIDEO_CODEC_POLICY: env('VIDEO_CODEC_POLICY', 'auto') as 'auto' | 'h264' | 'h265' | 'hevc',
  AUDIO_PREFERRED_LANG: env('AUDIO_PREFERRED_LANG', 'eng').trim().toLowerCase(),
  HEVC_ONLY_FOR_4K: env('HEVC_ONLY_FOR_4K', 'true') === 'true',
  HEVC_MIN_BITRATE_MBPS: Number(env('HEVC_MIN_BITRATE_MBPS', '10')),
  ENABLE_X264_FALLBACK: env('ENABLE_X264_FALLBACK', 'true') === 'true',
  TELEGRAM_BOT_TOKEN: env('TELEGRAM_BOT_TOKEN') || undefined,
  TELEGRAM_CHAT_ID: env('TELEGRAM_CHAT_ID') || undefined,
  DB_DRIVER: env('DB_DRIVER', 'postgres') as 'postgres' | 'sqlite',
  DATABASE_URL: env('DATABASE_URL'),
  OUTPUT_EXT: env('OUTPUT_EXT', '.mkv'),
  LOG_DIR: env('LOG_DIR', '/app/logs'),
};

export function ensureDirs() {
  if (!existsSync('/app/logs')) mkdirSync('/app/logs', { recursive: true });
  if (!existsSync('/app/db')) mkdirSync('/app/db', { recursive: true });
}
