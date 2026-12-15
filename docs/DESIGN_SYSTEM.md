# Design system v2 — « Dark Cinematic Glass »

Source : `apps/web/src/index.css`, `components/Ambience.tsx`, `components/Layout.tsx`, `components/ui.tsx`.
Les noms historiques (`ink`, `panel`, `line`, `brand`, `cream`, `muted`) sont gardés : tous les écrans suivent.

## Principe
Du vrai verre n'existe que s'il y a de la lumière derrière. Le fond est donc vivant (trois halos qui dérivent :
braise, indigo, champagne, + grain + vignette), et les surfaces le floutent.

## Couleurs
| Jeton | Valeur | Usage |
|---|---|---|
| `night` | `#050407` | fond |
| `ink` | `#0a0910` | champs, fonds pleins |
| `brand` | `#ff6a2b` | braise : actions principales, état actif |
| `brand-2` | `#ffa060` | ambre clair : icônes, liens, accents de texte |
| `ember` | `#c9361a` | rouge profond des halos |
| `gold` | `#f1dfb8` | champagne : second accent, dégradé des titres |
| `cream` / `muted` | `#f7f2ea` / `#a39b93` | texte principal / secondaire |
| `line` / `line-2` | blanc 8 % / 14 % | séparations |
Actions rapides teintées : braise, champagne, indigo `130 140 255`, menthe `95 210 170`.

## Matériau verre
- `card` : dégradé blanc 7,5 → 2 → 3,5 %, `backdrop-filter: blur(18px) saturate(160%)`, rayon 28 px.
- `glass` (barres, tiroirs, fenêtres) : teinte sombre 66–74 %, flou 28 px, saturation 170 %.
- `glass-edge` : **vraie bordure en dégradé** (pseudo-élément masqué) — blanc 30 % en haut, presque rien au milieu, reflet ambre 20 % en bas.
- Ombre `--shadow-glass` : reflet intérieur haut, ombre intérieure basse, ombre portée profonde.
- **Règle** : une fenêtre (`Sheet`) est rendue à la racine (portail) ; le flou d'une carte parente l'enfermerait sinon.

## Interactions
- `card-hover` : se soulève de 3 px, bord qui s'allume en ambre, projecteur qui suit la souris (`--mx/--my`), léger enfoncement au toucher.
- `btn-primary` : dégradé braise, halo, reflet qui balaie le bouton au survol ; enfoncement à 96 % au toucher.
- Champs : halo ambre au focus.
- Page : fondu + flou qui se dissipe + montée à chaque écran. Tableau de bord : entrée en cascade, compteurs qui défilent.
- Barre du bas : indicateur lumineux qui glisse vers la section active, bouton « Création rapide » central en relief.
- Lenis : défilement lissé **à la souris et au pavé tactile seulement** ; au doigt, défilement natif d'Android.
- Tout mouvement est coupé si le système demande moins d'animations.

## Typographie
- Titres : **Instrument Serif** (romain + italique), très grands, interlignage serré ; le prénom et les mots clés en italique dégradé (`text-shine`).
- Interface : **Geist Variable**. Sur-titres en capitales espacées (`eyebrow`, 11 px, +0,16 em).
- Polices auto-hébergées (politique de sécurité du site respectée). Pas de faux gras (`font-synthesis: none`).

## Hiérarchie du tableau de bord
1. Affiche (salutation selon l'heure, date, série en cours, actions) ; 2. En production (état en direct) ;
3. Actions rapides ; 4. Chiffres du studio (poids volontairement léger) ; 5. Derniers médias et activité.

## Téléphone
- Barre du bas : îlot de verre 72 px, 4 sections + bouton central.
- `scroll-padding-bottom: 8.5rem` : rien de ce qu'on fait défiler (focus, ancre) ne finit sous la barre.
- Natifs (lecteurs audio / vidéo, listes) en thème sombre (`color-scheme: dark`).
