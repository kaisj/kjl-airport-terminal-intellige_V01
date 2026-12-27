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

  const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  triggerDownload(
    new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `${project.code.toLowerCase()}-report.xlsx`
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
