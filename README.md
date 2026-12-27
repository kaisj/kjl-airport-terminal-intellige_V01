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

## Scripts

- `npm run dev` : lance le Studio + Hub Bridge WebSocket sur le port dynamique.
- `npm run build` : compile le build de production dans `dist/`.
- `npm run lint` : vérification TypeScript (`tsc --noEmit`).
- `npm test` : suite de tests unitaires Vitest (55 tests, dont le flux Import Drawing DWG via Bridge et la garde des scripts/chemins du Bridge).
- `npm run zip` : empaquetage archive ZIP.
- `npm run deploy:plugin` : compile, vérifie (10 gates) et déploie le Bridge AutoCAD (Windows + AutoCAD requis ; options transmises après `--`, ex. `npm run deploy:plugin -- --targets 2026 --verify-only`). Équivalent : `scripts/deploy-bridge.bat`.
- `npm run deploy:plugin:tests` : tests C# TCP/HTTP du plugin (`dotnet` requis).
- `npm run plugin:verify-live` : 12 sondes HTTP réelles contre le Bridge (`--port 5280` par défaut côté script).
- `npm run plugin:inventory` : inventaire des AutoCAD installés et des conflits de plugins.

## Connexion AutoCAD réelle (Windows)

1. Exécutez `scripts/deploy-bridge.bat` (ou `scripts/Build-Verify-Deploy-Bridge.ps1`).
2. Lancez AutoCAD et tapez `STARTDASHBOARD` si l’autoloader ne s’est pas activé automatiquement.
3. Cliquez sur le sélecteur **Bridge AutoCAD** en haut à droite de l’interface pour scanner, lancer une variante ou basculer en temps réel entre vos instances et plans ouverts.
4. Dans le gestionnaire de plans (module **Plans**), cliquez l’unique bouton **Import Drawing (DWG & DXF)** : un `.dxf` est importé directement ; un `.dwg` est ouvert en lecture seule via le Bridge (`POST /api/v1/document/open`), exporté en DXF (`POST /api/v1/document/export-dxf`, `Database.DxfOut`, fichier `<nom>.kjl-import.dxf`), relu par `server.ts` (même hôte Windows que le Bridge) puis chargé dans l’assistant d’import. Le DWG doit exister sur l’hôte AutoCAD Windows : saisissez son chemin complet (ex. `C:\Plans\Terminal_T1.dwg`). En DEMO SIMULATION, aucune conversion n’est simulée : le flux l’indique explicitement.

> Sur Linux / environnement cloud (sans `acad.exe`), le mode matériel réel reste honnêtement inactif. Un mode **DEMO SIMULATION** clairement identifié permet de tester le basculement temps réel et la synchronisation bidirectionnelle.
