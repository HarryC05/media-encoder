import { realpathSync } from "fs";
import { normalize } from "path";
import { Config } from "./config.js";

export function asIndexPath( p: string ): string[] {
  let rp = p;

  try {
    rp = realpathSync.native(p);
  } catch {
    // If realpath fails, we just use the original path
  }

  const norm = normalize(rp);

  const outputDir = norm.replace(/\.[^.]+$/, Config.OUTPUT_EXT);

  return norm === outputDir ? [outputDir] : [norm, outputDir];
}