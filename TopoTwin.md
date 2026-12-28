# Couverture TopoTwin — Guide complet (MVP + Openings)

> **TopoTwin** est le jumeau topologique du plan : il calcule les relations
> **exactes** entre vos zones (recouvrements en m², frontières partagées,
> passages réels) sur les **contours des polygones**, jamais sur les boîtes
> englobantes. Ce document est le mode d’emploi complet : où cliquer, ce que
> chaque couleur signifie, comment les **ouvertures (portes/sas)** sont
> détectées et enregistrées, quelles alertes la validation produit, et
> comment exporter les résultats.

---

## 1. Accès rapide (le chemin exact)

> ⚠️ Le bouton « Vues » n’existe **que sur un plan affiché**. Sur le tableau
> de bord Aperçu, Rapports, Plans ou Paramètres, il est normal de ne pas le
> voir : bascule d’abord sur un module avec plan.

### Méthode A — panneau de gauche (la plus simple)
1. Dans le **rail d’icônes à gauche**, clique sur le module **« Zonage »**.
2. Dans le panneau de gauche (liste des zones), juste sous le champ
   « Filtrer zones... », ouvre le menu déroulant **« Couleur par Catégorie »**.
3. Choisis **« Couverture TopoTwin (exact) »** (dernière option).

### Méthode B — barre d’outils du plan
1. Ouvre une vue plan (ex. module **Zonage**).
2. En haut de la zone du plan, tout à droite après les boutons zoom **+ / −**,
   clique le bouton **« Vues ▾ »** (icône couches).
3. En bas du menu déroulant, section **« Symbologie »**, choisis
   **« Couverture TopoTwin (exact) »**.

### Résultat attendu
- Les zones se recolorent selon leur état topologique (voir §3).
- Une **légende** apparaît en bas à gauche du plan :
  « Couverture TopoTwin — calcul exact des polygones », les compteurs de
  recouvrements/frontières/ouvertures, et les surfaces par niveau.

---

## 2. Ce que TopoTwin calcule exactement

Tous les calculs portent sur les **contours échantillonnés en mètres** des
géométries des zones (arcs/bulges échantillonnés comme à l’écran ;
cercle/ellipse échantillonnés ; trous et contours multiples gérés par signes
extérieur/trou).

| Calcul | Signification | Utilisé par |
|---|---|---|
| **Recouvrement exact (m²)** | Aire réelle de l’intersection des contours de deux zones du même niveau | Validation, carte Couverture, rapport |
| **Empreinte du recouvrement** | Polygone(s) de la zone commune, dessinés en rouge hachuré | Plan (symbologie Couverture) |
| **Frontière partagée** | Longueur des portions de bords **colinéaires superposées** entre deux zones + segments dessinés | Plan, adjacence, ouvertures |
| **Distance exacte entre contours** | Plus courte distance réelle entre deux outlines (0 si touchant/croisant) | Adjacence des zones |
| **Surface d’union estimée** | Surface brute − somme des recouvrements par paires (exacte hors chevauchements triples) | Légende plan, rapport par niveau |
| **Sliver** | Recouvrement résiduel : ≤ 1 % de la plus petite zone, ou ≤ 0,5 m², ou épaisseur estimée < 0,75 m | Rapport, légende |

**Hypothèses du MVP** : polygones simples (non auto-intersectants). Deux zones
qui se **touchent** sans se recouvrir donnent un recouvrement de **0 m²**
(exactement, sans epsilon parasite).

---

## 3. Lire la carte « Couverture TopoTwin »

| Rendu sur le plan | Sens |
|---|---|
| Zone **rouge** + empreinte **hachurée rouge** | Au moins un recouvrement exact avec une autre zone du niveau |
| Zone/frontière **sarcelle (teal)** surlignée | Frontière partagée avec une zone voisine (le trait épais suit le bord commun) |
| Zone **verte** | Couverture saine (aucun recouvrement) ou zone isolée sans voisin |
| Ouverture **en tirets ambre** | Passage détecté mais **pas encore enregistré** (voir §5) |
| Ouverture **pleine sarcelle** cliquable | Ouverture enregistrée, passage ordinaire |
| Ouverture **pleine rouge** | Ouverture contrôlée (checkpoint / sas) |
| Ouverture **bleue** | Ouverture sélectionnée (clic) |

Compteurs de la légende (bas à gauche) : nombre de recouvrements exacts,
nombre de frontières partagées (≥ 5 cm), ouvertures enregistrées/détectées,
puis par niveau : union estimée · recouvrement total · slivers.

---

## 4. Les ouvertures (Opening) — concept

Une **frontière partagée n’est pas une porte** : un mur commun de 20 m ne
prouve aucun passage. Une `Opening` (porte, sas, passe-bagages, portail
véhicule, passage) n’est donc créée que sur **preuve**, jamais sur la seule
géométrie, et sa **largeur reste inconnue tant qu’elle n’est pas déclarée**
(épistémique : `null` = « non renseignée »).

### 4.1 Preuves acceptées et confiance

| Preuve | Confiance | Type produit |
|---|---|---|
| Nœud **CHECKPOINT** sur la frontière (tol. 1 m) | 0,90 | `SECURITY_CHECKPOINT` (contrôlé) |
| Nœud **VEHICLE_ACCESS** sur la frontière | 0,85 | `VEHICLE_GATE` |
| Nœud **GATE** sur la frontière | 0,80 | `PASSAGE` |
| Nœud **DOOR** sur la frontière | 0,80 | `DOOR` |
| **Segment** de circulation franchissant la frontière | 0,70 | `PASSAGE` (ou `VEHICLE_GATE` si modes véhicule) |
| **Flux tracé** franchissant la frontière | 0,60 | `PASSAGE` (`BAGGAGE_PASS` si flux GOODS) |
| **Bloc CAD porte** (`INSERT` nommé Door/Porte…) accroché à la frontière (tol. 2 m) | 0,70–0,92 | `DOOR` / `AIRLOCK_SAS` / `VEHICLE_GATE` selon le nom |

Règles de fusion :
- deux preuves à **moins de 1 m** sur la même paire de zones = **une seule**
  ouverture candidate ;
- si une preuve checkpoint fusionne avec un franchissement, le résultat est
  promu **`SECURITY_CHECKPOINT` contrôlé** (confiance ≥ 0,88) ;
- la largeur déclarée du segment (si renseignée) est reprise ; sinon la
  largeur reste **non renseignée** ;
- une ouverture **manuelle** ou **CAD** déjà enregistrée « couvre » toute
  candidate détectée à moins de 1 m sur la même paire (aucun doublon).

### 4.1 bis Blocs CAD « porte » détectés à l’import (gagnez du temps)

À l’import DXF (ou DWG via le Bridge), les blocs **INSERT** sont conservés
comme repères `BlockReference` nommés (point d’insertion, échelle, rotation,
calque). Si le nom du bloc évoque une porte, TopoTwin en fait automatiquement
une ouverture candidate dès que le bloc est à moins de **2 m** d’une frontière
partagée :

- **Mots-clés reconnus** (FR/EN, camelCase inclus) : `door`, `doors`, `porte`,
  `portes`, `PorteCoupeFeu`, `DoorDoubleFlushPanel`… ; un bloc `sas`/`airlock`
  est aussi une ouverture ; `vehicle`/`shutter`/`garage` → portail véhicule.
  Les fenêtres et le mobilier ne sont **jamais** classés portes.
- **Dimensions lues dans le nom** : `2400x2400` (mm), `90x210` (cm),
  `36x80` (pouces)… — l’unité est déduite automatiquement (plage plausible
  d’une porte). Exemple réel :
  `BHY-Door-Double Flush Panel - …_2400x2400_…` → porte double, **2,40 m**.
- **Repli géométrie** : sans dimensions dans le nom, la largeur peut venir de
  l’emprise du bloc (plage plausibilité 0,40–6 m), marquée « estimée ».
- La largeur reste une **estimation étiquetée** (source du bloc), révisable
  dans l’inspecteur ; elle n’est jamais présentée comme mesurée.
- Ces candidates se fusionnent avec les autres preuves (< 1 m, même paire) et
  s’enregistrent via le même bouton **Rapports** — ou sont **dédupliquées**
  si vous les avez déjà posées à la main.

### 4.1 ter Création manuelle au clic

Bouton **« Ouverture »** (barre d’outils du plan, icône porte) : l’outil
s’active et force la symbologie **Couverture TopoTwin**. Cliquez ensuite
**directement sur une frontière partagée** (trait turquoise) : une ouverture
`OP-NN` est créée **exactement à l’endroit cliqué** (accrochée au segment),
sélectionnée dans l’inspecteur pour renseigner sa largeur libre. Cliquez
d’autres frontières pour continuer ; **Sélection** pour arrêter. Si une
ouverture existe déjà à moins de 1 m, elle est simplement sélectionnée
(aucun doublon). Largeur initiale : **non renseignée** (pas d’invention).

### 4.2 Workflow complet (détecter → enregistrer → éditer)

1. **Détecter (automatique, en direct)** : en symbologie Couverture, les
   candidates apparaissent en **tirets ambre** sur le plan. Aucune donnée
   n’est encore enregistrée.
2. **Enregistrer** : module **Rapports** → panneau **TopoTwin** → section
   « Ouvertures — portes, sas & passages entre zones » → bouton
   **« Enregistrer les ouvertures détectées »**.
   - Une seule étape annulable (**Ctrl+Z**) ;
   - codes **OP-01, OP-02…** séquentiels, identifiants déterministes ;
   - **idempotent** : réenregistrer ne crée aucun doublon (< 1 m, même paire).
3. **Cliquer une ouverture** sur le plan (symbologie Couverture) : elle devient
   bleue et l’**inspecteur à droite** s’ouvre :
   - **Nom**, **Type** (Porte / Sas / Point de contrôle sûreté / Passe-bagages /
     Portail véhicule / Passage / Non qualifié) ;
   - **Largeur libre (m)** — vide = non renseignée (jamais inventée) ;
   - **État** : Ouvert / Fermé / Contrôlé / Inconnu ;
   - **Direction** : bidirectionnel, A→B, B→A ;
   - **Badge requis** : dérivé des zones, Alpha, Bravo, Charlie ou Public ;
   - zones liées, niveau, position, source, confiance, preuve textuelle ;
   - **Supprimer l’ouverture** (avec confirmation).
4. Les modifications sont **autosauvegardées** avec le projet (navigateur et
   export JSON v2).

### 4.3 Graphe PMR / évacuation (sur les ouvertures enregistrées)

Une fois des ouvertures **enregistrées**, le moteur `pmrGraphEngine`
construit un graphe zones + ouvertures (les candidates détectées ne comptent
pas : un parcours d’évacuation ne se base que sur du validé) et répond :

- **Qui est atteignable en PMR depuis les entrées publiques ?**
  (zones PUBLIC reliées à l’extérieur ou contenant un nœud ENTRANCE) ;
- **Qui peut sortir en PMR / à pied vers l’extérieur ?**
  Les directions d’ouvertures sont respectées (A→B ne va que dans un sens).
- **Règles PMR** : franchissement piéton (ni portail véhicule ni passe-bagages),
  état non fermé, **largeur libre connue ≥ 0,90 m**. Une largeur inconnue
  n’est jamais inventée : l’arête est piétonne mais **non conforme** (« à
  vérifier »). Les liaisons verticales **ascenseur/rampe** relient les niveaux
  en PMR ; escalier/escalator ne relient qu’à pied.
- **Où sont les goulots ?** ouvertures piétonnes < 0,90 m, zones isolées
  (aucune ouverture), zones sans issue.

Résultats visibles dans **Rapports → TopoTwin → « Graphe PMR / évacuation »**
(compteurs + listes de zones/openings en cause) et dans les alertes de
validation **`PMR_OPENING_TOO_NARROW`**, **`PMR_ZONE_UNREACHABLE`**,
**`PMR_NO_EGRESS`** (émises uniquement si le modèle porte des ouvertures
enregistrées). Le seuil 0,90 m est paramétrable dans le moteur
(`analyzePmrGraph(project, { minWidthM })`, `findPmrPath(...)` pour le plus
court parcours conforme entre deux zones, avec sa largeur d’étranglement).

---

## 5. Alertes de validation liées à TopoTwin

| Code | Déclencheur | Gravité | Correctif |
|---|---|---|---|
| `OVERLAPPING_ZONES` | Recouvrement **exact** > 45 % de la plus petite zone (et > 0,05 m²) | warning | Corriger les contours ou fusion logique |
| `AIRSIDE_BOUNDARY_NO_CONTROLLED_OPENING` | Frontière ≥ 0,5 m entre zone restreinte (Airside) et zone publique **sans** sas/checkpoint détecté ou enregistré | warning | Enregistrer une ouverture contrôlée sur cette frontière |
| `OPENING_OFF_BOUNDARY` | Ouverture à plus de **0,5 m** de la frontière partagée de ses deux zones | warning | Replacer l’ouverture sur le bord commun |
| `OPENING_NARROW` | Largeur déclarée < **0,8 m** (passage) ou < **2,5 m** (portail véhicule) | warning | Élargir ou requalifier le type |
| `OPENING_UNKNOWN_ZONE` | Ouverture référençant une zone introuvable | warning | Relier à deux zones existantes ou supprimer |

Les identifiants d’alertes sont **stables** d’un calcul à l’autre : un statut
manuel déjà posé (Résolu / Ignoré / Accepté) est conservé.

---

## 6. Rapport TopoTwin (module Rapports)

Le panneau **« TopoTwin — Couverture exacte des zones (MVP) »** affiche :

- par niveau : zones, **surface brute**, **recouvrements**, **union estimée**,
  **slivers** ;
- la table des recouvrements exacts (m², % de la plus petite zone, badge
  « sliver » ou « à corriger ») ;
- la section **Ouvertures** (enregistrées + détectées) avec le bouton
  d’enregistrement ;
- le nombre de frontières partagées détectées.

**Export CSV** (« Exporter la couverture (CSV) », UTF-8 avec BOM, `;`) :
séctions Niveaux · Recouvrements · Frontières partagées · **Ouvertures**
(`ENREGISTREE` / `DETECTEE`, type, zones, largeur, état, source, confiance).

---

## 7. Modèle de données (schéma v2)

`AirportProject.openings?` est **optionnel** : les anciens fichiers JSON
s’ouvrent sans perte (tableau par défaut `[]` à la normalisation).
Enregistrement d’une ouverture :

| Champ | Contenu |
|---|---|
| `id` | `opening-<hash déterministe>` (paire de zones + position) |
| `code` / `name` | `OP-01`, « OP-01 · ZONE-A ↔ ZONE-B » |
| `levelId`, `zoneAId`, `zoneBId` | Niveau et zones liées (`zoneBId: null` = extérieur, prévu) |
| `kind` | `DOOR` · `AIRLOCK_SAS` · `SECURITY_CHECKPOINT` · `BAGGAGE_PASS` · `VEHICLE_GATE` · `PASSAGE` · `UNKNOWN` |
| `position` / `angleRad` | Point WCS (m) sur la frontière + direction du bord (rendu du glyphe) |
| `widthMeters` | `MeasuredValue` m — `value: null` si jamais déclarée |
| `requiredBadgeTier?` | Alpha / Bravo / Charlie / Public (sinon dérivé des zones) |
| `direction` / `state` | `BIDIRECTIONAL\|A_TO_B\|B_TO_A` · `OPEN\|CLOSED\|CONTROLLED\|UNKNOWN` |
| `source` / `confidence` | Preuve (§4.1) et score 0..1 |
| `evidenceFr` / `evidenceEn` | Phrase de preuve (« Segment SEG-1 franchit… ») |

---

## 8. Limites connues du MVP (honnêteté technique)

- **Création manuelle par clic frontière** : pas encore d’outil « poser une
  porte au clic » — la création passe par la détection sur preuve
  (segments/flux/nœuds). L’édition complète est disponible après enregistrement.
- **Graph connectivity** : les itinéraires restent calculés par nœuds/segments ;
  les ouvertures ne servent pas encore de raccourcis de graphe (PMR/évacuation
  = chantier suivant).
- **Publication AutoCAD (SyncOps)** : les ouvertures ne sont pas encore
  écrites dans le DWG (XDATA) — l’application reste la source de vérité métier.
- **Polygones simples** requis : un contour auto-intersectant peut fausser les
  aires (les zones CAD/DXF bien formées ne sont pas concernées).
- L’union par niveau est une **estimation** exacte hors chevauchements triples.

---

## 9. Vérifier soi-même (30 secondes)

```bash
npm test     # 126 tests, dont tests/topo_twin.test.ts (14) et tests/openings.test.ts (9)
npm run lint # tsc --noEmit
npm run build
```

Scénario manuel de contrôle :
1. Ouvre le projet démo, module **Zonage**, active « Déplacer zones ».
2. Glisse une zone pour la superposer partiellement à sa voisine →
   symbologie **Couverture TopoTwin** : empreinte rouge + validation
   « Recouvrement exact TopoTwin : X m² ».
3. Annule (**Ctrl+Z**) : les zones se retouchent, recouvrement = 0.
4. Module **Rapports** : le panneau TopoTwin reflète les mêmes chiffres ;
   exporte le CSV et ouvrez-le dans Excel.

---

## 10. Dépannage (FAQ)

**Je ne trouve pas le bouton « Vues ».**
Il est dans la barre d’outils **du plan**, en haut à droite de la zone du plan
(à droite des zooms). Si aucun plan n’est affiché (tableau de bord, Rapports,
Plans, Paramètres), il n’existe pas : va sur **Zonage**.

**La légende TopoTwin n’apparaît pas.**
Tu n’es pas en symbologie Couverture : re-choisis « Couverture TopoTwin
(exact) » (§1). La légende est en bas à gauche du plan.

**« Aucune ouverture détectée » alors que deux zones se touchent.**
Normal : un mur commun ne suffit pas. Il faut une **preuve** : un segment ou un
flux qui traverse la frontière, ou un nœud checkpoint/porte posé dessus (§4.1).

**La largeur de mon ouverture est vide.**
C’est voulu : la largeur n’est jamais déduite de la longueur du mur. Renseigne-la
dans l’inspecteur après enregistrement (largeur libre réelle du passage).

**Le bouton « Enregistrer les ouvertures » est grisé.**
Toutes les candidates sont déjà enregistrées (ou il n’y en a aucune).

**Je clique l’ouverture et rien ne se passe.**
Vérifie que tu es en symbologie **Couverture TopoTwin** et que l’ouverture est
**enregistrée** (glyphe plein, pas les tirets ambre réservés à la détection).

**Mes anciens projets perdent leurs ouvertures ?**
Non : le champ est optionnel et normalisé à `[]` ; les ouvertures enregistrées
voyagent dans l’export JSON v2 et l’autosauvegarde navigateur.

---

## 11. Carte du code

| Fichier | Rôle |
|---|---|
| `src/engines/topoTwinEngine.ts` | Géométrie exacte : intersections, frontières, distances, traversées, rapport de couverture |
| `src/engines/openingEngine.ts` | Détection des ouvertures (preuves + blocs CAD porte), création manuelle, enregistrement, contrôle de placement |
| `src/engines/validationEngine.ts` | Alertes `OVERLAPPING_ZONES` + 4 alertes Opening |
| `src/engines/pmrGraphEngine.ts` | Graphe PMR/évacuation (zones + ouvertures enregistrées, ≥ 0,90 m, directions, liaison verticale ascenseur/rampe), `findPmrPath` |
| `src/engines/circulationEngine.ts` | Traversées interdites exactes (sous-segments) |
| `src/engines/zoneIntelligenceEngine.ts` | Adjacence des zones sur contours réels |
| `src/engines/airsideSecurityEngine.ts` | Conflit Public/Airside en intersection exacte |
| `src/components/PlanCanvas.tsx` | Symbologie Couverture, empreintes, glyphes d’ouvertures cliquables |
| `src/components/views/ReportsView.tsx` | Panneau TopoTwin + Ouvertures + exports CSV |
| `src/components/RightInspectorDrawer.tsx` | Édition d’une ouverture sélectionnée |
| `src/components/HelpCenter.tsx` | Aide contextuelle Zonage : section TopoTwin & Ouvertures + étapes du guide Zonage |
| `src/schema/types.ts` | `Opening`, `OpeningKind`, champ `AirportProject.openings?` |
| `tests/topo_twin.test.ts` · `tests/openings.test.ts` · `tests/pmr_graph.test.ts` · `tests/cad_openings.test.ts` | 14 + 9 + 7 + 14 tests |

## 12. Feuille de route (la suite TopoTwin)

1. ~~Création manuelle~~ **livrée** : outil « Ouverture » au clic sur une
   frontière partagée (voir §4.1 ter). Reste éventuellement le glisser-déplacer
   du glyphe.
2. ~~Graphe PMR / évacuation~~ **livré** : voir §4.3 ci-dessous.
3. **SyncOps** : publication des ouvertures/zones dans AutoCAD (XDATA
   `KJL_APP_UUID`) avec diff et rollback.
4. **Pulse temporel** : charges par tranche horaire sur ce socle topologique fiable.
