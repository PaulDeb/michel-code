# Michel Code — développement

L'utilisation, la configuration et les raccourcis sont décrits dans le [README principal](../README.md). Cette page concerne le code de l'app.

## Construire et lancer

```powershell
cd desktop
npm install       # Electron + node-pty (binaires Windows précompilés, pas d'outils C++ à installer)
npm start         # build (esbuild) puis lancement
npm start -- C:\chemin\vers\un\repo   # ouvre directement une session dans ce dossier
npx tsc --noEmit -p .                 # vérification des types
```

Le code partagé de `../src/core` (config, git, launchSettings .NET) est inclus par esbuild au build. Pour `tsc`, lance aussi `npm install` à la racine : un type vient de l'Agent SDK.

`Michel Code.exe` (à la racine) exécute `launch.mjs` : `npm install` si `package.json` ou `package-lock.json` sont plus récents que `node_modules/.package-lock.json`, puis `build.mjs`, puis Electron en arrière-plan. Il ne contient pas l'app et n'a besoin d'être recompilé que si `../launcher/` change (`launcher/build.sh`, avec mingw-w64).

`npm run package` (`package.mjs`) lance `build.mjs` puis `@electron/packager` (`release/Michel Code-win32-x64/`), copie le résultat dans `%LOCALAPPDATA%\Programs\Michel Code` (échoue proprement si cette version est ouverte), puis lance `Michel Code.exe --write-shortcut`, qui crée l'entrée du menu Démarrer avec l'AppUserModelID de l'app (`shell.writeShortcutLink`) : épingles et fenêtre ouverte ne font qu'une icône.

L'app se distingue selon `app.isPackaged` : la version installée s'appelle « Michel Code », la version de dev (`launch.mjs`, `npm start`) « Michel Code (dev) », avec son propre AppUserModelID, son dossier `userData` (donc son propre verrou d'instance unique) et `%TEMP%\michel-code-dev` pour le pont et les réglages passés à Claude Code.

L'app empaquetée est construite sans asar (`node-pty` charge ses `.node` et lance `winpty-agent.exe` / conpty depuis son dossier). Le `claude.exe` embarqué par l'Agent SDK (`@anthropic-ai/claude-agent-sdk-win32-x64`, environ 400 Mo) est exclu : l'app n'utilise que `listSessions` et `deleteSession`, qui n'en ont pas besoin.

## Structure

```
desktop/
  src/main.ts            process principal : onglets (node-pty + claude), serveur du pont, sessions récentes,
                         git, profils, détail des outils, IPC
  src/runs.ts            RUNNER : cibles (.NET launchSettings, scripts npm), process, logs, Windows Terminal
  src/ccp-bridge.cjs     appelé par Claude Code (status line, hooks) → POST vers le serveur local
  src/preload.ts         API minimale exposée à la page (pas d'accès Node direct)
  src/renderer/          page : liste des sessions, xterm.js, RUNNER, panneaux, barre d'état (thème Gruvbox Material)
  build.mjs              esbuild → dist/ (main en ESM, preload en CJS, page en IIFE) + copie des fichiers statiques
  launch.mjs             appelé par « Michel Code.exe »
  package.mjs            npm run package → release/ (app empaquetée, démarrage direct)
  assets/                logo (michel-code.svg, michel-code-icon.svg recadré) et icône (ico, png)
../launcher/             source de « Michel Code.exe » (C, mingw-w64)
../src/core/             config.ts, git.ts, dotnet.ts (partagés avec le client terminal)
```

## Le pont avec Claude Code

Chaque onglet lance `claude` (résolu avec `where.exe` sous Windows) dans un pseudo-terminal, avec `--settings <tmp>/michel-code/settings.json`. Ce fichier déclare :

- une **status line** : `node ccp-bridge.cjs statusline`. Le pont transmet le JSON à l'app ; avec `terminalStatusLine: true`, il relance aussi la status line de l'utilisateur (Git Bash sous Windows, comme Claude Code) et affiche sa sortie ;
- des **hooks** asynchrones sur `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `Notification`, `Stop`, `SessionEnd` : `node ccp-bridge.cjs hook`, qui transmet l'évènement sans rien écrire et sort toujours en 0 ;
- `disableAgentView: true` (sauf avec `blockAgentView: false`). `claude attach` reçoit un fichier sans ce réglage.

Le pont POST vers `127.0.0.1:<port>/event` avec un jeton aléatoire (`CCP_PORT`, `CCP_TOKEN`) ; l'onglet est identifié par `CCP_TAB` dans son environnement.

Côté app, `onEvent` met à jour l'onglet (état, résumé, outils, fichiers, tâches, status line). Le détail complet des outils (entrée et sortie, tronquées) est gardé à part et demandé par la page à l'ouverture (IPC `tool-detail`), pour ne pas alourdir les mises à jour d'état.

## Points à savoir

- **Sessions récentes** : `listSessions({ includeProgrammatic: false })` du SDK. La suppression passe par `deleteSession` après l'arrêt de `claude`.
- **Nouvelle tâche** : collée après `SessionStart`, en collage *bracketed* seulement si le programme a envoyé `ESC[?2004h`.
- **`Shift+Entrée`** : xterm.js envoie `\r` ; l'app envoie `ESC \r`, que Claude Code traite comme un retour à la ligne.
- **RUNNER** : `dotnet run` lit `launchSettings.json` en JSON strict. S'il ne l'est pas (commentaires, virgules en trop), l'app lit le profil elle-même et lance `dotnet run --no-launch-profile` avec ses variables. Les process sont arrêtés avec `taskkill /T /F`, et tous tués à la fermeture (`will-quit` et `window-all-closed`).
- **Re-rendu** : l'état arrive plusieurs fois par seconde ; les panneaux ne sont reconstruits que si leur HTML change, en gardant les positions de défilement.

## Tests

Les tests de bout en bout (Playwright + xvfb sous Linux, avec de faux `claude`, `dotnet` et `npm` qui appellent hooks et status line comme les vrais) ne sont pas encore dans le dépôt. L'app a été utilisée sous Windows avec le vrai Claude Code : sessions, permissions, outils, `/mcp`, contexte, usage et coût.
