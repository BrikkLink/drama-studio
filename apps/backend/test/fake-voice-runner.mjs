#!/usr/local/bin/node
/**
 * FAUX exécutable vocal (phase 4.6) — tests uniquement. Il imite un exécutant « drama-voice/1 » (Kokoro, Piper…)
 * SANS aucun modèle : il fabrique un WAV synthétique (bip) dont la durée dépend du texte. Aucun réseau, aucun modèle.
 *
 * Il note chaque requête reçue dans /tmp/drama-fake-voice/requests.jsonl (preuve de ce qui a été transmis).
 * Marqueurs dans le texte :
 *   #slow      dépasse le délai (dort 30 s)        #crash     quitte avec le code 3
 *   #garbage   écrit un fichier qui n'est pas WAV  #empty     n'écrit aucun fichier
 *   #refuse    répond { ok:false, code:"content_refused" }
 *   #noreply   écrit le WAV mais aucune réponse JSON
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { raw += d; });
process.stdin.on("end", () => {
  let req;
  try { req = JSON.parse(raw); } catch { process.stdout.write(JSON.stringify({ ok: false, code: "invalid_params" }) + "\n"); process.exit(2); }
  mkdirSync("/tmp/drama-fake-voice", { recursive: true });
  appendFileSync("/tmp/drama-fake-voice/requests.jsonl", JSON.stringify({ ...req, argv: process.argv.slice(2), envKeys: Object.keys(process.env).sort(), cwd: process.cwd() }) + "\n");
  if (req.protocol !== "drama-voice/1" || typeof req.output !== "string" || typeof req.text !== "string") {
    process.stdout.write(JSON.stringify({ ok: false, code: "invalid_params" }) + "\n"); process.exit(2);
  }
  const t = req.text;
  if (t.includes("#slow")) { setTimeout(() => process.exit(0), 30000); return; }
  if (t.includes("#crash")) process.exit(3);
  if (t.includes("#refuse")) { process.stdout.write(JSON.stringify({ ok: false, code: "content_refused" }) + "\n"); process.exit(1); }
  if (t.includes("#empty")) { process.stdout.write(JSON.stringify({ ok: true }) + "\n"); process.exit(0); }
  if (t.includes("#garbage")) { writeFileSync(req.output, "ceci n'est pas un wav"); process.stdout.write(JSON.stringify({ ok: true }) + "\n"); process.exit(0); }
  // WAV PCM 16 bits mono 16 kHz : 0,2 s + 0,02 s par caractère (bip à 440 Hz, plus grave si speed < 1).
  const rate = 16000;
  const speed = typeof req.speed === "number" ? req.speed : (typeof req.length_scale === "number" ? 1 / req.length_scale : 1);
  const seconds = Math.min(20, (0.2 + t.length * 0.02) / speed);
  const n = Math.round(rate * seconds);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * speed * i) / rate) * 8000), i * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8); h.write("fmt ", 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
  writeFileSync(req.output, Buffer.concat([h, data]));
  if (t.includes("#noreply")) process.exit(0);
  process.stdout.write(JSON.stringify({ ok: true, durationSec: seconds }) + "\n");
});
