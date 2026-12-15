/**
 * Export PDF du storyboard — texte seul (structure, mise en scène, répliques, continuité).
 * Polices standard PDF (Helvetica, encodage WinAnsi) : aucun fichier de police, aucune image, aucun réseau.
 * Les caractères hors WinAnsi sont remplacés par un équivalent lisible plutôt que de produire du charabia.
 */
import PDFDocument from "pdfkit";
import {
  BEAT_KIND_LABELS, CAMERA_HEIGHT_LABELS, CAMERA_MOVEMENT_LABELS, SCREEN_POSITION_LABELS, SHOT_SIZE_LABELS,
  SHOT_STATUS_LABELS, SHOT_TRANSITION_LABELS, type ContinuityWarning, type ShotInfo,
} from "@drama/shared";

export interface StoryboardDoc {
  exportedAt: string;
  project: { name: string | null };
  episode: { number: number; title: string; season: number };
  bible: { name: string; version?: number } | null;
  sequences: Array<{ position: number; title: string; description: string | null;
    scenes: Array<{ position: number; title: string; description: string | null; environment: string | null; shots: ShotInfo[] }> }>;
  continuity: ContinuityWarning[];
}

/** Caractères acceptés par WinAnsi (Latin-1 + quelques signes typographiques). */
const EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
const REPLACE: Record<string, string> = { "→": "->", "←": "<-", "≥": ">=", "≤": "<=", "×": "x", "✓": "v", "·": "·", " ": " ", " ": " ", "Ł": "L", "ł": "l", "Đ": "D", "đ": "d" };
export function winAnsi(s: string): string {
  let out = "";
  for (const ch of s.normalize("NFC")) {
    const c = ch.codePointAt(0)!;
    if (REPLACE[ch] !== undefined) out += REPLACE[ch];
    else if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || EXTRA.has(ch) || ch === "\n") out += ch;
    else if (ch === "\t") out += " ";
    else {
      const base = ch.normalize("NFD").replace(/[̀-ͯ]/g, "");
      out += base && [...base].every((b) => b.codePointAt(0)! < 0x7f) ? base : "?";
    }
  }
  return out;
}

const ORANGE = "#C8501E"; const DARK = "#1C1C1C"; const MUTED = "#666666";
const sec = (ms: number) => `${(ms / 1000).toFixed(1).replace(".", ",")} s`;

export function storyboardPdf(doc: StoryboardDoc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: "A4", margin: 48, info: { Title: winAnsi(`Storyboard ${doc.episode.title}`), Producer: "Drama Studio AI", Creator: "Drama Studio AI" } });
    const chunks: Buffer[] = [];
    pdf.on("data", (c: Buffer) => chunks.push(c));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
    const t = (s: string) => winAnsi(s);
    const width = pdf.page.width - 96;

    pdf.fillColor(ORANGE).font("Helvetica-Bold").fontSize(9).text("DRAMA STUDIO AI · STORYBOARD");
    pdf.moveDown(0.3).fillColor(DARK).fontSize(20).text(t(`S${doc.episode.season}E${doc.episode.number} · ${doc.episode.title}`));
    pdf.font("Helvetica").fontSize(10).fillColor(MUTED)
      .text(t(`Série : ${doc.project.name ?? "-"}   ·   Bible : ${doc.bible ? doc.bible.name + (doc.bible.version ? ` v${doc.bible.version}` : "") : "aucune validée"}`))
      .text(t(`Exporté le ${new Date(doc.exportedAt).toLocaleString("fr-BE", { timeZone: "Europe/Brussels" })}`));
    const shotCount = doc.sequences.reduce((n, s) => n + s.scenes.reduce((m, sc) => m + sc.shots.length, 0), 0);
    const total = doc.sequences.reduce((n, s) => n + s.scenes.reduce((m, sc) => m + sc.shots.reduce((k, sh) => k + sh.durationMs, 0), 0), 0);
    pdf.text(t(`${doc.sequences.length} séquence(s) · ${shotCount} plan(s) · durée prévue ${sec(total)}`));
    if (shotCount === 0) pdf.moveDown().fillColor(DARK).text("Aucun plan dans cet épisode.");

    let n = 0;
    for (const sq of doc.sequences) {
      pdf.moveDown(1).fillColor(ORANGE).font("Helvetica-Bold").fontSize(14).text(t(`Séquence ${sq.position} — ${sq.title}`));
      if (sq.description) pdf.font("Helvetica").fontSize(10).fillColor(MUTED).text(t(sq.description));
      for (const sc of sq.scenes) {
        pdf.moveDown(0.6).fillColor(DARK).font("Helvetica-Bold").fontSize(12).text(t(`Scène ${sc.position} — ${sc.title}${sc.environment ? `  (${sc.environment})` : ""}`));
        if (sc.description) pdf.font("Helvetica").fontSize(10).fillColor(MUTED).text(t(sc.description));
        for (const sh of sc.shots) {
          n += 1;
          if (pdf.y > pdf.page.height - 140) pdf.addPage();
          const y = pdf.y + 6;
          pdf.moveTo(48, y).lineTo(48 + width, y).strokeColor("#DDDDDD").lineWidth(0.5).stroke();
          pdf.y = y + 6;
          pdf.fillColor(DARK).font("Helvetica-Bold").fontSize(11)
            .text(t(`Plan ${n} · ${sh.title}`), { continued: true })
            .font("Helvetica").fillColor(MUTED).fontSize(9).text(t(`   ${sec(sh.durationMs)} · ${SHOT_STATUS_LABELS[sh.status]}`));
          pdf.fontSize(9).fillColor(DARK).text(t([
            SHOT_SIZE_LABELS[sh.shotSize], CAMERA_MOVEMENT_LABELS[sh.cameraMovement], CAMERA_HEIGHT_LABELS[sh.cameraHeight],
            sh.lens ? `objectif ${sh.lens}` : null, `entrée : ${SHOT_TRANSITION_LABELS[sh.transitionIn]}`, sh.timeOfDay, sh.weather,
          ].filter(Boolean).join(" · ")));
          if (sh.description) pdf.fillColor(DARK).fontSize(10).text(t(sh.description));
          if (sh.characters.length) pdf.fontSize(9).fillColor(MUTED).text(t("Personnages : " + sh.characters.map((c) =>
            [c.name, SCREEN_POSITION_LABELS[c.screenPosition], c.outfitName, c.expressionName].filter(Boolean).join(", ")).join(" ; ")));
          for (const b of sh.beats) {
            const who = sh.characters.find((c) => c.characterId === b.characterId)?.name;
            if (b.line) pdf.fontSize(10).fillColor(DARK).text(t(`${who ?? "?"} : « ${b.line.text} »${b.line.delivery ? `  (${b.line.delivery})` : ""}`), { indent: 12 });
            else pdf.fontSize(9).fillColor(MUTED).text(t(`${BEAT_KIND_LABELS[b.kind]}${who ? ` (${who})` : ""}${b.description ? ` : ${b.description}` : ""}`), { indent: 12 });
          }
          if (sh.continuityNote) pdf.fontSize(9).fillColor(MUTED).text(t(`Continuité : ${sh.continuityNote}`));
        }
      }
    }
    if (doc.continuity.length) {
      pdf.moveDown(1).fillColor(ORANGE).font("Helvetica-Bold").fontSize(12).text("Points de continuité");
      for (const w of doc.continuity) pdf.font("Helvetica").fontSize(9).fillColor(DARK).text(t(`• ${w.level === "error" ? "Erreur" : w.level === "warning" ? "Attention" : "Info"} : ${w.message}`));
    }
    pdf.end();
  });
}
