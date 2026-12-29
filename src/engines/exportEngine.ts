/**
 * Export Engine — Real professional exports:
 *   - SVG with engineering cartouche (title, project, level, scenario, scale, legend, date, DEMO banner)
 *   - PNG rasterized via HTMLCanvas from SVG
 *   - Multi-sheet Excel (.xlsx) via SheetJS
 *   - CSV (UTF-8 BOM for Excel)
 *   - Versioned JSON project backup
 *   - Complete ZIP archive via JSZip
 */
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import type { AirportProject } from '../schema/types';
import { computeProjectAnalytics } from './analyticsEngine';
import { computeConstructionSummary } from './constructionProgressEngine';
import { compareScenarios } from './scenarioEngine';
import {
  getRequiredSecurityBadgeForZone,
  RESTRICTED_ACCESS_LEVELS,
  verifyAirsideZoneAccess,
} from './airsideSecurityEngine';
import { analyzePmrGraph, PMR_DEFAULT_MIN_WIDTH_M } from './pmrGraphEngine';

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 500);
}

export function exportProjectJson(project: AirportProject, filename?: string): void {
  const json = JSON.stringify(project, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  triggerDownload(blob, filename ?? `${project.code.toLowerCase()}-v2.json`);
}

function escapeCsv(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\n;]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function exportZonesCsv(project: AirportProject): void {
  const catById = new Map(project.categories.map((c) => [c.id, c]));
  const lotById = new Map(project.lots.map((l) => [l.id, l]));
  const lvById = new Map(project.levels.map((l) => [l.id, l]));
  const recByZ = new Map(project.progressRecords.map((r) => [r.zoneId, r]));
  const header = ['Code', 'Nom', 'Niveau', 'Catégorie', 'Domaine', 'Lot', 'Surface_m2', 'Périmètre_m', 'Accès', 'Cap_Théorique', 'Source_ID', 'Confiance', 'Statut_Travaux', 'Avancement_%', 'Entreprise'];
  const rows = project.zones.map((z) => {
    const cat = catById.get(z.categoryId);
    const lot = lotById.get(z.lotId ?? '');
    const lv = lvById.get(z.levelId);
    const rec = recByZ.get(z.id);
    return [
      z.code, z.name, lv?.code ?? z.levelId, cat?.name ?? z.categoryId, cat?.domain ?? '',
      lot?.name ?? '', z.areaMeters2.toFixed(2), z.perimeterMeters.toFixed(2), z.accessRestriction,
      z.theoreticalCapacity.value ?? '', z.identificationSource, Math.round(z.identificationConfidence * 100) + '%',
      rec?.status ?? '', rec?.percentComplete ?? 0, rec?.contractor ?? '',
    ].map(escapeCsv).join(';');
  });
  const csv = '\uFEFF' + [header.join(';'), ...rows].join('\n');
  triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${project.code.toLowerCase()}-zones.csv`);
}

export function exportProjectXlsx(project: AirportProject, activeScenarioId: string): void {
  const wb = XLSX.utils.book_new();
  const catById = new Map(project.categories.map((c) => [c.id, c]));
  const lotById = new Map(project.lots.map((l) => [l.id, l]));
  const lvById = new Map(project.levels.map((l) => [l.id, l]));
  const recByZ = new Map(project.progressRecords.map((r) => [r.zoneId, r]));

  // Sheet 1: Project Meta
  const metaRows = [
    ['Projet', project.name],
    ['Code', project.code],
    ['Schéma IR', project.schemaVersion],
    ['Données de démonstration', project.isDemoData ? 'OUI (FICTIF)' : 'NON'],
    ['Scénario actif', project.scenarios.find((s) => s.id === activeScenarioId)?.name ?? activeScenarioId],
    ['Date export', new Date().toISOString()],
    ['Nb niveaux', project.levels.length],
    ['Nb zones', project.zones.length],
    ['Nb nœuds', project.nodes.length],
    ['Nb segments', project.segments.length],
    ['Nb équipements BHS', project.equipment.length],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(metaRows), 'Synthese');

  // Sheet 2: Zones
  const zoneRows = project.zones.map((z) => ({
    Code: z.code,
    Nom: z.name,
    Niveau: lvById.get(z.levelId)?.code ?? z.levelId,
    Categorie: catById.get(z.categoryId)?.name ?? '',
    Domaine: catById.get(z.categoryId)?.domain ?? '',
    Lot: lotById.get(z.lotId ?? '')?.name ?? '',
    Surface_m2: z.areaMeters2,
    Perimetre_m: z.perimeterMeters,
    Acces: z.accessRestriction,
    Capacite_Theorique: z.theoreticalCapacity.value ?? 'N/D',
    Source_Capacite: z.theoreticalCapacity.dataSource,
    Source_ID: z.identificationSource,
    Confiance_Pct: Math.round(z.identificationConfidence * 100),
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(zoneRows), 'Zones_Surfaces');

  // Sheet 3: Passenger Flows
  const analytics = computeProjectAnalytics(project, activeScenarioId);
  const flowRows = project.passengerFlows.map((f) => ({
    Code: f.code,
    Nom: f.name,
    Type: f.type,
    Perimetre: f.scope,
    Debit_pax_h: f.hourlyRate.value ?? 'N/D',
    Source: f.hourlyRate.dataSource,
    Distance_m: analytics.passengerAnalysis.flowMetrics[f.id]?.distanceMeters ?? '',
    Temps_Estime_s: analytics.passengerAnalysis.flowMetrics[f.id]?.estimatedTravelTimeSec ?? 'N/D',
    Periode: f.periodLabel,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(flowRows), 'Flux_Passagers');

  // Sheet 4: BHS Equipment
  const bhsRows = analytics.bhsAnalysis.equipmentLoads.map((e) => ({
    Code: e.code,
    Nom: e.name,
    Type: e.type,
    Niveau: lvById.get(e.levelId)?.code ?? e.levelId,
    Statut: e.status,
    Charge_bags_h: e.loadBagsPerHour,
    Capacite_bags_h: e.capacityBagsPerHour ?? 'N/D',
    Utilisation_Pct: e.utilizationPct ?? 'N/D',
    Diagnostic: e.health,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(bhsRows), 'BHS_Equipements');

  // Sheet 5: Scenarios Comparison
  const comp = compareScenarios(project, project.scenarios.map((s) => s.id));
  const scnRows = comp.map((c) => ({
    Code: c.code,
    Nom: c.name,
    Verrouille: c.isLocked ? 'OUI' : 'NON',
    Pax_h: c.summary.totalPaxPerHour,
    Bags_h: c.summary.totalBagsPerHour,
    Veh_h: c.summary.totalVehiclesPerHour,
    Temps_Moyen_s: c.summary.avgTravelTimeSec ?? 'N/D',
    Segments_Surcharges: c.summary.overloadedSegments.length,
    BHS_Satures: c.summary.overloadedEquipment.length,
    Conflits_Croisement: c.summary.crossingConflicts,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(scnRows), 'Scenarios');

  // Sheet 6: Construction Progress
  const progSummary = computeConstructionSummary(project.zones, project.lots, project.progressRecords, project.constructionStatuses);
  const progRows = project.zones.map((z) => {
    const r = recByZ.get(z.id);
    return {
      Zone_Code: z.code,
      Zone_Nom: z.name,
      Lot: lotById.get(z.lotId ?? '')?.name ?? '',
      Surface_m2: z.areaMeters2,
      Statut: r?.status ?? 'NOT_STARTED',
      Avancement_Pct: r?.percentComplete ?? 0,
      Entreprise: r?.contractor ?? '',
      Responsable: r?.responsible ?? '',
      Debut_Prevu: r?.plannedStart ?? '',
      Fin_Prevue: r?.plannedEnd ?? '',
      Fin_Reelle: r?.actualEnd ?? '',
      Observations: r?.observations ?? '',
    };
  });
  progRows.push({
    Zone_Code: 'TOTAL',
    Zone_Nom: `Moy. simple ${progSummary.simpleAveragePct}% / Pondérée ${progSummary.weightedAveragePct}%`,
    Lot: '',
    Surface_m2: progSummary.totalAreaM2,
    Statut: '',
    Avancement_Pct: progSummary.weightedAveragePct,
    Entreprise: '',
    Responsable: '',
    Debut_Prevu: '',
    Fin_Prevue: '',
    Fin_Reelle: '',
    Observations: `Exécutée: ${progSummary.executedAreaM2} m² / Restante: ${progSummary.remainingAreaM2} m²`,
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(progRows), 'Avancement_Travaux');

  // Sheet 7: Validation Issues
  const issueRows = project.validationIssues.map((i) => ({
    Severite: i.severity,
    Categorie: i.category,
    Code: i.code,
    Titre: i.titleFr,
    Description: i.descriptionFr,
    Statut: i.status,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(issueRows), 'Anomalies_QA');

  // Sheet 8: Security Compliance & Mandatory Badges (Alpha / Bravo / Charlie)
  const securityRows = buildSecurityComplianceRows(project);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(securityRows), 'Surete_Badges_ABC');

  // Sheet 9: Openings & Bays
  const openingRows = buildOpeningsRows(project);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(openingRows.length > 0 ? openingRows : [{ Note: 'Aucune ouverture enregistrée.' }]), 'Ouvertures_Baies');

  // Sheet 10: PMR Compliance Summary
  const pmrRows = buildPmrComplianceRows(project);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(pmrRows), 'Conformite_PMR');

  const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  triggerDownload(
    new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `${project.code.toLowerCase()}-report.xlsx`
  );
}

function buildOpeningsRows(project: AirportProject) {
  const lvById = new Map(project.levels.map((l) => [l.id, l]));
  const zById = new Map(project.zones.map((z) => [z.id, z]));
  return (project.openings ?? []).map((op) => {
    const w = op.widthMeters?.value ?? null;
    const isPed = op.kind !== 'VEHICLE_GATE' && op.kind !== 'BAGGAGE_PASS';
    const pmrStatus = !isPed
      ? 'N/A_NON_PIETON'
      : op.state === 'CLOSED'
        ? 'FERMEE'
        : w === null
          ? 'A_VERIFIER_LARGEUR_INCONNUE'
          : w >= PMR_DEFAULT_MIN_WIDTH_M
            ? 'CONFORME_PMR'
            : 'NON_CONFORME_ETROITE';
    return {
      Code: op.code,
      Type: op.kind,
      Niveau: lvById.get(op.levelId)?.code ?? op.levelId,
      Zone_A: zById.get(op.zoneAId)?.code ?? op.zoneAId,
      Zone_B: op.zoneBId ? (zById.get(op.zoneBId)?.code ?? op.zoneBId) : 'EXT',
      Largeur_m: w ?? 'N/D',
      Direction: op.direction,
      Etat: op.state,
      Conformite_PMR: pmrStatus,
      Source: op.source,
      Confiance_Pct: Math.round(op.confidence * 100),
    };
  });
}

function buildPmrComplianceRows(project: AirportProject) {
  const pmr = analyzePmrGraph(project);
  const lvById = new Map(project.levels.map((l) => [l.id, l]));
  const catById = new Map(project.categories.map((c) => [c.id, c]));
  const unreachable = new Set(pmr.unreachableZones.map((z) => z.id));
  const noEgress = new Set(pmr.noPmrEgressZones.map((z) => z.id));
  const isolated = new Set(pmr.isolatedZones.map((z) => z.id));
  return project.zones.map((z) => ({
    Code_Zone: z.code,
    Nom: z.name,
    Niveau: lvById.get(z.levelId)?.code ?? z.levelId,
    Categorie: catById.get(z.categoryId)?.name ?? z.categoryId,
    Surface_m2: z.areaMeters2,
    Entree_Publique: pmr.entryZoneIds.includes(z.id) ? 'OUI' : 'NON',
    Atteignable_PMR: unreachable.has(z.id) ? 'NON' : 'OUI',
    Issue_PMR_Ext: noEgress.has(z.id) ? 'NON' : 'OUI',
    Isolee_Sans_Ouverture: isolated.has(z.id) ? 'OUI' : 'NON',
    Seuil_Min_m: pmr.minWidthM,
  }));
}

/** Focused Excel workbook for architects & quantity surveyors: Surfaces by Level/Category + Zones + Openings + PMR. */
export function exportSurfacesAndOpeningsXlsx(project: AirportProject): void {
  const wb = XLSX.utils.book_new();
  const catById = new Map(project.categories.map((c) => [c.id, c]));
  const lotById = new Map(project.lots.map((l) => [l.id, l]));
  const lvById = new Map(project.levels.map((l) => [l.id, l]));

  // Summary by Level & Category
  const agg = new Map<string, { level: string; category: string; domain: string; count: number; area: number; perim: number }>();
  for (const z of project.zones) {
    const lv = lvById.get(z.levelId)?.code ?? z.levelId;
    const cat = catById.get(z.categoryId);
    const key = `${lv}|${cat?.name ?? z.categoryId}`;
    const cur = agg.get(key) ?? { level: lv, category: cat?.name ?? z.categoryId, domain: cat?.domain ?? '', count: 0, area: 0, perim: 0 };
    cur.count += 1;
    cur.area += z.areaMeters2;
    cur.perim += z.perimeterMeters;
    agg.set(key, cur);
  }
  const recapRows = [...agg.values()].sort((a, b) => a.level.localeCompare(b.level) || a.category.localeCompare(b.category)).map((r) => ({
    Niveau: r.level,
    Categorie: r.category,
    Domaine: r.domain,
    Nb_Zones: r.count,
    Surface_Totale_m2: Number(r.area.toFixed(2)),
    Perimetre_Total_m: Number(r.perim.toFixed(2)),
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(recapRows.length > 0 ? recapRows : [{ Note: 'Aucune zone.' }]), 'Recap_Surfaces');

  const zoneRows = project.zones.map((z) => ({
    Code: z.code,
    Nom: z.name,
    Niveau: lvById.get(z.levelId)?.code ?? z.levelId,
    Categorie: catById.get(z.categoryId)?.name ?? '',
    Lot: lotById.get(z.lotId ?? '')?.name ?? '',
    Surface_m2: Number(z.areaMeters2.toFixed(2)),
    Perimetre_m: Number(z.perimeterMeters.toFixed(2)),
    Acces: z.accessRestriction,
    Badge_Surete: getRequiredSecurityBadgeForZone(z, catById).code,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(zoneRows), 'Detail_Zones');

  const opRows = buildOpeningsRows(project);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(opRows.length > 0 ? opRows : [{ Note: 'Aucune ouverture enregistrée.' }]), 'Ouvertures_Baies');

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(buildPmrComplianceRows(project)), 'Conformite_PMR');

  const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  triggerDownload(
    new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `${project.code.toLowerCase()}-surfaces-ouvertures.xlsx`,
  );
}

function buildSecurityComplianceRows(project: AirportProject) {
  const catById = new Map(project.categories.map((c) => [c.id, c]));
  const lvById = new Map(project.levels.map((l) => [l.id, l]));
  return project.zones.map((z) => {
    const badge = getRequiredSecurityBadgeForZone(z, catById);
    const isRestricted = RESTRICTED_ACCESS_LEVELS.has(z.accessRestriction);
    const check = isRestricted ? verifyAirsideZoneAccess(z, project) : null;
    return {
      Code_Zone: z.code,
      Nom: z.name,
      Niveau: lvById.get(z.levelId)?.code ?? z.levelId,
      Restriction_Acces: z.accessRestriction,
      Badge_Obligatoire: badge.nameFr,
      Code_Badge: badge.code,
      Forcage_Manuel: z.securityBadgeOverride ? 'OUI' : 'NON',
      Statut_Conformite: check ? check.status : 'LANDSIDE_LIBRE',
      PIF_Detectes: check ? (check.checkpointCodes.join(', ') || 'AUCUN') : 'N/A',
      Entrees_Non_Filtrees: check ? check.unscreenedSegmentCodes.join(', ') : '',
      Chevauchements_Publics: check ? check.overlappingPublicZoneCodes.join(', ') : '',
      Flux_En_Conflit: check ? check.crossingFlowLineCodes.join(', ') : '',
      Synthese: check ? check.summaryFr : 'Zone publique ou côté ville sans barrière sûreté Airside.',
    };
  });
}

/** Standalone Security Compliance Excel Report (.xlsx) */
export function exportSecurityComplianceXlsx(project: AirportProject, activeScenarioId: string): void {
  const wb = XLSX.utils.book_new();
  const rows = buildSecurityComplianceRows(project);
  const alpha = rows.filter((r) => r.Code_Badge === 'A').length;
  const bravo = rows.filter((r) => r.Code_Badge === 'B').length;
  const charlie = rows.filter((r) => r.Code_Badge === 'C').length;
  const pub = rows.filter((r) => r.Code_Badge === 'P').length;
  const critical = rows.filter((r) => r.Statut_Conformite === 'CRITICAL').length;
  const warning = rows.filter((r) => r.Statut_Conformite === 'WARNING').length;
  const compliant = rows.filter((r) => r.Statut_Conformite === 'COMPLIANT').length;

  const summaryRows = [
    ['RAPPORT DE CONFORMITÉ SÛRETÉ & BADGES AIRSIDE'],
    ['Projet', project.name],
    ['Code', project.code],
    ['Scénario actif', project.scenarios.find((s) => s.id === activeScenarioId)?.name ?? activeScenarioId],
    ['Date', new Date().toISOString()],
    ['Données démo', project.isDemoData ? 'OUI (FICTIF)' : 'NON'],
    [],
    ['Répartition Badges', 'Nb Zones'],
    ['Airside Alpha (A)', alpha],
    ['Airside Bravo (B)', bravo],
    ['Airside Charlie (C)', charlie],
    ['Public / Sans badge (P)', pub],
    [],
    ['Conformité Contrôles Airside', 'Nb Zones'],
    ['Conformes', compliant],
    ['Alertes (WARNING)', warning],
    ['Critiques (CRITICAL)', critical],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryRows), 'Synthese_Surete');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Zones_Badges_ABC');

  const controls = rows.filter((r) => r.Statut_Conformite !== 'LANDSIDE_LIBRE');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(controls.length > 0 ? controls : [{ Note: 'Aucune zone restreinte active.' }]), 'Controles_Airside');

  const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  triggerDownload(
    new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `${project.code.toLowerCase()}-security-compliance.xlsx`
  );
}

/** Prints a formatted Security Compliance PDF report using a safe hidden iframe (no window.open). */
export function printSecurityComplianceReport(project: AirportProject, activeScenarioId: string): void {
  const esc = (s: unknown) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const rows = buildSecurityComplianceRows(project);
  const scnName = project.scenarios.find((s) => s.id === activeScenarioId)?.name ?? activeScenarioId;
  const alpha = rows.filter((r) => r.Code_Badge === 'A').length;
  const bravo = rows.filter((r) => r.Code_Badge === 'B').length;
  const charlie = rows.filter((r) => r.Code_Badge === 'C').length;
  const critical = rows.filter((r) => r.Statut_Conformite === 'CRITICAL').length;

  const badgeBg = (c: string) =>
    c === 'A' ? '#DC2626' : c === 'B' ? '#4F46E5' : c === 'C' ? '#D97706' : '#059669';

  const statusColor = (st: string) =>
    st === 'CRITICAL' ? '#DC2626' : st === 'WARNING' ? '#D97706' : st === 'COMPLIANT' ? '#059669' : '#64748B';

  const html = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>${esc(project.code)} — Rapport Conformité Sûreté</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0F172A; margin: 24px; font-size: 11px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .meta { color: #475569; font-size: 10px; margin-bottom: 16px; }
  .kpis { display: flex; gap: 10px; margin-bottom: 16px; }
  .kpi { border: 1px solid #CBD5E1; border-radius: 8px; padding: 8px 12px; min-width: 90px; }
  .kpi .num { font-size: 18px; font-weight: 800; }
  .kpi .lbl { font-size: 9px; color: #64748B; text-transform: uppercase; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { border: 1px solid #CBD5E1; padding: 5px 7px; text-align: left; vertical-align: top; }
  th { background: #F1F5F9; font-size: 9.5px; text-transform: uppercase; color: #334155; }
  .pill { display: inline-block; padding: 2px 6px; border-radius: 4px; color: #fff; font-weight: 700; font-size: 9px; }
  @media print { body { margin: 12mm; } }
</style>
</head>
<body>
  <h1>Rapport de Conformité Sûreté &amp; Badges Airside</h1>
  <div class="meta">${esc(project.name)} (${esc(project.code)}) · Scénario : ${esc(scnName)} · Date : ${esc(new Date().toLocaleString('fr-FR'))}${project.isDemoData ? ' · <strong>DONNÉES DÉMO</strong>' : ''}</div>
  <div class="kpis">
    <div class="kpi"><div class="num" style="color:#DC2626">${alpha}</div><div class="lbl">Alpha (A)</div></div>
    <div class="kpi"><div class="num" style="color:#4F46E5">${bravo}</div><div class="lbl">Bravo (B)</div></div>
    <div class="kpi"><div class="num" style="color:#D97706">${charlie}</div><div class="lbl">Charlie (C)</div></div>
    <div class="kpi"><div class="num" style="color:${critical > 0 ? '#DC2626' : '#059669'}">${critical}</div><div class="lbl">Critiques</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Zone</th>
        <th>Niv.</th>
        <th>Badge</th>
        <th>Conformité</th>
        <th>PIF / Anomalies</th>
        <th>Synthèse</th>
      </tr>
    </thead>
    <tbody>
      ${rows.map((r) => `
      <tr>
        <td><strong>${esc(r.Code_Zone)}</strong><br/><span style="color:#64748B">${esc(r.Nom)}</span></td>
        <td>${esc(r.Niveau)}</td>
        <td><span class="pill" style="background:${badgeBg(r.Code_Badge)}">${esc(r.Code_Badge)}</span> ${esc(r.Badge_Obligatoire)}${r.Forcage_Manuel === 'OUI' ? ' <em>(manuel)</em>' : ''}</td>
        <td style="color:${statusColor(r.Statut_Conformite)};font-weight:700">${esc(r.Statut_Conformite)}</td>
        <td>PIF: ${esc(r.PIF_Detectes)}${r.Entrees_Non_Filtrees ? `<br/>Non filtré: ${esc(r.Entrees_Non_Filtrees)}` : ''}${r.Flux_En_Conflit ? `<br/>Conflit flux: ${esc(r.Flux_En_Conflit)}` : ''}</td>
        <td>${esc(r.Synthese)}</td>
      </tr>`).join('')}
    </tbody>
  </table>
</body>
</html>`;

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (doc) {
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      setTimeout(() => iframe.remove(), 1000);
    }, 120);
  } else {
    iframe.remove();
  }
}

/**
 * Generates a full Committee & Construction PDF dossier (safe hidden iframe print)
 * combining KPIs, live plan SVG snapshot, surfaces recap, openings & PMR audit,
 * security badges A/B/C summary, and open QA anomalies.
 */
export function printCommitteeDossier(
  project: AirportProject,
  activeLevelId: string,
  activeScenarioId: string,
  svgEl: SVGSVGElement | null,
  customTitle?: string,
): void {
  const esc = (s: unknown) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const level = project.levels.find((l) => l.id === activeLevelId);
  const scenario = project.scenarios.find((s) => s.id === activeScenarioId);
  const catById = new Map(project.categories.map((c) => [c.id, c]));
  const totalArea = project.zones.reduce((s, z) => s + z.areaMeters2, 0);
  const pmr = analyzePmrGraph(project);
  const secRows = buildSecurityComplianceRows(project);
  const opRows = buildOpeningsRows(project);
  const critSec = secRows.filter((r) => r.Statut_Conformite === 'CRITICAL').length;
  const openIssues = project.validationIssues.filter((i) => i.status === 'OPEN');

  // Level recap
  const lvRecap = [...project.levels].sort((a, b) => a.order - b.order).map((lv) => {
    const zs = project.zones.filter((z) => z.levelId === lv.id);
    const ops = (project.openings ?? []).filter((o) => o.levelId === lv.id);
    const area = zs.reduce((s, z) => s + z.areaMeters2, 0);
    return { code: lv.code, name: lv.name, zones: zs.length, area, openings: ops.length };
  });

  // Category recap
  const catMap = new Map<string, { name: string; domain: string; count: number; area: number }>();
  for (const z of project.zones) {
    const cat = catById.get(z.categoryId);
    const k = cat?.name ?? z.categoryId;
    const cur = catMap.get(k) ?? { name: k, domain: cat?.domain ?? '', count: 0, area: 0 };
    cur.count += 1;
    cur.area += z.areaMeters2;
    catMap.set(k, cur);
  }
  const catRecap = [...catMap.values()].sort((a, b) => b.area - a.area);

  const planMarkup = svgEl
    ? buildFramedSvgSheet(svgEl, {
        projectName: project.name,
        projectCode: project.code,
        levelLabel: level ? `${level.code} (${level.name})` : activeLevelId,
        scenarioLabel: scenario ? `${scenario.code} · ${scenario.name}` : activeScenarioId,
        title: customTitle ?? 'Dossier Comité & Chantier — Plan Directeur',
        isDemo: project.isDemoData,
        unitsLabel: 'Mètres (m)',
      })
    : '';

  const html = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>${esc(project.code)} — Dossier Comité &amp; Chantier</title>
<style>
  @page { size: A4 landscape; margin: 10mm; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0F172A; margin: 0; font-size: 10px; line-height: 1.4; }
  .page { page-break-after: always; padding: 8px 4px; }
  .page:last-child { page-break-after: auto; }
  .cover-head { border-bottom: 2px solid #0F172A; padding-bottom: 10px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: flex-end; }
  h1 { font-size: 20px; margin: 0 0 3px; letter-spacing: -0.02em; }
  h2 { font-size: 12px; margin: 14px 0 6px; padding-bottom: 3px; border-bottom: 1px solid #CBD5E1; text-transform: uppercase; letter-spacing: 0.04em; color: #1E293B; }
  .meta { color: #475569; font-size: 10px; }
  .demo { background: #FEF3C7; border: 1px solid #D97706; color: #92400E; padding: 3px 8px; border-radius: 4px; font-weight: 700; font-size: 9px; }
  .kpis { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; margin: 12px 0; }
  .kpi { border: 1px solid #CBD5E1; border-radius: 6px; padding: 8px 10px; background: #F8FAFC; }
  .kpi .v { font-size: 16px; font-weight: 800; font-family: monospace; }
  .kpi .l { font-size: 8.5px; color: #64748B; text-transform: uppercase; margin-top: 2px; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  table { width: 100%; border-collapse: collapse; font-size: 9.2px; }
  th, td { border: 1px solid #CBD5E1; padding: 4px 6px; text-align: left; }
  th { background: #F1F5F9; font-size: 8.5px; text-transform: uppercase; color: #334155; }
  .num { text-align: right; font-family: monospace; }
  .ok { color: #047857; font-weight: 700; }
  .warn { color: #B45309; font-weight: 700; }
  .crit { color: #BE123C; font-weight: 700; }
  .plan-wrap svg { width: 100%; height: auto; max-height: 175mm; display: block; border: 1px solid #CBD5E1; }
  .foot { margin-top: 10px; font-size: 8.5px; color: #64748B; display: flex; justify-content: space-between; border-top: 1px solid #E2E8F0; padding-top: 4px; }
</style>
</head>
<body>
  <div class="page">
    <div class="cover-head">
      <div>
        <h1>${esc(customTitle ?? 'Dossier Comité & Chantier — Terminal Aéroportuaire')}</h1>
        <div class="meta">${esc(project.name)} (${esc(project.code)}) · Niveau : ${esc(level ? `${level.code} — ${level.name}` : activeLevelId)} · Scénario : ${esc(scenario ? `${scenario.code} · ${scenario.name}` : activeScenarioId)}</div>
      </div>
      <div style="text-align:right">
        ${project.isDemoData ? '<span class="demo">DONNÉES DÉMO</span><br/>' : ''}
        <span class="meta">${esc(new Date().toLocaleString('fr-FR'))}</span>
      </div>
    </div>

    <div class="kpis">
      <div class="kpi"><div class="v">${project.zones.length}</div><div class="l">Zones</div></div>
      <div class="kpi"><div class="v">${Math.round(totalArea).toLocaleString('fr-FR')} m²</div><div class="l">Surface totale</div></div>
      <div class="kpi"><div class="v">${(project.openings ?? []).length}</div><div class="l">Ouvertures / Baies</div></div>
      <div class="kpi"><div class="v" style="color:${pmr.narrowPmrOpenings.length > 0 ? '#BE123C' : '#047857'}">${pmr.pmrReachableZoneIds.size}/${project.zones.length}</div><div class="l">Zones PMR OK</div></div>
      <div class="kpi"><div class="v" style="color:${critSec > 0 ? '#BE123C' : '#047857'}">${critSec}</div><div class="l">Critiques Sûreté</div></div>
      <div class="kpi"><div class="v" style="color:${openIssues.length > 0 ? '#B45309' : '#047857'}">${openIssues.length}</div><div class="l">Anomalies QA</div></div>
    </div>

    <div class="grid2">
      <div>
        <h2>Synthèse par niveau</h2>
        <table>
          <thead><tr><th>Niveau</th><th class="num">Zones</th><th class="num">Surface (m²)</th><th class="num">Ouvertures</th></tr></thead>
          <tbody>
            ${lvRecap.map((l) => `<tr><td><strong>${esc(l.code)}</strong> — ${esc(l.name)}</td><td class="num">${l.zones}</td><td class="num">${l.area.toFixed(1)}</td><td class="num">${l.openings}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div>
        <h2>Répartition par catégorie</h2>
        <table>
          <thead><tr><th>Catégorie</th><th>Domaine</th><th class="num">Nb</th><th class="num">Surface (m²)</th></tr></thead>
          <tbody>
            ${catRecap.slice(0, 12).map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.domain)}</td><td class="num">${c.count}</td><td class="num">${c.area.toFixed(1)}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <h2>Inventaire des ouvertures &amp; conformité PMR (seuil ${pmr.minWidthM.toFixed(2)} m)</h2>
    ${opRows.length === 0
      ? '<p class="meta">Aucune ouverture enregistrée.</p>'
      : `<table>
          <thead><tr><th>Code</th><th>Type</th><th>Niv.</th><th>Liaison</th><th class="num">Largeur (m)</th><th>État</th><th>Conformité PMR</th></tr></thead>
          <tbody>
            ${opRows.slice(0, 24).map((o) => `<tr>
              <td><strong>${esc(o.Code)}</strong></td>
              <td>${esc(o.Type)}</td>
              <td>${esc(o.Niveau)}</td>
              <td>${esc(o.Zone_A)} ↔ ${esc(o.Zone_B)}</td>
              <td class="num">${esc(o.Largeur_m)}</td>
              <td>${esc(o.Etat)}</td>
              <td class="${o.Conformite_PMR === 'CONFORME_PMR' ? 'ok' : o.Conformite_PMR === 'NON_CONFORME_ETROITE' ? 'crit' : 'warn'}">${esc(o.Conformite_PMR)}</td>
            </tr>`).join('')}
          </tbody>
        </table>`}
    <div class="foot"><span>KJL Terminal Studio — Dossier Comité &amp; Chantier</span><span>Page 1</span></div>
  </div>

  ${planMarkup ? `<div class="page">
    <div class="plan-wrap">${planMarkup}</div>
    <div class="foot"><span>Plan vectoriel avec cartouche — ${esc(project.code)}</span><span>Page 2</span></div>
  </div>` : ''}

  <div class="page">
    <h2>Audit sûreté Airside (Badges A/B/C) &amp; anomalies QA ouvertes</h2>
    <div class="grid2">
      <div>
        <table>
          <thead><tr><th>Zone</th><th>Niv.</th><th>Badge</th><th>Conformité</th><th>PIF</th></tr></thead>
          <tbody>
            ${secRows.slice(0, 28).map((r) => `<tr>
              <td><strong>${esc(r.Code_Zone)}</strong></td>
              <td>${esc(r.Niveau)}</td>
              <td>${esc(r.Code_Badge)}</td>
              <td class="${r.Statut_Conformite === 'CRITICAL' ? 'crit' : r.Statut_Conformite === 'WARNING' ? 'warn' : 'ok'}">${esc(r.Statut_Conformite)}</td>
              <td>${esc(r.PIF_Detectes)}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div>
        <table>
          <thead><tr><th>Sévérité</th><th>Code</th><th>Anomalie</th></tr></thead>
          <tbody>
            ${openIssues.length === 0
              ? '<tr><td colspan="3" class="ok">Aucune anomalie QA ouverte.</td></tr>'
              : openIssues.slice(0, 24).map((i) => `<tr>
                  <td class="${i.severity === 'critical' ? 'crit' : 'warn'}">${esc(i.severity)}</td>
                  <td>${esc(i.code)}</td>
                  <td>${esc(i.titleFr)}</td>
                </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>
    <div class="foot"><span>KJL Terminal Studio — Annexes Sûreté &amp; QA</span><span>${planMarkup ? 'Page 3' : 'Page 2'}</span></div>
  </div>
</body>
</html>`;

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);
  const idoc = iframe.contentWindow?.document;
  if (idoc) {
    idoc.open();
    idoc.write(html);
    idoc.close();
    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      setTimeout(() => iframe.remove(), 1200);
    }, 180);
  } else {
    iframe.remove();
  }
}

/** Wraps the live SVG element inside a clean A3-landscape vector sheet with professional cartouche. */
export function buildFramedSvgSheet(
  svgElement: SVGSVGElement,
  meta: {
    projectName: string;
    projectCode: string;
    levelLabel: string;
    scenarioLabel: string;
    title: string;
    isDemo: boolean;
    unitsLabel?: string;
  }
): string {
  const clone = svgElement.cloneNode(true) as SVGSVGElement;
  const vb = clone.getAttribute('viewBox') || '0 0 1200 700';
  clone.setAttribute('x', '28');
  clone.setAttribute('y', '66');
  clone.setAttribute('width', '1344');
  clone.setAttribute('height', '760');
  clone.removeAttribute('class');

  const innerSvg = new XMLSerializer().serializeToString(clone);
  const dateStr = new Date().toISOString().slice(0, 10);
  const demoBanner = meta.isDemo
    ? `<rect x="1080" y="18" width="292" height="30" rx="6" fill="#FEF3C7" stroke="#D97706" stroke-width="1.2"/>
       <text x="1226" y="38" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="11" font-weight="700" fill="#92400E">DONNÉES DE DÉMONSTRATION</text>`
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="960" viewBox="0 0 1400 960">
  <rect width="1400" height="960" fill="#FFFFFF"/>
  <rect x="18" y="14" width="1364" height="932" fill="none" stroke="#0F172A" stroke-width="1.5"/>
  <!-- Header -->
  <text x="34" y="36" font-family="Inter,Arial,sans-serif" font-size="16" font-weight="700" fill="#0F172A">${meta.title}</text>
  <text x="34" y="53" font-family="Inter,Arial,sans-serif" font-size="11" fill="#475569">${meta.projectCode} · ${meta.projectName} · Niveau ${meta.levelLabel} · Scénario ${meta.scenarioLabel}</text>
  ${demoBanner}
  <rect x="28" y="66" width="1344" height="760" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="1"/>
  ${innerSvg}
  <!-- Title Block / Cartouche -->
  <g transform="translate(28,842)">
    <rect width="1344" height="90" fill="#F8FAFC" stroke="#0F172A" stroke-width="1"/>
    <line x1="420" y1="0" x2="420" y2="90" stroke="#CBD5E1"/>
    <line x1="760" y1="0" x2="760" y2="90" stroke="#CBD5E1"/>
    <line x1="1080" y1="0" x2="1080" y2="90" stroke="#CBD5E1"/>
    <text x="16" y="26" font-family="Inter,Arial,sans-serif" font-size="10" font-weight="700" fill="#64748B">PROJET</text>
    <text x="16" y="48" font-family="Inter,Arial,sans-serif" font-size="14" font-weight="700" fill="#0F172A">${meta.projectName}</text>
    <text x="16" y="70" font-family="monospace" font-size="11" fill="#475569">Code: ${meta.projectCode} · IR v2.0</text>
    <text x="436" y="26" font-family="Inter,Arial,sans-serif" font-size="10" font-weight="700" fill="#64748B">NIVEAU / SCÉNARIO</text>
    <text x="436" y="48" font-family="Inter,Arial,sans-serif" font-size="13" font-weight="600" fill="#0F172A">${meta.levelLabel}</text>
    <text x="436" y="70" font-family="Inter,Arial,sans-serif" font-size="11" fill="#475569">${meta.scenarioLabel}</text>
    <text x="776" y="26" font-family="Inter,Arial,sans-serif" font-size="10" font-weight="700" fill="#64748B">COORDONNÉES / UNITÉS</text>
    <text x="776" y="48" font-family="monospace" font-size="12" fill="#0F172A">WCS · ${meta.unitsLabel ?? 'Mètres (m)'}</text>
    <text x="776" y="70" font-family="monospace" font-size="10" fill="#64748B">viewBox: ${vb}</text>
    <!-- North arrow + date -->
    <g transform="translate(1110,16)">
      <polygon points="18,0 26,30 18,24 10,30" fill="#0F172A"/>
      <text x="18" y="44" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="10" font-weight="700" fill="#0F172A">N</text>
    </g>
    <text x="1170" y="34" font-family="Inter,Arial,sans-serif" font-size="10" font-weight="700" fill="#64748B">DATE EXPORT</text>
    <text x="1170" y="54" font-family="monospace" font-size="12" fill="#0F172A">${dateStr}</text>
    <text x="1170" y="72" font-family="Inter,Arial,sans-serif" font-size="10" fill="#64748B">KJL Airport Intelligence</text>
  </g>
</svg>`;
}

export function exportSvgSheet(svgEl: SVGSVGElement, meta: Parameters<typeof buildFramedSvgSheet>[1]): void {
  const xml = buildFramedSvgSheet(svgEl, meta);
  triggerDownload(
    new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }),
    `${meta.projectCode.toLowerCase()}-${meta.levelLabel.replace(/[^A-Za-z0-9-]/g, '_')}.svg`
  );
}

export async function exportPngSheet(svgEl: SVGSVGElement, meta: Parameters<typeof buildFramedSvgSheet>[1]): Promise<void> {
  const xml = buildFramedSvgSheet(svgEl, meta);
  const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = (e) => reject(e);
    img.src = url;
  });
  const canvas = document.createElement('canvas');
  canvas.width = 2100;
  canvas.height = 1440;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  }
  URL.revokeObjectURL(url);
  await new Promise<void>((resolve) => {
    canvas.toBlob((pngBlob) => {
      if (pngBlob) triggerDownload(pngBlob, `${meta.projectCode.toLowerCase()}-${meta.levelLabel.replace(/[^A-Za-z0-9-]/g, '_')}.png`);
      resolve();
    }, 'image/png');
  });
}

export async function exportProjectBundleZip(
  project: AirportProject,
  activeScenarioId: string,
  svgEl?: SVGSVGElement | null,
  levelLabel = 'ALL'
): Promise<void> {
  const zip = new JSZip();
  zip.file('project-v2.json', JSON.stringify(project, null, 2));
  zip.file('README.txt', `KJL Airport Terminal & Plan Intelligence\nProject: ${project.name} (${project.code})\nSchema: ${project.schemaVersion}\nDemo Data: ${project.isDemoData}\nExported: ${new Date().toISOString()}\n`);
  if (svgEl) {
    const svgXml = buildFramedSvgSheet(svgEl, {
      projectName: project.name,
      projectCode: project.code,
      levelLabel,
      scenarioLabel: project.scenarios.find((s) => s.id === activeScenarioId)?.code ?? 'BASE',
      title: 'Plan de Synthèse — Export Archive',
      isDemo: project.isDemoData,
    });
    zip.file(`plan-${levelLabel.replace(/[^A-Za-z0-9-]/g, '_')}.svg`, svgXml);
  }
  const blob = await zip.generateAsync({ type: 'blob' });
  triggerDownload(blob, `${project.code.toLowerCase()}-bundle.zip`);
}
