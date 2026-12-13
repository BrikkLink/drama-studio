import { PageHeader } from "../components/PageHeader";
import type { Section } from "../lib/sections";

/** Section prévue mais pas encore construite : pas de faux écran, on le dit clairement. */
export function ComingSoonPage({ section }: { section: Section }) {
  return (
    <>
      <PageHeader title={section.label} />
      <div className="card flex flex-col items-center gap-3 py-10 text-center">
        <section.icon size={40} className="text-brand-2" />
        <p className="text-lg font-semibold">Non disponible pour l'instant</p>
        <p className="max-w-md text-muted">Cette section sera construite en phase {section.phase} du plan de développement.</p>
      </div>
    </>
  );
}
