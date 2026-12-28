# KJL Airport Terminal & Plan Intelligence

Plateforme d’ingénierie et de planification aéroportuaire complète (zonage fonctionnel, circulation Landside/Airside, flux passagers, système BHS autonome, circulation véhicules, scénarios opérationnels, visualisations animées, capacités & analytics temps réel, suivi des travaux) couplée à un **bridge AutoCAD multi-versions temps réel** lancé dynamiquement avec `npm run dev`.

## Architecture unifiée

- **Frontend** : React 19 + TypeScript + Tailwind CSS v4 + Recharts (graphiques temps réel) + rendu SVG natif multi-niveaux.
- **Serveur & Hub Bridge (`server.ts`)** : Express + WebSocket (`/ws/bridge`) + Vite middleware montés sur le **port dynamique de l’application** (`PORT`, défaut `3000`).
- **Plugin AutoCAD C#/.NET (`autocad-bridge/`)** : sources complètes multi-cibles (`net45`→`net48` pour AutoCAD 2015–2024, `net8.0-windows` pour 2025–2026, `net10.0-windows` pour 2027) issues de `KJL_CADWORKFOLOW2_-ULTIMATE-2027_V4_GM`.
- **Inventaire Python Windows (`backend/autocad_inventory.py`)** : détection automatique des variantes installées (AutoCAD, LT, Architecture, Civil 3D), des processus en cours et lancement direct depuis l’interface.
- **Thèmes & Guides** : 6 thèmes professionnels (3 clairs, 3 sombres) avec commutation instantanée, centre d’aide contextuel par module, infobulles `HelpTip`, notifications `ToastStack` et visite guidée interactive en 6 étapes.

## Démarrage rapide

```bash
npm install
npm run dev
```

Le serveur démarre simultanément l’interface web et le hub bridge REST/WebSocket sur `http://127.0.0.1:3000` (ou le port défini par `PORT`).

> **Une seule instance à la fois.** Si le démarrage affiche « Le port 3000 est déjà utilisé » (ou, sur d’anciennes versions, `WebSocket server error: Port 24678 is already in use`), une autre fenêtre `npm run dev` tourne encore — souvent un dossier dupliqué « (1) » laissé ouvert : fermez-la (Ctrl+C), ou tuez le processus en PowerShell :
> `Get-NetTCPConnection -LocalPort 3000,24678 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force }`
> puis relancez `npm run dev` dans le dossier canonique du projet. Depuis le correctif HMR, une seconde instance démarre proprement sur le port suivant (3001…) mais peut servir un code périmé — ne laissez pas les deux tourner.

## Scripts

- `npm run dev` : lance le Studio + Hub Bridge WebSocket sur le port dynamique.
- `npm run build` : compile le build de production dans `dist/`.
- `npm run lint` : vérification TypeScript (`tsc --noEmit`).
- `npm test` : suite de tests unitaires Vitest (175 tests, dont le flux Import Drawing DWG via Bridge, la publication gouvernée SyncOps, les scripts/chemins du Bridge et la gestion de projets fichiers).
- `npm run zip` : empaquetage archive ZIP.
- `npm run deploy:plugin` : compile, vérifie (10 gates) et déploie le Bridge AutoCAD (Windows + AutoCAD requis ; options transmises après `--`, ex. `npm run deploy:plugin -- --targets 2026 --verify-only`). Équivalent : `scripts/deploy-bridge.bat`.
- `npm run deploy:plugin:tests` : tests C# TCP/HTTP du plugin (`dotnet` requis).
- `npm run plugin:verify-live` : 12 sondes HTTP réelles contre le Bridge (`--port 5280` par défaut côté script).
- `npm run plugin:inventory` : inventaire des AutoCAD installés et des conflits de plugins.

## Gestion de projets fichiers (hors-ligne)

Menu **Projet** dans la barre supérieure (ou gestionnaire complet) :

- **Nouveau projet** : projet vierge valide (niveau L0 vide, catalogues métiers par défaut, scénario BASE verrouillé), prêt pour un import DWG/DXF réel.
- **Enregistrer** : copie nommée dans la **bibliothèque locale** du navigateur (rouvrable/supprimable depuis le gestionnaire) et/ou **fichier `.json` v2.0** exporté (archivage/partage, réouvrable sur un autre poste). L’**autosauvegarde navigateur** reste toujours active : le projet en cours est restauré au rechargement.
- **Ouvrir** : depuis la bibliothèque locale ou un fichier `.json` v2.0 (validation + normalisation à l’import ; confirmation demandée avant de remplacer un projet réel en cours).

Aucune de ces opérations n’exige le Bridge AutoCAD. **Sans Bridge**, le gestionnaire propose le mode **DEMO SIMULATION** (clairement étiqueté) pour tester projets, plans et imports sans AutoCAD ; avec un Bridge réel connecté, les DWG restent importables/synchronisables via le bouton **Import Drawing (DWG & DXF)**.

## Sélection par superposition (touche Tab)

Quand plusieurs objets se recouvrent au même endroit (zones, segments, nœuds, équipements BHS, flux, anomalies, géométries CAD importées sur différentes couches), un clic ordinaire ne sélectionne que l’objet du dessus. Cliquez ce point, puis **Tab** (ou **Maj+Tab**) bascule la sélection vers l’objet situé en dessous / au-dessus, en boucle. Une pastille indique « Objet 2/5 — Zone Z-01 · Tab / Maj+Tab ». Les géométries d’arrière-plan des couches DWG/DXF sont incluses dans la pile (inspecteur en lecture seule : couche CAD, type, handle, surface, centroïde) ; survoler un point puis Tab démarre aussi le cyclage. Seuls les objets visibles (réglages de couches) participent au cycle.

Dans le même esprit AutoCAD : **glisser** pour sélectionner par **fenêtre** — depuis le fond du plan en outil Sélection, ou avec l’outil dédié *Sélection par fenêtre*. Gauche→droite = fenêtre **inclus** (bleu, objets entièrement contenus) ; droite→gauche = **croisement** (vert, tout objet touché). Le compteur s’affiche en direct pendant le glisser ; **Maj** au relâchement ajoute à la sélection courante. **Ctrl+A** sélectionne tous les objets du niveau actif (mêmes règles de visibilité des couches). Un clic simple sur le fond garde son comportement (premier plan de la pile, Tab ensuite, ou désélection).

Sécurité d’édition et annulation :

- **Case « Déplacer zones »** (barre supérieure, mémorisée entre les sessions) : décochée, les zones et nœuds ne se déplacent plus à la souris — impossible de modifier une position par un glisser accidentel pendant une sélection ; les clics et sélections restent inchangés.
- **Ctrl+Z** annule la dernière modification, **Ctrl+Y** (ou Ctrl+Maj+Z) la rétablit — valables dans tous les modules, sans jamais interférer avec l’annulation de texte des champs de saisie.

**Édition directe des sommets (double-clic)** : double-cliquez une zone (zone de sûreté comprise) ou une ligne de flux pour passer en mode édition — les coins deviennent des poignées carrées à glisser pour modifier les dimensions (aperçu en direct, snap grille si activé), les **milieux de côtés orange** insèrent un nouveau sommet en les tirant, et **Alt+clic sur un coin/point** le supprime. Les poignées sont dimensionnées en pixels écran (~16 px à tout zoom et toute échelle de plan, mètres ou unités mm d’un import) pour rester toujours visibles et saisissables. Pendant le glisser, l’**accrochage** (case « Accrochage » de la barre supérieure, touche S, ou bouton dans la bannière d’édition) attire la poignée vers les extrémités des autres zones/dessins DWG, les milieux de côtés, les **intersections** de traits, le point le plus proche sur un trait, les nœuds et la grille, avec repère visuel (carré, triangle, X, cercle), étiquette et ouverture en pixels écran (12 px par défaut) ; la zone en cours d’édition est exclue des candidats. Les modes, le pas de grille, l’ortho, l’ouverture et des profils prédéfinis (Standard CAD, Précis, Grille guidée, Désactivé) se configurent dans **Paramètres & Normes** et sont mémorisés. Pendant un tracé (polygone, flux, rectangle), le **clic droit termine** le dessin, comme Entrée. Surface, périmètre, centroïde et boîte englobante sont recalculés au relâchement, en une seule étape annulable (Ctrl+Z). Échap ou le bouton « Terminer » quitte le mode. Les zones multi-parties restent déplaçables en bloc mais non déformables sommet par sommet (message explicite).

## TopoTwin — couverture topologique exacte (MVP)

Le moteur `topoTwinEngine` calcule la topologie réelle des zones sur leurs contours exacts (échantillonnés en mètres, arcs/bulges inclus), jamais sur les boîtes englobantes :

- **Recouvrements exacts** en m² entre zones du même niveau (intersection de polygones simples, concaves inclus), avec empreinte graphique, % de la plus petite zone, et détection des *slivers* (bandeaux fins, résidus de tracé) — utilisé par la validation (`OVERLAPPING_ZONES`, identifiant d’alerte inchangé) et le contrôle Airside/Public (seuil 15 % exact).
- **Frontières partagées** : longueur commune des bords colinéaires et segments superposés ; l’adjacence des zones (`adjacentZoneIds`) repose sur ces frontières réelles ou la distance exacte entre contours.
- **Traversées interdites exactes** : un segment de circulation est découpé à chaque intersection avec le contour d’une zone `FORBIDDEN` ; un clip de coin compte, un frôlement de frontière non.
- **Vue plan « Couverture TopoTwin »** (Vues → Symbologie) : zones en chevauchement en rouge (empreinte hachurée), frontières partagées en surbrillance, couverture saine en vert, avec surfaces d’union estimées par niveau.
- **Rapport TopoTwin** dans le module Rapports : synthèse par niveau (surface brute, recouvrements, union estimée, slivers), table des recouvrements exacts et export CSV.
- 📘 **Guide complet : [`TopoTwin.md`](TopoTwin.md)** — accès pas à pas, lecture de la carte Couverture, workflow des ouvertures (détection → enregistrement → édition), alertes de validation, exports CSV, FAQ et limites connues.
- **Ouvertures (portes/sas)** : une frontière partagée n’est pas une porte. Les `Opening` sont détectées uniquement sur preuve — segmentation de circulation franchissant la frontière, flux tracé, ou nœud CHECKPOINT/GATE/DOOR posé sur la frontière — puis enregistrées en un clic (module Rapports → TopoTwin → « Enregistrer les ouvertures détectées »). Enregistrées, elles sont cliquables sur le plan (symbologie Couverture) et éditables dans l’inspecteur (type, largeur libre — jamais inventée, état, direction, badge requis). La validation alerte sur les frontières restreinte/public sans ouverture contrôlée, les ouvertures hors frontière (>0,5 m) et les largeurs insuffisantes. Le **graphe PMR/évacuation** (module Rapports) calcule, sur les ouvertures enregistrées, les zones atteignables en accessibilité PMR (≥ 0,90 m, piéton, non fermé, ascenseur/rampe entre niveaux) depuis les entrées publiques et celles disposant d’une issue PMR — alertes `PMR_*` dans la validation.

Hypothèses MVP : anneaux simples non auto-intersectants ; les trous et contours multiples sont gérés par signes (+ extérieur / − trou). Les ouvertures (portes/sas) sont traitées par le moteur d’ouvertures ; la publication gouvernée vers AutoCAD relève de SyncOps (voir ci-dessous).

**SyncOps (publication gouvernée MVP).** Depuis l’onglet « SyncOps » du gestionnaire de plans : le Bridge scanne le DWG actif et ne remonte que les entités taguées par XDATA (regapp `KJL_ATI_SYNC` : UUID déterministe de zone, code, hash de contenu) ; l’app calcule un plan relu par l’utilisateur (create/update/retire/skip par zone, anneau extérieur en mètres, calques `KJL_ZONE_<CODE>`) ; la publication s’applique en une seule transaction AutoCAD (tout ou rien) et renvoie un journal permettant un rollback explicite. Aucune écriture sans confirmation ; la DEMO SIMULATION n’écrit jamais dans le DWG. Le bundle déployé s’appelle désormais **`KjlAirportTerminalIntelBridge`** (DLL `KjlAirportTerminalIntelBridge.dll`, appId `kjl-airport-terminal-intel-bridge`, version 3.2.0) : les anciens bundles `KJLAutomationStudioBridge.bundle` présents dans `%AppData%\Autodesk\ApplicationPlugins` doivent être supprimés pour éviter un double chargement.

## Connexion AutoCAD réelle (Windows)

1. Exécutez `scripts/deploy-bridge.bat` (ou `scripts/Build-Verify-Deploy-Bridge.ps1`).
2. Lancez AutoCAD et tapez `STARTDASHBOARD` si l’autoloader ne s’est pas activé automatiquement.
3. Cliquez sur le sélecteur **Bridge AutoCAD** en haut à droite de l’interface pour scanner, lancer une variante ou basculer en temps réel entre vos instances et plans ouverts.
4. Dans le gestionnaire de plans (module **Plans**), cliquez l’unique bouton **Import Drawing (DWG & DXF)** : un `.dxf` est importé directement ; un `.dwg` est ouvert en lecture seule via le Bridge (`POST /api/v1/document/open`), exporté en DXF (`POST /api/v1/document/export-dxf`, `Database.DxfOut`, fichier `<nom>.kjl-import.dxf`), relu par `server.ts` (même hôte Windows que le Bridge) puis chargé dans l’assistant d’import. Par défaut, le DWG choisi dans le sélecteur est **envoyé tel quel** à l’hôte AutoCAD (copie temporaire déposée par `server.ts` dans `Documents\KJLStudio\imports`, ouverte en lecture seule) — **aucun chemin à saisir**, comme pour un DXF. Le mode « chemin hôte » reste disponible en option avancée dans la modale pour les plans déjà présents sur la machine AutoCAD dont les XREF relatifs vivent dans leur dossier d’origine. En DEMO SIMULATION, aucune conversion n’est simulée : le flux l’indique explicitement. **Gros DWG** (ex. 40 Mo → DXF ASCII de plusieurs centaines de Mo) : l’ouverture et l’export disposent de budgets de plusieurs minutes (5 min / 15 min, avec minuteur visible dans la modale) ; si le DXF exporté dépasse la limite de lecture directe (40 Mo), le serveur l’inspecte en streaming et ne renvoie que les calques choisis dans la modale (« Importer ces calques »), jamais le fichier complet dans le navigateur. Même filtrage serveur pour un **DXF direct de grand projet** (> 40 Mo) choisi dans le sélecteur : envoyé au serveur local, inspecté puis filtré par calques — sans conversion Bridge. À l’ouverture d’un DWG, le Bridge neutralise temporairement les dialogues AutoCAD (FILEDIA/CMDDIA) pour éviter les blocages sur polices/XREF manquants.

> Sur Linux / environnement cloud (sans `acad.exe`), le mode matériel réel reste honnêtement inactif. Un mode **DEMO SIMULATION** clairement identifié permet de tester le basculement temps réel et la synchronisation bidirectionnelle.
