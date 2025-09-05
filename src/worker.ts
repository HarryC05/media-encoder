import { statSync } from 'fs';
import { Config } from './config.js';
import { claimJobs, markFailed, markSuccess, JobRow, markSuccessByPath } from './db.js';
import { encode } from './ffmpeg.js';

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

export class Worker {
  private stopping = false;
  private inFlight = 0;

  start() {
    // start dispatcher and periodic rescanner in main
    this.loop();
  }

  stop() { this.stopping = true; }

  private async loop() {
    while (!this.stopping) {
      const slots = Config.MAX_WORKERS - this.inFlight;
      if (slots > 0) {
        const jobs = await claimJobs(slots);
        for (const j of jobs) this.runJob(j);
      }
      await sleep(2000);
    }
  }

  private async runJob(job: JobRow) {
    this.inFlight += 1;
    try {
      const outPath = await encode(job.path);
      let size = 0, mtime = 0;
      try {
        const st = statSync(outPath);
        size = st.size;
        mtime = st.mtimeMs / 1000;
      } catch {}
      await markSuccessByPath(outPath, size, mtime);
    } catch (e: any) {
      const willRetry = job.retries + 1 <= job.max_retries;
      await markFailed(job.id, String(e?.message || e), willRetry, job.path);
    } finally {
      this.inFlight -= 1;
    }
  }
}
