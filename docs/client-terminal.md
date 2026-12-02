# Client terminal (cc-portrait)

> Première version du projet, avant Michel Code. Elle reste dans le dépôt (`src/` et `scripts/` à la racine) et fonctionne toujours, mais elle n'évolue plus : Michel Code ([README principal](../README.md)) fait tourner le vrai Claude Code au lieu de l'imiter.

![Client terminal](client-terminal.png)

Client Claude Code en TUI, pensé pour un écran **vertical** : tout est empilé, multi-sessions, avec les infos utiles toujours visibles.

Il s'appuie sur le **Claude Agent SDK** (`@anthropic-ai/claude-agent-sdk`). C'est le même moteur que `claude`, avec les mêmes outils, la même auth, les mêmes `settings.json`, `CLAUDE.md`, hooks et MCP. Seul l'affichage change.

```
── SESSIONS ─────────────────────── 3 · $2.99    ← sessions vivantes
❯1 ◆ api · refacto auth ▲1          46% $0.842     ◆ attend une permission
 2 ◐ web · fix CI flaky             21% $0.210     ◐ travaille  ● prête  • non lu
── TÂCHES ─────────────────────────────── 1/4    ← TodoWrite + sous-agents actifs
☐ Ajout du stockage des refresh tokens
                                                  ← conversation, rendu façon CLI
● Read(src/auth/tokens.ts)
  ⎿  87 lignes lues
● Le stockage est en place…
✻ Réflexion… (24s · ↓ 1.8k tokens · esc pour interrompre)
── OUTILS & FICHIERS ─────────────── 2 modifiés  ← au-dessus de la saisie
✓ Edit src/auth/tokens.ts
────────────────────────────────────────────────
❯ message                                         ← saisie (remplacée par le prompt
────────────────────────────────────────────────     de permission quand il y en a un)
  [Opus 5.5] | Shop.Auth git:(dev*)                 ← status line sous la saisie
  Context █████░░░░░ 46% | Usage ██░░░░░░░░ 16% (resets in 3h 12m)
```

## Installation

Prérequis : Node 20+ et Claude Code déjà connecté (`claude` fonctionne dans ton terminal).

```bash
npm install
npm run demo      # données factices, sans dépenser de tokens : pour régler le layout
npm run dev       # lance le vrai client
npm run dev -- .  # ouvre directement une session sur le dossier courant
npm run build && npm link   # installe la commande `ccp`
```

## Config

Fichier : `~/.config/cc-portrait/config.json`, partagé avec Michel Code. Le `config.example.json` du dépôt montre les options de Michel Code ; celles du client terminal sont décrites ci-dessous.

- `repos` : la liste explicite des repos qui servent de base aux sessions.
- `repoRoots` : les dossiers scannés sur un niveau pour y trouver des repos git (ex. `~/dev`).
- `model` et `permissionMode` : les valeurs par défaut des nouvelles sessions.
- `autoAllow` : les outils autorisés sans demande (lecture seule par défaut).
- `mouse` : la molette fait défiler la conversation (`true` par défaut).
- `recentSessions` : nombre de sessions Claude Code existantes listées au démarrage (8 par défaut, 0 pour aucune).
- `sessionRows` : nombre de lignes de la liste des sessions avant qu'elle défile (8 par défaut).
- `agentsGroupBy` : vue de la vue agents au démarrage, `"state"` (par défaut) ou `"project"`.

## Raccourcis

| Touche | Action |
|---|---|
| `Ctrl+N` | Nouvelle session : choix d'un repo (filtrable) |
| `Ctrl+R` | Historique : chercher dans les sessions passées et les **réactiver** |
| `Alt+1…9` | Aller à la session N |
| `Ctrl+O` / `Ctrl+B` | Session suivante / précédente |
| `Ctrl+G` | Aller à la prochaine session qui attend (permission ou réponse non lue) |
| `Ctrl+T` | Masquer/afficher les panneaux (plus de place pour le chat) |
| `Ctrl+W` | Fermer la session active |
| `Ctrl+L` | Lancer un projet .NET : choix `projet › profil` (voir plus bas) |
| `Ctrl+P` | Applis lancées : logs, `s` stop, `r` restart, `x` retirer, `c` envoyer les logs à Claude |
| `Esc` | Interrompre Claude |
| `PgUp` / `PgDn`, molette | Faire défiler la conversation (une page, ou 3 lignes par cran) |
| `Shift+↑` / `Shift+↓` | Défiler de 3 lignes |
| `Début` / `Fin` (saisie vide) | Haut / bas de la conversation |
| `Shift+Tab` | Changer de mode : default → accept edits → plan |
| `↑↓` + `Entrée`, ou `1` `2` `3` | Permission : oui / oui et ne plus demander (par commande pour Bash) / non |
| `Esc` sur une permission | Non, et Claude attend tes instructions |
| `/model <id>`, `/mode <plan…>` | Changer de modèle ou de mode à chaud |
| `/clear`, `/new`, `/resume` | Nouvelle session sur le même repo, choix d'un repo, historique |
| autres `/commandes` | Envoyées telles quelles à Claude (`/compact`, `/review`, commandes custom…) |
| `?` | Aide |

Une sonnerie terminale retentit quand une session en arrière-plan termine ou demande une permission.

## Vue agents (écran de démarrage)

Le client s'ouvre sur une vue inspirée de `claude agents` : un seul écran pour toutes tes sessions.

- **En-tête** : nombre de sessions qui attendent ta réponse, en cours et terminées, et le modèle des prochaines sessions.
- **Deux vues**, `Tab` (ou `Ctrl+S`) pour passer de l'une à l'autre :
  - **Par état** : *Épinglées*, *Attend ta réponse* (permission ou question de Claude), *En cours*, *Terminées*.
  - **Par projet** : un groupe par projet, avec son nombre de sessions et celles qui t'attendent, puis *Sans session* qui liste tes projets connus (config `repos` et dossiers `repoRoots`) qui n'ont encore aucune session. Sur un projet `+` : `Entrée` ouvre une nouvelle session vide dans ce projet, ou tape une tâche + `Entrée` pour la lancer en arrière-plan. Une session lancée dans un sous-dossier (ex. `Shop.Auth` dans un repo connu) est rangée sous le projet qui la contient.
- **Lignes** : icône d'état (✻ jaune = attend, ✽ animé = travaille, ✻ vert = terminée, ✻ rouge = échec, ∙ = endormie), nom, repo, résumé sur une ligne, âge.
- **Saisie en bas** : une tâche + `Entrée` lance une nouvelle session en arrière-plan, dans le repo de la ligne sélectionnée. `@repo tâche` choisit un autre repo. `s:état`, `n:nom` et `r:repo` filtrent la liste. `/model <id>` règle le modèle des prochaines sessions, `/resume` ouvre l'historique, `/exit` quitte.

| Touche | Action |
|---|---|
| `↑` `↓`, `PgUp` `PgDn`, `Début` `Fin` | Choisir une session |
| `Alt+↑` `Alt+↓` | Groupe précédent / suivant |
| `Entrée` ou `→` | Ouvrir la conversation · `←` (saisie vide) pour revenir |
| `Espace` | Aperçu : question, permission, résultat ou statut, sans ouvrir la session |
| (aperçu) texte + `Entrée` | Répondre à la session (`/stop` l'arrête) |
| (aperçu) `1` `2` `3` + `Entrée` | Répondre à une permission |
| `Ctrl+T` | Épingler |
| `Ctrl+X` | Arrêter (la session s'endort, son historique reste) · deux fois : retirer de la liste |
| `Ctrl+R` | Renommer (enregistré dans l'historique Claude Code) |
| `Tab` ou `Ctrl+S` | Vue par état / par projet |
| `Ctrl+F` | Chercher par nom |
| `Alt+1…9` | Ouvrir la session N |
| `?` | Aide |

Le titre de l'onglet du terminal affiche le nombre de sessions qui attendent ta réponse. Les résumés sont tirés de la session (dernier message, outil en cours, permission demandée). Ils ne sont pas générés par un modèle comme dans `claude agents`.

`npm run dev -- <dossier>` ouvre directement une conversation au lieu de la vue agents.

## Sessions existantes

Au démarrage, la liste du haut reprend tes sessions Claude Code les plus récentes, celles du terminal comme celles du client. Elles sont **endormies** (○) : aucun process ne tourne et aucun token n'est consommé.

- **Sélection** (`Ctrl+O`, `Alt+N`…) : l'historique se charge dans la conversation (messages, outils et résultats, tâches, modèle, contexte).
- **Premier message** : la session est reprise avec le vrai moteur (`resume`) et devient active.
- **◎ ouverte ailleurs** : la session a été modifiée il y a moins de 2 minutes, elle tourne sans doute dans un autre terminal. Ton premier message la reprend **en copie** (`forkSession`) pour ne pas écrire à deux dans le même fichier. L'original n'est pas touché.
- `Ctrl+R` cherche dans tout l'historique et ajoute la session choisie à la liste, endormie elle aussi.
- `Ctrl+W` retire une session de la liste. Une session endormie retirée n'est pas supprimée.

Les sessions créées depuis ce client sont des sessions « SDK ». Le sélecteur `/resume` du terminal ne les affiche pas, mais `claude --resume <id>` fonctionne, et ce client les liste toutes.

Les erreurs de l'API (authentification, quota, réseau) s'affichent en rouge dans la conversation, comme dans le CLI.

## Scroll

Chaque session garde sa propre position. Quand tu remontes, un bouton centré `↓ N lignes plus bas · revenir en bas` apparaît en bas de la conversation : **clique dessus** (ou `Fin` / `PgDn`) pour revenir tout en bas. Si Claude écrit pendant que tu lis, la vue ne bouge pas et le bouton passe en orange (« Nouveaux messages »). Envoyer un message ramène aussi en bas.

La molette passe par le suivi souris du terminal. Pour sélectionner du texte, utilise alors **Shift + glisser** (Windows Terminal, iTerm…). Pour retrouver la sélection normale sans Shift, mets `"mouse": false` dans la config : le scroll se fait alors au clavier uniquement.

Les hauteurs de ligne sont calculées avec la même bibliothèque qu'Ink (`wrap-ansi`), donc le défilement tombe juste à la ligne près. `npm test` vérifie ce comportement.

## Status line

Elle reprend le format de la statusline de ton terminal (palette Gruvbox Material) :

- **Ligne 1** : `[modèle] | dossier git:(branche*)`. L'astérisque signale des changements non commités. Le mode s'ajoute à la fin quand il n'est pas `default`.
- **Ligne 2** : `Context` (jaune, puis orange à 80 % et rouge à 90 %) et `Usage`, la fenêtre de 5 h du forfait avec le temps avant reset. `Usage` ne s'affiche qu'avec un abonnement claude.ai (pas avec une clé API).

## Lancer les projets .NET

Dans un repo qui contient une `.sln` ou une `.slnx` (cherchée jusqu'à 3 niveaux), `Ctrl+L` liste chaque profil `"commandName": "Project"` des `Properties/launchSettings.json` des projets de la solution. Chaque ligne affiche l'environnement et l'URL du profil. Les profils IIS Express et Docker sont ignorés.

- `Entrée` lance `dotnet run --project <csproj> --launch-profile <profil>` en arrière-plan. Si l'appli tourne déjà, elle est relancée.
- Le panneau **RUN** (sous les sessions) indique le statut (◌ build, ● en cours, ✕ échec, ○ arrêté), le port détecté via « Now listening on » et la dernière ligne de log.
- `Ctrl+P` ouvre les logs complets. Depuis cette vue, `c` envoie les 60 dernières lignes à Claude avec le chemin du fichier de log complet (`%TEMP%\cc-portrait\logs\`), pour qu'il puisse débugger.
- Le stop tue tout l'arbre de process (`taskkill /T` sur Windows), donc l'appli lancée par `dotnet run` ne reste pas orpheline et le port est libéré. En quittant le client, toutes les applis sont arrêtées.

Le `launchSettings.json` est lu même avec un BOM, des commentaires ou des virgules finales, comme l'écrit Visual Studio.

## Architecture

```
src/
  cli.tsx            point d'entrée (écran alternatif, Ink)
  demo.tsx           sessions factices pour itérer sur l'UI
  core/
    session.ts       1 session = 1 query() du SDK en streaming input.
                     Transforme les SDKMessage en état : lignes de chat, todos,
                     agents, fichiers, coût, contexte, permissions en attente.
    manager.ts       liste des sessions, focus, attention, historique (listSessions)
    config.ts        config + découverte des repos
    git.ts           git status --porcelain=v2, rafraîchi toutes les 5 s
    dotnet.ts        .sln/.slnx → .csproj → profils de launchSettings.json
    mouse.ts         filtre stdin : extrait la molette (SGR 1006) avant Ink
    runner.ts        dotnet run : statut, URL, logs (mémoire + fichier), stop de l'arbre, restart
  ui/
    App.tsx          layout portrait + raccourcis
    panels.tsx       SessionList, TasksPanel, Chat, ActivityPanel, PermissionPrompt, ContextBar
    markdown.tsx     rendu markdown léger (gras, `code`, listes, titres, blocs)
    pickers.tsx      sélecteurs filtrables (repos, historique)
    agents.tsx       vue agents (écran de démarrage)
    runs.tsx         lanceur .NET (Ctrl+L), panneau RUN, vue des logs (Ctrl+P)
    PromptInput.tsx  saisie qui ignore les raccourcis Ctrl/Alt de l'appli
scripts/snap.tsx     imprime une frame de la démo (tests visuels)
scripts/test-scroll.tsx  tests du scroll et de la molette (npm test)
scripts/test-agents.tsx  tests de la vue agents (npm test)
```

Pour ajouter un panneau : lire l'état dans `Session` (ou ajouter un `case` dans `Session.handle()` pour capter un nouveau type de message SDK), puis créer un composant dans `panels.tsx` et l'empiler dans `App.tsx`.

## Pistes suivantes

- Coloration syntaxique des blocs de code.
- Panneau « limites du plan » (5 h / 7 j) via `query.getUsage()` (API expérimentale).
- Règles de permission avancées (regex sur les commandes Bash, par repo).
- Persister les sessions ouvertes et les rouvrir au lancement.
