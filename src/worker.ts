import { Config } from './config.js';
import { claimJobs, markFailed, markSuccess, JobRow } from './db.js';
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
      await encode(job.path);
      await markSuccess(job.id);
    } catch (e: any) {
      const willRetry = job.retries + 1 <= job.max_retries;
      await markFailed(job.id, String(e?.message || e), willRetry);
    } finally {
      this.inFlight -= 1;
    }
  }
}
