# Graphe de production (phase 4.10)

> Production d'une **scène** de bout en bout, sans aucun fournisseur payant : vidéos fournies depuis l'Asset Vault,
> traitements par le worker média (FFmpeg local). La génération automatique des vidéos et des voix viendra au jalon
> « premier plan réel », sur autorisation.

## Étapes
| Étape | Portée | Dépend de | Résultat | Validation |
|---|---|---|---|---|
| Vidéo du plan | plan | — | vidéo fournie | humaine |
| Voix d'une réplique | plan | — | audio de la réplique (repris tout seul) ou fourni | automatique si audio de la réplique, sinon humaine |
| Lip sync | plan, répliques à l'image | — | piste labiale 4.8 validée ET à jour | automatique |
| Pose des voix | plan avec répliques | vidéo + voix | `mix_lines` (voix calées sur le minutage du plan) | humaine |
| Assemblage | scène | pose des voix (ou vidéo) de chaque plan + lip sync | `assemble` au format de la production | humaine |
| Rendu final | scène | assemblage | `render_final`, sous-titres tirés des dialogues, calés sur la durée réelle de chaque plan | humaine (= export) |

## Règles
- **Plan présenté puis confirmé** (étapes 8-9 du cahier des charges) : aperçu des étapes, des ressources manquantes et du coût (0 €). Rien ne s'exécute avant la confirmation ; les réglages sont figés ensuite.
- Une étape démarre quand toutes ses dépendances sont **validées et à jour**.
- Chaque résultat est **versionné** : un seul actif, les précédents restent (remplacés / rejetés), jamais supprimés.
- **Refaire un plan** (critère 12) : remplacer ou refaire une étape ne remet « à refaire » que les étapes qui en dépendent ; les autres plans gardent leurs résultats (aucune nouvelle tâche média pour eux — vérifié par les tests).
- **Changements suivis** : si l'audio d'une réplique change, la voix suit et la pose des voix est à refaire ; si une piste labiale devient obsolète, le lip sync le signale. Une production terminée se rouvre alors d'elle-même.
- **Échec isolé** : une étape échouée (ex. vidéo corrompue refusée au contrôle technique) ne bloque que ce qui en dépend ; relance ou remplacement possibles.
- Pause / reprise / annulation ; la dernière validation (export) termine la production.
- Garde-fous dans la base : rien ne se supprime, structure du plan figée, contenu des résultats immuable, un seul actif par étape, historique en ajout seul.

## Interface
`/scenes/:id/production` (lien « Produire la scène » sur chaque scène de l'épisode) : plan, confirmation, étapes par plan et par scène, aperçu vidéo / audio de chaque résultat, Fournir / Remplacer / Valider / Rejeter / Refaire, téléchargement de l'export.
