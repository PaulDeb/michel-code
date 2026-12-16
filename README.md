# <img src="desktop/assets/michel-code-icon.svg" width="40" align="top" alt="" /> Michel Code

App de bureau Windows, pensée pour un écran vertical, qui fait tourner le **vrai Claude Code** dans un terminal intégré et l'entoure de panneaux : sessions, lanceur de projets, tâches, outils, contexte et usage.

Claude Code n'est pas modifié. La conversation, les permissions, les `/commandes` (`/mcp`, `/model`…), `Shift+Tab` et les sessions en arrière-plan restent ceux de Claude Code. Michel Code lit ce qui se passe grâce aux extensions officielles (status line et hooks) et l'affiche autour.

![Michel Code : une session, le RUNNER, les tâches, le détail d'un outil](docs/michel-code.png)

<sub>Capture faite avec un Claude Code simulé (environnement de test).</sub>

## Ce que ça apporte

- **Plusieurs sessions dans une fenêtre**, avec leur état : *attend ta réponse*, *en cours*, *ouverte*. Une liste complète de toutes tes sessions Claude Code, par projet ou par état, pour reprendre n'importe laquelle.
- **Profils** (ex. Pro et Perso) : chacun ses dossiers de projets.
- **RUNNER** : lance les profils `launchSettings.json` des projets .NET et les scripts npm du projet, avec statut, URL et extrait des logs, et ouvre les logs dans un Windows Terminal.
- **Panneaux** : tâches (`TodoWrite`), outils et fichiers modifiés avec le détail de chaque outil (commande et sortie, différences), barre d'état (modèle, branche git, contexte, usage du forfait, coût).
- **Confort** : nouvelle tâche dans n'importe quel projet sans quitter la session, raccourcis clavier pour tout, zoom, suppression de sessions, `Shift+Entrée` pour un retour à la ligne.

## Démarrer

Prérequis : Windows, [Node.js](https://nodejs.org) 20 ou plus, et Claude Code installé et connecté (`claude` fonctionne dans ton terminal). Michel Code utilise la même installation et le même compte.

Double-clic sur **`Michel Code.exe`**, à la racine du dépôt. Au premier lancement, il installe les dépendances (une fenêtre s'affiche le temps de `npm install`). Ensuite, à chaque lancement, il reconstruit l'app depuis le code du dépôt en une seconde environ : l'app est toujours à jour, sans recompiler l'exécutable.

- **Raccourci** : clic droit sur `Michel Code.exe` > *Envoyer vers* > *Bureau*, ou *Épingler à l'écran de démarrage*. Ne déplace pas l'exécutable : il cherche `desktop\launch.mjs` à côté de lui.
- **En cas d'erreur** au lancement, une boîte de dialogue s'affiche ; le détail est dans `%TEMP%\michel-code\launch.log`.
- **Sans l'exécutable** : `cd desktop`, `npm install`, puis `npm start` (ou `npm start -- C:\chemin\vers\un\repo` pour ouvrir directement une session dans ce dossier).

### Version empaquetée (démarrage direct)

`cd desktop`, `npm install`, puis `npm run package` construit l'app complète avec Electron (`desktop\release\Michel Code-win32-x64`), l'installe dans `%LOCALAPPDATA%\Programs\Michel Code` et crée l'entrée **Michel Code** du menu Démarrer. Elle démarre sans installation ni construction au lancement, mais ne suit pas le code du dépôt : relance `npm run package` après une modification (ferme d'abord la version installée). Le dossier d'installation ne change pas, les épingles restent donc valables.

- **Épingler** : depuis l'entrée du menu Démarrer (clic droit > *Épingler à l'écran de démarrage* / *Épingler à la barre des tâches*) ou depuis la fenêtre ouverte, pas depuis l'exécutable dans l'explorateur.
- **Version de dev** : `Michel Code.exe` à la racine reste la version qui reconstruit le code à chaque lancement. Elle s'appelle « Michel Code (dev) » et a ses propres données et sa propre icône dans la barre des tâches : les deux versions peuvent tourner en même temps.

Claude Code n'est pas inclus : chaque onglet lance le `claude` installé sur la machine, ses mises à jour sont donc prises en compte. Node.js reste nécessaire pour la status line et les hooks.

## Configuration

Fichier : `%USERPROFILE%\.config\cc-portrait\config.json` (le chemin date de la première version du projet). Exemple complet : [`config.example.json`](config.example.json). Relance Michel Code après une modification.

```json
{
  "defaultProfile": "Pro",
  "profiles": {
    "Pro":   { "repoRoots": ["~/source/repos"] },
    "Perso": { "repoRoots": ["~/Documents/perso"] }
  }
}
```

| Option | Rôle | Défaut |
|---|---|---|
| `repoRoots` | Dossiers scannés sur un niveau : chaque sous-dossier qui contient un `.git` devient un projet. | `["~/dev", "~/code", "~/projects"]` |
| `repos` | Projets ajoutés un par un : `[{ "name": "...", "path": "..." }]`. | `[]` |
| `profiles` | Profils, chacun avec ses `repoRoots` et `repos`. Avec des profils, les `repoRoots` / `repos` du premier niveau ne servent plus. | aucun profil |
| `defaultProfile` | Profil affiché au premier lancement. Il reçoit aussi les sessions dont le dossier n'appartient à aucun profil. | le premier |
| `agentsGroupBy` | Liste complète `"project"` (par projet) ou `"state"` (par état). | `"project"` |
| `recentSessions` | Nombre de sessions récentes chargées : 4 × cette valeur, 30 au minimum. | `8` |
| `terminalStatusLine` | `true` réaffiche ta propre status line (claude-hud…) dans le terminal, en plus de la barre de l'app. | `false` |
| `blockAgentView` | Désactive la vue agents de Claude Code dans les sessions de l'app (voir plus bas). | `true` |
| `blockedKeys` | Touches jamais envoyées à Claude Code, ex. `["ctrl+z", "alt+left"]`. | `["ctrl+z"]` |

## Utilisation

### Sessions

- **Au démarrage**, la liste complète montre tes sessions Claude Code récentes, par projet (8 par projet, puis « … N autres »), et à la fin les projets *Sans session*. Les sessions lancées par des outils via le SDK ne sont pas listées, comme dans le `/resume` du terminal.
- **Quand une session est ouverte**, la liste devient compacte : seulement les sessions qui tournent dans Michel Code. `Ctrl+Shift+A` (ou « Toutes les sessions ▸ ») ouvre la liste complète, qui prend alors le clavier ; `Échap` ou un clic dans le terminal y revient.
- **Ouvrir** : clic sur une session récente (`claude --resume`), sur un projet `+` (nouvelle session), ou sur une session ouverte (elle passe au premier plan). Une session qui tourne en arrière-plan (`claude --bg`) est rejointe avec `claude attach`.
- **Réouverture** : les sessions ouvertes quand tu fermes Michel Code (ou s'il plante) sont reprises au lancement suivant, dans le même ordre, avec la même session au premier plan. Une session où rien n'a encore été envoyé n'est pas reprise (Claude Code ne l'a pas enregistrée). Ferme un onglet (`×`) pour qu'il ne revienne pas. La liste est dans `open-sessions.json`, dans le dossier de données de l'app (`%APPDATA%\Michel Code`, ou `Michel Code (dev)` pour la version de dev).
- **Réduire un projet** : clic sur son nom, `←` / `→`, ou « Tout réduire ». C'est retenu d'un lancement à l'autre.
- **Nouvelle tâche** : choisis le projet (tous les projets connus, plus « Autre dossier… »), écris la tâche, `Entrée`. Une session démarre et la tâche est envoyée dès que Claude Code est prêt ; `Entrée` sans texte ouvre une session vide. Dans une session, le bandeau est masqué : `Ctrl+Shift+N` l'ouvre au centre de la fenêtre.
- **Supprimer une session** : « supprimer » au survol, `Suppr` dans la liste complète, ou `Ctrl+Shift+X` dans la session, puis une deuxième fois pour confirmer (dans les 5 secondes ; `Échap` annule). Michel Code ferme l'onglet, attend l'arrêt de `claude`, puis efface l'historique de la session (`~/.claude/projects`). **C'est définitif.** `×` ou `Ctrl+Shift+W` ferme seulement l'onglet.

### Profils

Avec `profiles` dans la config, un sélecteur Pro | Perso apparaît dans l'en-tête (clic, ou `Ctrl+Shift+O`). La liste, les compteurs, le RUNNER et le menu « Nouvelle tâche » ne montrent que le profil choisi. Les sessions des autres profils continuent de tourner ; un badge rouge indique combien t'y attendent. Le dernier profil utilisé est retenu.

### RUNNER

Sous les sessions ouvertes, pour le projet de la session :

- **Profils .NET** : les profils `"commandName": "Project"` des `Properties/launchSettings.json` des projets de la solution (`.sln` / `.slnx`), lancés avec `dotnet run --launch-profile`. Si le fichier contient des commentaires ou des virgules en trop (accepté par Visual Studio mais pas par `dotnet run`), Michel Code applique lui-même le profil : variables d'environnement, `applicationUrl`, `commandLineArgs`.
- **Scripts npm** : les scripts de tous les `package.json` du projet (racine et deux niveaux en dessous), lancés avec `npm run`.
- **Chaque run** affiche son statut, ses URL (cliquables) et ses 3 dernières lignes de log ; clic sur le run pour 400 lignes. **« logs ↗ »** ouvre un Windows Terminal qui suit le fichier de log, avec les couleurs. ■ arrête le run et ses sous-process, ↻ le relance.
- Les runs sont arrêtés quand tu fermes Michel Code. Les logs sont dans `%TEMP%\michel-code\logs\`.
- `Ctrl+Shift+R` donne la main au RUNNER au clavier. Clic sur « RUNNER » : replier la liste des profils.

### Panneaux et barre d'état

- **TÂCHES** : la liste `TodoWrite` de Claude, avec l'avancement.
- **Fiche d'une session** : lien *détails* au survol d'une ligne, `i` ou `F2` dans la liste, `F2` sur la session ouverte. Elle montre l'ID et les autres informations (clic sur une valeur soulignée pour la copier) et permet de renommer la session. En tête, **Nom pour les autres sessions** : le nom par lequel une autre session Claude Code la joint (ses outils `ListAgents` / `SendMessage`) ; donne-le à l'autre session, par ex. « envoie le résultat à la session *Tests de robustesse* ». C'est ce nom l'adresse, pas l'ID (qui ne sert pas à ça). Il n'existe que pour une session en cours (où qu'elle tourne sur cette machine) ; la fiche prévient si une autre session porte le même nom, auquel cas renomme-la. La référence à 6 caractères que `ListAgents` affiche entre crochets n'est pas reprise : elle ne sert qu'à départager deux homonymes, et seulement si la session qui envoie vient de la lire dans sa propre liste. Une session ouverte est renommée avec la commande `/rename` de Claude Code, tapée dans son terminal : si tu avais commencé à écrire un message, il passe devant. Si Claude attend une réponse (permission, question), réponds d'abord.
- **OUTILS & FICHIERS** : les derniers outils et les fichiers modifiés. Clic sur une ligne (ou `Ctrl+Shift+T`) pour le détail : commande et sortie pour Bash, lignes retirées / ajoutées pour Edit, contenu pour Write, motif pour Grep / Glob, erreur s'il a échoué.
- **Barre d'état** : `[modèle] | dossier git:(branche*)`, puis le contexte, l'usage de la fenêtre de 5 h du forfait avec le temps avant reset, et le coût de la session. Elle remplace la status line du terminal.

### Dépôts

`Ctrl+Shift+G` ou le bouton ⎇ de l'en-tête : tous les projets du profil, avec pour chacun les liens vers le dépôt, ses PR et ses pipelines, les **PR ouvertes** (les tiennes, marquées *toi*, et celles où ta relecture est demandée, *relecture*, en premier) et la **dernière exécution de chaque pipeline** (réussie, en échec, en cours…, avec sa branche et sa date). Clic sur une ligne : la page de la PR ou de l'exécution dans le navigateur. Les listes longues sont repliées (tes PR, les pipelines en échec ou en cours restent visibles) ; « … N autres » les déplie. Le champ en haut filtre par dépôt, PR ou pipeline. `F5` rafraîchit, `Échap` ferme.

- **GitHub** : via `gh`, avec ta connexion (`gh auth login`).
- **Azure DevOps** : via son API, avec un jeton demandé à `az` (`az login`), gardé en mémoire et renouvelé avant expiration. Un appel par projet Azure DevOps pour les PR, un pour les exécutions : les pipelines d'un dépôt sont celles qui ont tourné récemment sur lui (500 dernières exécutions du projet).
- **Autres hébergeurs** (GitLab…) : les liens seulement.
- **Replier un dépôt** : clic sur son titre ; il ne garde que sa ligne (nom, résumé, liens). *Tout réduire* et *Tout déplier* en haut agissent sur tous les dépôts. Le choix est retenu d'un lancement à l'autre ; un filtre affiche les dépôts qu'il garde en entier.
- Les données sont gardées 2 minutes : rouvrir la vue est immédiat ; ouverte, elle se met à jour toute seule. Rien n'est appelé tant que tu ne l'ouvres pas.

### Réglages de l'interface

`Ctrl+,` ou la roue dentée dans l'en-tête. Chaque choix s'applique tout de suite et est retenu d'un lancement à l'autre (la version installée et la version de dev ont chacune les leurs).

- **Disposition** : un schéma de la fenêtre avec cinq zones, *Gauche*, *Haut*, *Bas* (au-dessus et au-dessous du terminal), *Droite* et *Masqués*. Glisse les blocs Sessions, RUNNER, Tâches et Outils et fichiers d'une zone à l'autre, ou dans une zone pour changer leur ordre ; la fenêtre suit. Au clavier, sur un bloc : `←` `→` change de zone, `↑` `↓` change l'ordre. La liste des sessions ne va pas dans *Masqués* (`Ctrl+Shift+L` la masque).
- **Zones sur le côté** : pleine hauteur ; tire leur bord pour changer la largeur (double-clic : largeur par défaut). Une zone dont rien n'est affiché disparaît. Le terminal garde au moins 320 px : les colonnes rétrécissent avant lui.
- **Afficher ou masquer** : le logo et le nom, les compteurs de l'en-tête, le résumé et l'âge dans la liste, et chacune des deux lignes de la barre d'état (les deux masquées : plus de barre).
- **Dispositions enregistrées** : donne un nom à la disposition actuelle et `Entrée` (ou *Enregistrer*) ; le même nom la met à jour. Une disposition retient tout ce que règle ce panneau : zones, largeurs, ce qui est affiché. Clic (ou `Entrée`) pour en appliquer une, `×` (ou `Suppr`) pour la supprimer. `Ctrl+Shift+D` passe à la suivante, n'importe où dans l'app.
- **Réinitialiser** revient aux réglages par défaut, sans toucher aux dispositions enregistrées.

### Terminal

Sélectionner du texte à la souris dans Claude Code le copie (il affiche « copied … to clipboard »). `Ctrl+C` copie s'il y a une sélection du terminal, faite avec `Shift` + souris (sinon il interrompt Claude), `Ctrl+V` colle du texte ou une image (capture d'écran, image copiée), que Claude Code joint au message, `Shift+Entrée` fait un retour à la ligne dans le message, les liens sont cliquables. La barre de défilement n'apparaît que quand tu fais défiler. Quand `claude` s'arrête, `Entrée` le relance sur la même session.

## Raccourcis

| Raccourci | Action |
|---|---|
| `Ctrl+Shift+↑` / `↓`, `Ctrl+Tab` | Session ouverte précédente / suivante |
| `Ctrl+Shift+A` | Liste complète des sessions (au clavier : `↑↓` `PgUp` `PgDn` `Début` `Fin`, `Entrée` ouvrir, `←` `→` réduire / déplier, `Tab` par état / par projet, `-` `+` tout réduire / déplier, `i` ou `F2` détails et renommage, `Suppr` ×2 supprimer, `Échap` retour) |
| `F2` | Fiche de la session ouverte : ID (clic pour copier), dossier, branche, dates, taille, transcription, et renommage (`Entrée`) |
| `Ctrl+Shift+N` | Nouvelle tâche |
| `Ctrl+Shift+W` | Fermer l'onglet |
| `Ctrl+Shift+X` ×2 | Supprimer la session (définitif) |
| `Ctrl+Shift+O` | Profil suivant |
| `Ctrl+Shift+R` | RUNNER au clavier : `↑↓←→` choisir, `Entrée` lancer ou voir les logs, `s` arrêter, `r` relancer, `t` logs dans Windows Terminal, `o` ouvrir l'URL, `Suppr` retirer un run arrêté, `Échap` retour |
| `Ctrl+Shift+T` | OUTILS & FICHIERS au clavier : `↑↓` choisir, `Entrée` détail, `Échap` retour |
| `Ctrl+Shift+L` | Masquer / afficher la liste |
| `Ctrl+,` | Réglages de l'interface : disposition des blocs par glisser-déposer, ce qui est affiché, dispositions enregistrées (`Échap` ferme) |
| `Ctrl+Shift+D` | Disposition enregistrée suivante |
| `Ctrl+Shift+G` | Dépôts : liens, dernière exécution des pipelines, PR ouvertes (`F5` rafraîchir, `Échap` fermer) |
| `Ctrl+Shift+P` | Liste par état / par projet |
| `Ctrl+Shift++` / `-` / `0` | Zoom avant / arrière / 100 % (retenu) |
| `Shift+Entrée` | Retour à la ligne dans le message |

## Raccourcis bloqués

- **Vue agents de Claude Code** : `←` sur une saisie vide (ou `/bg`) enverrait la session en arrière-plan et remplacerait la conversation par la vue agents. Michel Code passe le réglage officiel `disableAgentView: true` aux sessions qu'il lance (pas à ton terminal habituel). `"blockAgentView": false` pour la garder.
- **Touches bloquées** (`blockedKeys`) : jamais envoyées à Claude Code, un message s'affiche. Par défaut `ctrl+z`, qui suspend une session. Noms : `ctrl`, `shift`, `alt`, `meta`, puis une lettre ou `left` `right` `up` `down` `esc` `tab` `enter` `space` `del`.

## Comment ça marche

Chaque session est un vrai `claude` dans un pseudo-terminal (node-pty), affiché avec xterm.js dans une app Electron. Il est lancé avec `--settings <fichier>`, qui déclare deux extensions **officielles** de Claude Code, la *status line* et des *hooks*. Les deux appellent `ccp-bridge.cjs`, qui transmet le JSON reçu à un petit serveur local de l'app (127.0.0.1, protégé par un jeton aléatoire).

| Source | Sert à |
|---|---|
| status line (`model`, `context_window`, `rate_limits.five_hour`, `cost`) | barre d'état |
| `UserPromptSubmit`, `PreToolUse`, `PostToolUse(Failure)` | état « en cours », OUTILS & FICHIERS, TÂCHES |
| `PermissionRequest`, `Notification` | état « attend ta réponse » et ce qui est demandé |
| `Stop` (`last_assistant_message`) | résumé de la session dans la liste |

Les hooks n'interfèrent pas : ils sont asynchrones, n'écrivent rien, sortent toujours en 0, et s'ajoutent à tes hooks existants.

## Dans ce dépôt

```
Michel Code.exe     lanceur Windows (sources dans launcher/)
desktop/            l'app Michel Code (Electron) — voir desktop/README.md pour le développement
src/core/           code partagé : config, découverte des projets, git, launchSettings .NET
src/ui/, scripts/   première version du projet, un client en terminal (docs/client-terminal.md)
docs/               captures et documentation
```

La première version du projet était un client terminal qui imitait Claude Code avec l'Agent SDK. Elle est décrite dans [docs/client-terminal.md](docs/client-terminal.md).
