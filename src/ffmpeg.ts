// ffmpeg.ts — resilient CPU-only encoder with policy-based codec selection.
// - HD -> x264 by default; 4K/high-bitrate -> x265
// - unique tmp per attempt, timeout, per-attempt logs, safe cleanup, x264 fallback

import { Config } from './config.js';
import { spawn } from 'child_process';
import { statSync, unlinkSync, createWriteStream } from 'fs';
import path from 'path';

// Normalise common broadcast framerates down to friendly values if present
const VIDEO_NORMALISE: Record<number, number> = { 50.0: 25, 60.0: 30, 59.94: 29.97 };

// ---------- helpers ----------

async function run(cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string; }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let out = ''; let err = '';
    p.stdout.on('data', d => out += d.toString());
    p.stderr.on('data', d => err += d.toString());
    p.on('error', reject);
    p.on('close', code => resolve({ code: code ?? 1, stdout: out, stderr: err }));
  });
}

// Run ffmpeg with a timeout; SIGTERM then SIGKILL if needed.
// Also tee stdout/stderr to a per-attempt log file.
async function runFfmpeg(args: string[], logFile: string, timeoutMs = 2 * 60 * 60 * 1000) {
  return new Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }>((resolve, reject) => {
    const p = spawn('ffmpeg', args);
    let out = ''; let err = ''; let finished = false;
    const lf = createWriteStream(logFile, { flags: 'a' });
    const write = (s: string) => { try { lf.write(s); } catch {} };

    const end = (res: { code: number; stdout: string; stderr: string; timedOut: boolean }) => {
      if (!finished) {
        finished = true;
        try { lf.end(); } catch {}
        clearTimeout(timer);
        resolve(res);
      }
    };

    p.stdout.on('data', d => { const s = d.toString(); out += s; write(s); });
    p.stderr.on('data', d => { const s = d.toString(); err += s; write(s); });
    p.on('error', e => { if (!finished) { try { lf.end(); } catch {}; clearTimeout(timer); reject(e); } });
    p.on('close', code => end({ code: code ?? 1, stdout: out, stderr: err, timedOut: false }));

    const timer = setTimeout(() => {
      try { p.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 15000);
      end({ code: 137, stdout: out, stderr: err || 'ffmpeg timeout', timedOut: true });
    }, timeoutMs);
  });
}

export async function ffprobe(pathStr: string) {
  const { code, stdout, stderr } = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', pathStr]);
  if (code !== 0) throw new Error(stderr || 'ffprobe failed');
  return JSON.parse(stdout);
}

function fpsOf(streams: any[]): number | undefined {
  const v = streams.find(s => s.codec_type === 'video');
  const r: string | undefined = v?.r_frame_rate || v?.avg_frame_rate;
  if (!r || r === '0/0') return undefined;
  const [num, den] = r.split('/').map(Number);
  if (!den) return undefined;
  return Math.round((num / den) * 100) / 100;
}

// Decide whether we should use HEVC (x265) for this source.
// Policy: auto | h264 | h265 | hevc, plus 4K-only and min bitrate threshold.
function decideHevc(srcPath: string, width: number, height: number, bitrateMbps?: number) {
  const p = (Config.VIDEO_CODEC_POLICY ?? 'auto').toLowerCase();
  if (p === 'h264') return false;
  if (p === 'hevc' || p === 'h265') return true;

  const is4kByDims = width >= 3840 || height >= 2160;
  const is4kByPath = /(^|\/)(movies-?4k|.*4k.*)(\/|$)/i.test(srcPath);
  const is4k = is4kByDims || is4kByPath;
  const highBitrate = (bitrateMbps ?? 0) >= (Config.HEVC_MIN_BITRATE_MBPS ?? 10);

  if (Config.HEVC_ONLY_FOR_4K) {
    return is4k ? true : highBitrate; // allow very high-bitrate HD as HEVC
  }
  return is4k || highBitrate;
}

// ---------- command builder ----------

export async function buildFfmpegCmd(src: string, attemptTag?: string): Promise<string[]> {
  const meta = await ffprobe(src);
  const streams = meta.streams || [];
  const v = streams.find((s: any) => s.codec_type === 'video');
  const videoCodec = v?.codec_name as string | undefined;
  const width = Number(v?.width ?? 0);
  const height = Number(v?.height ?? 0);
  const bitrate = Number(v?.bit_rate ?? 0) / 1_000_000; // Mbps if present
  const fpsIn = fpsOf(streams);
  const fpsOut = fpsIn ? VIDEO_NORMALISE[Number(fpsIn.toFixed(2))] : undefined;

  const args: string[] = ['-hide_banner', '-loglevel', 'error', '-i', src];

  // If already HEVC, copy video to avoid re-encode.
  if (videoCodec === 'hevc') {
    args.push('-map', '0:v:0', '-c:v', 'copy');
  } else {
    if (fpsOut) args.push('-r', String(fpsOut));
    args.push('-map', '0:v:0');
    const wantHevc = decideHevc(src, width, height, bitrate);

    if (wantHevc) {
      args.push(
        '-c:v', 'libx265',
        '-crf', String(Config.VIDEO_CRF),
        '-preset', Config.VIDEO_PRESET,
        '-x265-params', 'log-level=info'
      );
    } else {
      args.push(
        '-c:v', 'libx264',
        '-crf', String(Config.VIDEO_CRF),
        '-preset', Config.VIDEO_PRESET
      );
    }
  }

  // -------- Audio handling --------
  // Downmix the preferred-language audio track (AUDIO_PREFERRED_LANG, default
  // English) to stereo AAC and mark it default; fall back to the first audio
  // track when none matches. A stereo AAC default is kept deliberately — some
  // Plex clients error rather than gracefully falling back when the default
  // track isn't direct-playable.
  const audioStreams = streams
    .map((s: any, i: number) => ({
      i,
      codec: s.codec_name,
      type: s.codec_type,
      channels: Number(s.channels ?? 0),
      lang: (s.tags?.language || '').toLowerCase(),
    }))
    .filter((s: any) => s.type === 'audio');

  if (!audioStreams.length) {
    // Some sources truly have no audio; continue without adding an audio stream.
  } else {
    const preferred = Config.AUDIO_PREFERRED_LANG;
    const downmixIndex = (
      (preferred && audioStreams.find((s: any) => s.lang === preferred)) || audioStreams[0]
    ).i;
    // Robust downmix across 5.1/7.1/Atmos layouts without fragile channel math
    const aArgs = [
      '-map', `0:${downmixIndex}`, '-ac', '2',
      '-c:a:0', 'aac', '-b:a:0', '192k',
      '-disposition:a:0', 'default',
      '-metadata:s:a:0', 'title=Stereo AAC (Downmix)'
    ];
    args.push(...aArgs);

    // Copy any other audio streams as-is (preserve extra tracks), labelling
    // each clearly by codec/channel count so they're easy to pick manually
    // in Plex when you want the full surround/Atmos mix.
    let outAudioIdx = 1;
    for (const s of audioStreams) {
      if (s.i === downmixIndex) continue;
      const label = `${(s.codec || 'audio').toUpperCase()}${s.channels ? ` ${s.channels}ch` : ''}`;
      args.push(
        '-map', `0:${s.i}`, `-c:a:${outAudioIdx}`, 'copy',
        // clear any default flag inherited from the source so only the downmix is default
        `-disposition:a:${outAudioIdx}`, '0',
        `-metadata:s:a:${outAudioIdx}`, `title=${label}`
      );
      outAudioIdx += 1;
    }
  }

  // -------- Subtitles (Matroska-safe) --------
  // Only mux codecs MkV handles well; transcode mov_text->srt; skip the rest.
  const mkvOk = new Set(['subrip', 'ass', 'ssa', 'hdmv_pgs_subtitle', 'dvd_subtitle', 'webvtt']);
  streams.forEach((s: any, i: number) => {
    if (s.codec_type !== 'subtitle') return;

    const lang = (s.tags?.language || '').toLowerCase();

    // keep English if tagged; extend here if you want more languages
    if (lang && lang !== 'eng') return;

    const c = (s.codec_name || '').toLowerCase();

    if (c === 'mov_text') {
      args.push('-map', `0:${i}`, '-c:s', 'srt');
    } else if (mkvOk.has(c)) {
      args.push('-map', `0:${i}`, '-c:s', 'copy');
    } else {
      // skip unsupported subtitle types to avoid "codec 0 not supported"
    }
  });

  // Drop any 'data' streams (e.g., teletext, 608/708) that can break mkv muxing
  args.push('-map', '-0:d?');

  // For MP4 you'd add: args.push('-movflags', '+faststart');

  // Honour optional threads hint for libx264 (libx265 mostly manages its own pools)
  if (Number.isFinite(Config.FFMPEG_THREADS) && Config.FFMPEG_THREADS > 0) {
    args.push('-threads', String(Config.FFMPEG_THREADS));
  }

  return args;
}

// ---------- main encode ----------

export async function encode(src: string): Promise<string> {
  // Unique tmp per attempt to avoid collisions with previous 0-byte tmps
  const base = src.split('/').pop()!.replace(/\.[^.]+$/, '');
  const uniq = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmp = `/tmp/${base}.tmp-${uniq}${Config.OUTPUT_EXT}`;
  const logDir = Config.LOG_DIR || path.join(process.cwd(), 'logs');
  const log = path.join(logDir, `${base}.attempt-${uniq}.log`);
  const out = src.replace(/\.[^.]+$/, Config.OUTPUT_EXT);

  const args = await buildFfmpegCmd(src, uniq);

  const started = Date.now();
  let { code, stderr, timedOut } = await runFfmpeg([...args, tmp], log);

  if (code !== 0) {
    const early = (Date.now() - started) < 60_000;
    const usedHevc = args.includes('libx265');
    const canFallback = (Config.ENABLE_X264_FALLBACK ?? true) && usedHevc && early;

    if (canFallback) {
      // Retry once with x264 to keep the queue flowing
      // Remove both '-x265-params' and its value from the args array
      const x264Args = [];
      for (let i = 0; i < args.length; i++) {
        if (args[i] === 'libx265') {
          x264Args.push('libx264');
        } else if (args[i] === '-x265-params') {
          i++; // skip the value as well
        } else {
          x264Args.push(args[i]);
        }
      }
      const r2 = await runFfmpeg([...x264Args, tmp], log);
      code = r2.code; stderr = r2.stderr; timedOut = r2.timedOut;
    }

    if (code !== 0) {
      try { unlinkSync(tmp); } catch {}
      throw new Error((timedOut ? 'timeout: ' : '') + (stderr || 'ffmpeg failed'));
    }
  }

  // Never promote an empty file
  let sz = 0;
  try { sz = statSync(tmp).size; } catch {}
  if (sz <= 0) {
    try { unlinkSync(tmp); } catch {}
    throw new Error('ffmpeg produced empty output');
  }

  // Atomic promote: delete source, then move tmp to destination
  const { code: mvCode } = await run('sh', ['-c', `rm -f ${JSON.stringify(src)} && mv ${JSON.stringify(tmp)} ${JSON.stringify(out)}`]);
  if (mvCode !== 0) throw new Error('failed to replace output file');

  return out;
}
