import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

/** Store exported prompts and user-supplied evidence in stable, ID-named folders. */
export class Workspace {
  readonly root: string;

  constructor(root: string) {
    mkdirSync(root, { recursive: true });
    this.root = realpathSync(resolve(root));
  }

  /** Resolve server-owned ID segments, rejecting traversal and existing links. */
  path(segments: string[]): string {
    let target = this.root;
    for (const segment of segments) {
      if (!/^[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9]+)?$/i.test(segment) ||
          /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(segment)) {
        throw new Error('Unsafe workspace path.');
      }
      target = join(target, segment);
      // lstat also detects broken links that existsSync would skip.
      try {
        if (lstatSync(target).isSymbolicLink()) throw new Error('Unsafe workspace link.');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return target;
  }

  /** Materialize a company or department folder without indexing user file names. */
  folder(segments: string[]): void {
    mkdirSync(this.path(segments), { recursive: true });
  }

  /** Atomically publish a generated file or a validated attachment. */
  write(segments: string[], data: string | Uint8Array): void {
    const target = this.path(segments);
    const folder = dirname(target);
    mkdirSync(folder, { recursive: true });
    const temp = join(folder, 'temp-' + randomUUID());
    try {
      writeFileSync(temp, data, { flag: 'wx' });
      renameSync(temp, target);
    } finally {
      if (existsSync(temp)) rmSync(temp);
    }
  }

  /** Read only the file addressed by server-controlled workspace segments. */
  read(segments: string[]): Buffer {
    return readFileSync(this.path(segments));
  }
}
