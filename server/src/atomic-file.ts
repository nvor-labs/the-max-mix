import { rename, rm, writeFile } from 'node:fs/promises';

/**
 * Replaces `file`'s content with `content`, readable as `mode`: written and flushed to disk beside it, then moved over
 * it, so a reader or a power cut never finds half a file. The folder must exist.
 */
export async function writeAtomic(file: string, content: string, { mode }: { mode: number }): Promise<void> {
  const temporary = `${file}.tmp`;
  // A file left there by a write cut short would keep its own mode, and a link there would be written through.
  await rm(temporary, { force: true });
  await writeFile(temporary, content, { mode, flush: true, flag: 'wx' });
  await rename(temporary, file);
}
