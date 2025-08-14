import { Config } from './config.js';
import { spawn } from 'child_process';

const VIDEO_NORMALISE: Record<number, number> = { 50.0: 25, 60.0: 30, 59.94: 29.97 };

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

export async function ffprobe(path: string) {
  const { code, stdout, stderr } = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', path]);
  if (code !== 0) throw new Error(stderr || 'ffprobe failed');
  return JSON.parse(stdout);
}

function fpsOf(streams: any[]): number | undefined {
  const v = streams.find(s => s.codec_type === 'video');
  const r: string | undefined = v?.r_frame_rate || v?.avg_frame_rate;
  if (!r || r === '0/0') return undefined;
  const [num, den] = r.split('/').map(Number); if (!den) return undefined;
  return Math.round((num / den) * 100) / 100;
}

export async function buildFfmpegCmd(src: string): Promise<string[]> {
  const meta = await ffprobe(src);
  const streams = meta.streams || [];
  const v = streams.find((s: any) => s.codec_type === 'video');
  const videoCodec = v?.codec_name as string | undefined;
  const fpsIn = fpsOf(streams);
  const fpsOut = fpsIn ? VIDEO_NORMALISE[Number(fpsIn.toFixed(2))] : undefined;

  const args: string[] = ['-hide_banner', '-loglevel', 'error', '-i', src];

  if (videoCodec === 'hevc') {
    args.push('-map', '0:v:0', '-c:v', 'copy');
  } else {
    args.push('-map', '0:v:0');
    if (fpsOut) args.push('-r', String(fpsOut));
    args.push('-c:v', 'libx265', '-crf', String(Config.VIDEO_CRF), '-preset', Config.VIDEO_PRESET);
  }

  // Audio: pick first non-AAC to downmix, else first audio
  const audioStreams = streams
    .map((s: any, i: number) => ({ i, codec: s.codec_name, type: s.codec_type }))
    .filter((s: any) => s.type === 'audio');

  if (!audioStreams.length) throw new Error('No audio streams found');

  const downmixIndex = (audioStreams.find((s: any) => s.codec !== 'aac') ?? audioStreams[0]).i;

  args.push(
    '-map', `0:${downmixIndex}`,
    '-filter:a:0', 'pan=stereo|FL=0.6*FL+0.4*FC+0.1*BL+0.1*SL|FR=0.6*FR+0.4*FC+0.1*BR+0.1*SR',
    '-c:a:0', 'aac', '-b:a:0', '192k', '-disposition:a:0', 'default',
    '-metadata:s:a:0', 'title=Stereo AAC (Downmix)'
  );

  let outAudioIdx = 1;
  for (const s of audioStreams) {
    if (s.i === downmixIndex) continue;
    args.push('-map', `0:${s.i}`, `-c:a:${outAudioIdx}`, 'copy');
    outAudioIdx += 1;
  }

  // English subs: copy SRT; convert mov_text to srt
  streams.forEach((s: any, i: number) => {
    if (s.codec_type === 'subtitle' && s.tags?.language === 'eng') {
      args.push('-map', `0:${i}`);
      args.push('-c:s', s.codec_name === 'mov_text' ? 'srt' : 'copy');
    }
  });

  args.push('-threads', String(Config.FFMPEG_THREADS));
  return args;
}

export async function encode(src: string): Promise<string> {
  const tmp = `/tmp/${src.split('/').pop()!.replace(/\.[^.]+$/, '')}.tmp${Config.OUTPUT_EXT}`;
  const out = src.replace(/\.[^.]+$/, Config.OUTPUT_EXT);
  const args = await buildFfmpegCmd(src);
  const { code, stderr } = await run('ffmpeg', [...args, tmp]);
  if (code !== 0) throw new Error(stderr || 'ffmpeg failed');

  // Replace original
  const { code: rmCode } = await run('sh', ['-c', `rm -f ${JSON.stringify(src)} && mv ${JSON.stringify(tmp)} ${JSON.stringify(out)}`]);
  if (rmCode !== 0) throw new Error('failed to replace output file');
  return out;
}
