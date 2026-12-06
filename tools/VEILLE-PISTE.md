# Veille des textes par l'API Légifrance (PISTE)

Les 55 conventions absentes de la base ouverte KALI sont contrôlées par l'API Légifrance : pour chacun des 161 articles reliés au calcul, le script compare l'état et le texte de l'article à une photographie de référence. Il signale un texte modifié, un changement d'état (modifié, abrogé…), une nouvelle version en vigueur ou un article introuvable. **Il ne modifie jamais le calcul** : chaque alerte se relit sur Légifrance.

## Fichiers

| Fichier | Rôle |
| --- | --- |
| `.github/workflows/veille-piste.yml` | Tâche GitHub : le 1er de chaque mois, et à la demande |
| `tools/veille-piste.js` | Script (Node 18 ou plus, sans dépendance) |
| `tools/veille-piste-cibles.json` | Articles suivis (regénéré à chaque mise à jour de l'outil) |
| `veille/piste-reference.json` | Photographie de référence (créée au premier lancement) |
| `veille/piste-rapport.md` et `.json` | Dernier rapport |

## Mise en place sur GitHub (une seule fois)

1. Déposer les fichiers du zip à la racine du dépôt, en gardant les dossiers (`.github/workflows/`, `tools/`).
2. Dans le dépôt : **Settings > Secrets and variables > Actions > New repository secret**, créer deux secrets :
   - `PISTE_CLIENT_ID` : le Client ID de l'application PISTE de **production** ;
   - `PISTE_CLIENT_SECRET` : son Client Secret.
3. Onglet **Actions** : si GitHub le demande, autoriser les workflows. Ouvrir « Veille Légifrance (PISTE) », bouton **Run workflow** :
   - mode `test` : vérifie seulement la connexion (jeton et lecture d'un article) ;
   - puis mode `controle` (par défaut) : le premier lancement crée la référence dans `veille/`.
4. Ensuite, la tâche tourne seule le 1er de chaque mois. S'il y a des alertes, un ticket (Issue) est ouvert avec le rapport : GitHub vous prévient par mail.

Après relecture des articles signalés, relancer en mode `init` pour recréer la référence.

## Lancement sur votre ordinateur (facultatif)

1. Créer à la racine du dépôt un fichier `.env` (il est exclu de la publication par `.gitignore`) :
   ```
   PISTE_CLIENT_ID=votre-client-id
   PISTE_CLIENT_SECRET=votre-client-secret
   ```
2. Dans un terminal, à la racine du dépôt : `node tools/veille-piste.js --test`, puis `node tools/veille-piste.js`.

## Sécurité

- Les identifiants ne sont jamais écrits dans le code, dans l'outil en ligne ni dans les rapports.
- Ne les transmettez à personne, y compris dans une conversation : en cas de doute, régénérez le secret dans PISTE et mettez à jour le secret GitHub.
- L'outil en ligne n'appelle pas l'API : il affiche seulement le résultat de la veille, intégré à chaque mise à jour.
