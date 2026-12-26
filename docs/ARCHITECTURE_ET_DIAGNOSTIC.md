# KJL Airport Terminal & Plan Intelligence — Architecture, Diagnostic & Guide v2.0

## 1. Audit de l’existant (`kaisj/autocad-plan-intelligence`) & Diagnostic Technique
La v1 (`SHA 2e698c559562126ac5b996ba79ee43bd78925bcd`) fournissait un noyau solide pour le dialogue AutoCAD/DXF, mais n’était pas structurée comme une plateforme d’ingénierie aéroportuaire modulaire :
- **Points forts réutilisés et améliorés en v2** : marshaling `SynchronizationContext` + queue `Application.Idle` (évite les boucles `*Annuler*`), sécurité loopback `127.0.0.1` + jeton Bearer + `bridge-session.json`, mathématiques exactes des arcs `bulge` (code DXF `42`) et inversion `-Y` WCS→SVG, mode `READ_ONLY` par défaut, wrapper Electron durci (`contextIsolation`, `sandbox`).
- **Défauts corrigés en v2** :
  - Remplacement de l’interface plate à barres fixes de **630 px** par un **Studio CAO Hybride** (Mode Clair *Architectural CAD* + Mode Sombre *Control Tower Ops*) avec rail d’icônes `54px/208px`, tiroirs adaptatifs escamotables, dock flottant et barre timeline dédiée.
  - Découplage strict entre **géométrie brute**, **zonage fonctionnel**, **graphes/flux**, **BHS**, **scénarios**, **animation visuelle** et **avancement travaux**.
  - Remplacement du scan linéaire `ModelSpace` par un index `O(1)` UUID→Handle (`PersistentEntityIndex.cs`).
  - Suppression de la cible inutilisée `net9.0-windows` ; alignement sur `net48` (≤2024), `net8.0-windows` (2025–2026), `net10.0-windows` (2027 / R26.0).
  - Couverture de tests unitaires automatisés (`vitest run` — 21/21 tests passés).

## 2. Architecture Cible & Modèle de Données Commun (`IR v2.0`)
Schéma JSON Draft 2020-12 : `src/schema/ir-v2.schema.json`.
1. **Couche 1 — Géométrie & Niveaux** : `Drawing`, `Level` (multi-étages flexible : ajout/renommage/réordonnancement/offset/couleurs), `Layer`, `EntityGeometry` (contour brut, bulge, bounding box, centroïde, surface, périmètre).
2. **Couche 2 — Zonage Fonctionnel** : `Zone` (référence `geometryRefs` sans dupliquer la géométrie ; cascade d’identification 8 niveaux avec source & score de confiance ; fusion/séparation logique sans muter le DWG).
3. **Couche 3 — Graphes & Flux** : `CirculationNode` (dont connecteurs verticaux inter-niveaux), `CirculationSegment`, `Route`, `PassengerFlow`, `VehicleFlow`, `BaggageFlow`, `Equipment` (catalogue BHS 19 types sans capacités constructeur inventées).
4. **Couche 4 — Scénarios & Simulation** : `Scenario` (`BASE` verrouillé + deltas isolés), `ScenarioOverride`, `ValidationIssue`.
5. **Couche 5 — Métiers Indépendants** : `ProgressRecord` relié via `zoneId` (palette chantier indépendante), `Lot`, `ConstructionStatusDef`, `LayerViewPreset`.

## 3. Les 14 Modules Métier
1. Aperçu du Projet · 2. Plans, DWG & Bridge AutoCAD · 3. Zonage Fonctionnel · 4. Circulation Landside · 5. Circulation Airside · 6. Flux Passagers · 7. Système BHS (autonome) · 8. Circulation Véhicules · 9. Scénarios Opérationnels · 10. Visualisation Animée (**découplée du quantitatif**) · 11. Capacités & Analytics · 12. Avancement des Travaux · 13. Rapports & Exports (SVG cartouche, PNG, PDF impression, Excel `.xlsx` 7 onglets, CSV UTF-8, JSON v2, ZIP) · 14. Paramètres & Standards.

## 4. Guide Multi-Niveaux pour vos futurs DXF réels
1. Ouvrez **Plans & AutoCAD → Assistant DXF / JSON**.
2. Chargez un fichier `.dxf` ASCII (mode **Un fichier par étage** ou **Découper un DXF unique par correspondance de calques**).
3. Vérifiez/forcez l’unité (`mm`, `cm`, `m`, `in`, `ft`) si `$INSUNITS = 0`, décochez les calques techniques (cartouches, cotations), ajustez l’offset `X/Y` et créez de nouveaux niveaux si nécessaire.
4. L’import détecte automatiquement les contours fermés, applique la cascade de nommage et signale tout doute dans le **Centre QA**.

## 5. Hypothèses Explicites, Sécurité & Limites Connues
- **Données DÉMO** : le terminal préchargé (`L-1` BHS, `L0` Landside avec arcs `bulge`, `L1` Airside/Portes A1–A5) est clairement marqué `DEMO DATA` et sert uniquement à démontrer les moteurs et l’ergonomie.
- **Capacités & Formules** : la surface (`m²`) n’est **jamais** assimilée automatiquement à une capacité réglementaire ; le catalogue BHS de 19 équipements n’invente aucune capacité constructeur ; les temps de trajet signalent toute vitesse par défaut (`1,2 m/s` si non saisie).
- **Frontière Linux vs Windows** : le frontend, les 13 moteurs TypeScript, l’import DXF, les exports et la suite Vitest sont testés et compilés sous Linux. La compilation du bridge C#/.NET et les essais live dans AutoCAD requièrent Windows + Visual Studio 2022/2026 + SDK AutoCAD.
