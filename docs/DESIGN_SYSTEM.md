# Design system — « Dark Cinematic »

Source : `apps/web/src/index.css`. Les noms historiques (`ink`, `panel`, `line`, `brand`, `cream`, `muted`) sont gardés :
tous les écrans prennent l'identité sans réécriture.

## Couleurs
| Jeton | Valeur | Usage |
|---|---|---|
| `night` | `#060507` | page (avec halos ambre / bleu nuit et grain très léger, fixes) |
| `ink` | `#0b0a0c` | champs, fonds pleins |
| `panel` / `panel-2` | blanc 4,5 % / 7,5 % | cartes |
| `line` / `line-2` | blanc 9 % / 16 % | bordures fines |
| `brand` | `#e2632a` | ambre braise : boutons principaux, éléments actifs |
| `brand-2` | `#f59b55` | ambre clair : icônes, liens, texte d'accent |
| `gold` | `#ead7b0` | ivoire doré : second accent, dégradé des titres |
| `cream` / `muted` | `#f6f0e8` / `#a89e93` | texte principal / secondaire |
| `ok` / `warn` | `#6fd39a` / `#f3c46b` | états |

## Typographie
- Titres : **Fraunces Variable** (classe `display`, appliquée à tous les `h1` / `h2` des pages et fenêtres) ; titre de page en dégradé ivoire → ambre (`text-shine`).
- Texte : **Inter Variable**. Polices auto-hébergées (`@fontsource-variable`), compatibles avec la politique de sécurité du site.
- Base 17 px ; rien sous 11 px.

## Formes et profondeur
- Cartes `card` : rayon 1,5 rem, verre léger (dégradé blanc 6,5 → 2,5 %), liseré lumineux en haut, ombre portée.
- Verre fort `glass` (flou 22 px) **réservé** à la barre latérale, la barre du bas et les fenêtres : le flou partout coûte cher en batterie sur téléphone.
- Boutons : `btn-primary` dégradé ambre + halo ; `btn-ghost` verre ; hauteur 48 px minimum (pouce).
- Champs `input` : fond noir 35 %, halo ambre au focus.

## Mouvement (GSAP)
- Entrée de page : fondu + montée de 10 px à chaque changement d'écran ; titres en cascade.
- Tableau de bord : blocs en cascade, compteurs qui défilent, aurore lente derrière l'affiche, point qui pulse quand une production tourne vraiment.
- Inclinaison 3D au survol : souris uniquement, jamais au doigt.
- Tout est coupé si le système demande moins d'animations (`prefers-reduced-motion`).
- Pas de défilement « fluide » simulé (Lenis) : il dégrade le défilement natif d'Android. Pas de Framer Motion (doublon de GSAP).

## Navigation
- Téléphone : barre flottante en verre, 4 sections + « Plus » (tiroir en verre).
- PC : barre latérale en verre, indicateur lumineux sur la section active.
