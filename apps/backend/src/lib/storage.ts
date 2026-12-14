import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, access } from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Stockage de fichiers adressé par contenu (SHA-256).
 * Un fichier stocké n'est JAMAIS réécrit : même contenu = même clé.
 * Interface prévue pour un futur driver S3 / Object Storage.
 */
export interface StorageDriver {
  /** Écrit un flux dans une zone temporaire, renvoie chemin, hash et taille. */
  writeTemp(stream: Readable): Promise<{ tempPath: string; sha256: string; size: number }>;
  /** Déplace un fichier temporaire vers son emplacement définitif. Idempotent. */
  commit(tempPath: string, sha256: string): Promise<string>;
  discard(tempPath: string): Promise<void>;
  open(key: string): Readable;
  size(key: string): Promise<number>;
}

export class LocalStorage implements StorageDriver {
  constructor(private root: string) {}

  async init() {
    await mkdir(path.join(this.root, "tmp"), { recursive: true });
    await mkdir(path.join(this.root, "blobs"), { recursive: true });
  }

  async writeTemp(stream: Readable) {
    const tempPath = path.join(this.root, "tmp", randomUUID());
    const hasher = createHash("sha256");
    let size = 0;
    const tap = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        hasher.update(chunk);
        size += chunk.length;
        cb(null, chunk);
      },
    });
    try {
      await pipeline(stream, tap, createWriteStream(tempPath, { flags: "wx" }));
    } catch (err) {
      await rm(tempPath, { force: true });
      throw err;
    }
    return { tempPath, sha256: hasher.digest("hex"), size };
  }

  async commit(tempPath: string, sha256: string) {
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("hash invalide");
    const key = `blobs/${sha256.slice(0, 2)}/${sha256.slice(2, 4)}/${sha256}`;
    const dest = this.resolve(key);
    await mkdir(path.dirname(dest), { recursive: true });
    const exists = await access(dest).then(() => true, () => false);
    if (exists) await rm(tempPath, { force: true }); // contenu identique déjà présent
    else await rename(tempPath, dest);
    return key;
  }

  async discard(tempPath: string) {
    await rm(tempPath, { force: true });
  }

  open(key: string) {
    return createReadStream(this.resolve(key));
  }

  async size(key: string) {
    return (await stat(this.resolve(key))).size;
  }

  /** Empêche toute sortie du dossier de stockage. */
  /** Chemin LOCAL en lecture seule d'un fichier stocké (lu par FFmpeg, jamais écrit). */
  pathOf(key: string) {
    return this.resolve(key);
  }

  private resolve(key: string) {
    if (!/^blobs\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{64}$/.test(key)) throw new Error("clé de stockage invalide");
    return path.join(this.root, key);
  }
}
