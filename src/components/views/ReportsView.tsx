import React, { useMemo, useState } from 'react';
import { Accessibility, Archive, FileCode2, FileDown, FileImage, FileJson, FileSpreadsheet, Printer, ShieldCheck } from 'lucide-react';
import {
  exportPngSheet,
  exportProjectBundleZip,
  exportProjectJson,
  exportProjectXlsx,
  exportSecurityComplianceXlsx,
  exportSurfacesAndOpeningsXlsx,
  exportSvgSheet,
  exportZonesCsv,
  printCommitteeDossier,
  printSecurityComplianceReport,
} from '../../engines/exportEngine';
import { exportProjectDxf } from '../../engines/dxfExportEngine';
import { analyzeTopoCoverage } from '../../engines/topoTwinEngine';
import { detectOpenings, openingCandidateMatchesStored } from '../../engines/openingEngine';
import { analyzePmrGraph } from '../../engines/pmrGraphEngine';
import type { AirportProject, AppLanguage } from '../../schema/types';

interface ReportsViewProps {
  project: AirportProject;
  activeLevelId: string;
  activeScenarioId: string;
  svgRef: React.RefObject<SVGSVGElement | null>;
  lang: AppLanguage;
  onRegisterOpenings?: () => void;
}

export function ReportsView({ project, activeLevelId, activeScenarioId, svgRef, lang, onRegisterOpenings }: ReportsViewProps) {
  const [feedback, setFeedback] = useState<string | null>(null);
  const [title, setTitle] = useState('Plan de Synthèse Opérationnelle & Zonage');
  const level = project.levels.find((l) => l.id === activeLevelId);
  const scenario = project.scenarios.find((s) => s.id === activeScenarioId);
  const topo = useMemo(() => analyzeTopoCoverage(project), [project]);
  const topoOpenings = useMemo(() => detectOpenings(project, topo), [project, topo]);
  const storedOpenings = project.openings ?? [];
  const pmr = useMemo(() => analyzePmrGraph(project), [project]);
  const unmatchedOpenings = topoOpenings.filter((c) => !openingCandidateMatchesStored(c, storedOpenings));
  const zoneCodeById = useMemo(() => new Map(project.zones.map((z) => [z.id, z.code])), [project.zones]);
  const levelLabel = (levelId: string) => {
    const l = project.levels.find((x) => x.id === levelId);
    return l ? `${l.code} — ${l.name}` : levelId;
  };

  const exportTopoCsv = () => {
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const lines: string[] = [];
    lines.push('KJL TopoTwin — Couverture exacte des zones;Projet;' + esc(`${project.code} ${project.name}`));
    lines.push('');
    lines.push('Niveau;Zones;Surface brute (m²);Recouvrements (m²);Union estimée (m²);Slivers');
    for (const l of topo.levels) {
      lines.push([esc(levelLabel(l.levelId)), l.zoneCount, l.grossAreaM2.toFixed(2), l.overlapPairSumM2.toFixed(2), l.unionEstimateM2.toFixed(2), l.sliverPairCount].join(';'));
    }
    lines.push('');
    lines.push('Zone A;Zone B;Niveau;Recouvrement exact (m²);% plus petite zone;Sliver');
    for (const o of topo.overlaps) {
      lines.push([esc(zoneCodeById.get(o.zoneAId) ?? o.zoneAId), esc(zoneCodeById.get(o.zoneBId) ?? o.zoneBId), esc(levelLabel(o.levelId)), o.overlapM2.toFixed(2), (o.pctOfSmaller * 100).toFixed(1), o.isSliver ? 'OUI' : 'non'].join(';'));
    }
    lines.push('');
    lines.push('Zone A;Zone B;Niveau;Frontière partagée (m);Distance min (m)');
    for (const s of topo.sharedBoundaries) {
      lines.push([esc(zoneCodeById.get(s.zoneAId) ?? s.zoneAId), esc(zoneCodeById.get(s.zoneBId) ?? s.zoneBId), esc(levelLabel(s.levelId)), s.sharedLengthM.toFixed(2), s.minDistanceM.toFixed(2)].join(';'));
    }
    lines.push('');
    lines.push('Ouvertures;Code;Type;Zone A;Zone B;Niveau;Largeur (m);Etat;Source;Confiance %');
    for (const op of storedOpenings) {
      lines.push(['ENREGISTREE', esc(op.code), esc(op.kind), esc(zoneCodeById.get(op.zoneAId) ?? op.zoneAId), esc(op.zoneBId ? (zoneCodeById.get(op.zoneBId) ?? op.zoneBId) : 'EXT'), esc(levelLabel(op.levelId)), op.widthMeters?.value ?? '', esc(op.state), esc(op.source), Math.round(op.confidence * 100)].join(';'));
    }
    for (const cand of unmatchedOpenings) {
      lines.push(['DETECTEE', '', esc(cand.kind), esc(zoneCodeById.get(cand.zoneAId) ?? cand.zoneAId), esc(cand.zoneBId ? (zoneCodeById.get(cand.zoneBId) ?? cand.zoneBId) : 'EXT'), esc(levelLabel(cand.levelId)), cand.widthMeters.value ?? '', esc(cand.state), esc(cand.source), Math.round(cand.confidence * 100)].join(';'));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.code || 'projet'}-topoTwin-couverture.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const meta = {
    projectName: project.name,
    projectCode: project.code,
    levelLabel: level ? `${level.code} (${level.name})` : activeLevelId,
    scenarioLabel: scenario ? `${scenario.code} · ${scenario.name}` : activeScenarioId,
    title,
    isDemo: project.isDemoData,
    unitsLabel: 'Mètres (m)',
  };

  const run = async (label: string, fn: () => void | Promise<void>) => {
    try {
      await fn();
      setFeedback(`Export "${label}" généré.`);
    } catch (err) {
      setFeedback(`Erreur export : ${(err as Error).message}`);
    }
  };

  const ensureSvg = () => {
    if (svgRef.current) return svgRef.current;
    // Create a minimal snapshot message if canvas is hidden
    throw new Error('Ouvrez d’abord une vue plan (Aperçu, Zonage, BHS, Animation) pour capturer le schéma SVG actif.');
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 studio-canvas-bg">
      <div className="max-w-5xl mx-auto space-y-6">
        <div>
          <h1 className="font-display text-xl font-bold studio-ink flex items-center gap-2">
            <FileDown className="w-5 h-5 text-sky-500" />
            {lang === 'fr' ? 'Rapports, Cartouches & Exports Professionnels' : 'Reports, Title Blocks & Exports'}
          </h1>
          <p className="text-xs studio-ink-muted mt-1">
            {lang === 'fr'
              ? 'Dossier PDF Comité & Chantier, DXF AutoCAD R2000 multi-calques, classeurs Excel 10 onglets, SVG avec cartouche, PNG HD, CSV, JSON v2 et archive ZIP.'
              : 'Committee & Construction PDF dossier, layered AutoCAD R2000 DXF, 10-sheet Excel workbook, framed SVG, HD PNG, CSV, JSON v2, and ZIP bundle.'}
          </p>
        </div>

        <div className="p-4 rounded-2xl border studio-border studio-surface space-y-2">
          <label className="text-[10.5px] font-semibold studio-ink-muted uppercase tracking-wider">{lang === 'fr' ? 'Titre du cartouche plan' : 'Drawing Title Block'}</label>
          <input value={title} onChange={(e) => setTitle(e.target.value)} className="studio-input w-full px-3 py-2 font-medium" />
          <div className="text-[10.5px] font-mono studio-ink-muted">
            {meta.projectCode} · {meta.levelLabel} · {meta.scenarioLabel}
          </div>
        </div>

        {feedback && (
          <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-500/30 text-xs text-sky-800 dark:text-sky-300">
            {feedback}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[
            { icon: <Printer className="w-5 h-5 text-sky-500" />, title: lang === 'fr' ? 'Dossier PDF Comité & Chantier' : 'Committee & Site PDF Dossier', desc: lang === 'fr' ? 'Rapport multi-pages imprimable : KPI, plan cartouché, surfaces, ouvertures/PMR, badges sûreté A/B/C et anomalies QA.' : 'Multi-page printable dossier: KPIs, framed plan, areas, openings/PMR, A/B/C security badges, and open QA issues.', action: () => run('Dossier PDF', () => printCommitteeDossier(project, activeLevelId, activeScenarioId, svgRef.current, title)) },
            { icon: <FileCode2 className="w-5 h-5 text-amber-500" />, title: lang === 'fr' ? 'Plan DXF AutoCAD (niveau actif)' : 'AutoCAD DXF (active level)', desc: lang === 'fr' ? 'Export vectoriel AC1015 multi-calques (ZONES, AIRSIDE, OPENINGS, PMR_WARN, SEGMENTS, NODES, BHS, CARTOUCHE).' : 'Layered AC1015 DXF export (ZONES, AIRSIDE, OPENINGS, PMR_WARN, SEGMENTS, NODES, BHS, CARTOUCHE).', action: () => run('DXF AutoCAD', () => exportProjectDxf(project, { levelId: activeLevelId, title, scenarioLabel: meta.scenarioLabel })) },
            { icon: <FileCode2 className="w-5 h-5 text-orange-500" />, title: lang === 'fr' ? 'Plan DXF complet (tous niveaux)' : 'AutoCAD DXF (all levels)', desc: lang === 'fr' ? 'Regroupe l’ensemble des niveaux côte à côte sur un seul fichier DXF exploitable dans AutoCAD / LibreCAD.' : 'Exports every level side-by-side in a single DXF ready for AutoCAD / LibreCAD.', action: () => run('DXF Multi-niveaux', () => exportProjectDxf(project, { levelId: 'ALL', title, scenarioLabel: meta.scenarioLabel })) },
            { icon: <FileSpreadsheet className="w-5 h-5 text-teal-500" />, title: lang === 'fr' ? 'Excel Surfaces & Ouvertures' : 'Excel Areas & Openings', desc: lang === 'fr' ? 'Classeur 4 onglets dédié métrés : Récap par niveau/catégorie, Détail Zones, Ouvertures/Baies, Conformité PMR.' : 'Focused 4-sheet quantity workbook: Level/Category recap, Zones detail, Openings/Bays, PMR compliance.', action: () => run('Excel Surfaces & Ouvertures', () => exportSurfacesAndOpeningsXlsx(project)) },
            { icon: <FileSpreadsheet className="w-5 h-5 text-emerald-500" />, title: lang === 'fr' ? 'Excel Complet (.xlsx) — 10 onglets' : 'Full Excel (.xlsx) — 10 sheets', desc: 'Synthèse, Zones, Flux, BHS, Scénarios, Avancement, QA, Sûreté A/B/C, Ouvertures/Baies et Conformité PMR.', action: () => run('Excel Complet', () => exportProjectXlsx(project, activeScenarioId)) },
            { icon: <ShieldCheck className="w-5 h-5 text-red-500" />, title: lang === 'fr' ? 'Conformité Sûreté (Excel)' : 'Security Compliance (Excel)', desc: lang === 'fr' ? 'Matrice dédiée badges Airside Alpha/Bravo/Charlie, PIF, accès non filtrés et forçages manuels.' : 'Dedicated Alpha/Bravo/Charlie badge matrix, checkpoints, unscreened entries, and overrides.', action: () => run('Conformité Sûreté Excel', () => exportSecurityComplianceXlsx(project, activeScenarioId)) },
            { icon: <ShieldCheck className="w-5 h-5 text-indigo-500" />, title: lang === 'fr' ? 'Conformité Sûreté (PDF)' : 'Security Compliance (PDF)', desc: lang === 'fr' ? 'Fiche imprimable PDF synthétisant badges obligatoires A/B/C et statut d’audit Airside.' : 'Printable PDF sheet summarizing mandatory A/B/C badges and Airside audit status.', action: () => run('Conformité Sûreté PDF', () => printSecurityComplianceReport(project, activeScenarioId)) },
            { icon: <FileCode2 className="w-5 h-5 text-sky-500" />, title: 'Plan SVG avec Cartouche', desc: 'Export vectoriel sans perte (titre, date, flèche Nord, légende, scénario, bandeau DÉMO).', action: () => run('SVG', () => exportSvgSheet(ensureSvg(), meta)) },
            { icon: <FileImage className="w-5 h-5 text-indigo-500" />, title: 'Image PNG Haute Définition', desc: 'Rendu raster 2100×1440 px prêt pour présentations et rapports.', action: () => run('PNG', () => exportPngSheet(ensureSvg(), meta)) },
            { icon: <FileSpreadsheet className="w-5 h-5 text-cyan-500" />, title: 'Tableau Zones (CSV UTF-8)', desc: 'Compatible Excel (BOM UTF-8, séparateur ;) pour exploitation externe.', action: () => run('CSV', () => exportZonesCsv(project)) },
            { icon: <FileJson className="w-5 h-5 text-amber-500" />, title: 'Sauvegarde Projet JSON v2.0', desc: 'Export complet du modèle 5 couches (géométrie, zonage, flux, BHS, scénarios, chantier).', action: () => run('JSON', () => exportProjectJson(project)) },
            { icon: <Archive className="w-5 h-5 text-purple-500" />, title: 'Archive complète (.zip)', desc: 'Package regroupant le projet JSON v2, README et le plan SVG actif si ouvert.', action: () => run('ZIP', () => exportProjectBundleZip(project, activeScenarioId, svgRef.current, level?.code ?? 'ALL')) },
          ].map((card) => (
            <button
              key={card.title}
              type="button"
              onClick={card.action}
              className="text-left p-5 rounded-2xl border studio-border studio-surface hover:border-sky-500/60 hover:shadow-md transition-all cursor-pointer flex flex-col justify-between gap-3"
            >
              <div className="space-y-2">
                <div className="w-9 h-9 rounded-xl studio-surface-alt border studio-border flex items-center justify-center">
                  {card.icon}
                </div>
                <div className="font-display text-sm font-bold studio-ink">{card.title}</div>
                <div className="text-[11px] studio-ink-muted leading-relaxed">{card.desc}</div>
              </div>
              <span className="text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                {lang === 'fr' ? 'Télécharger / Générer →' : 'Generate / Export →'}
              </span>
            </button>
          ))}
        </div>

        {/* TopoTwin — exact coverage report */}
        <div className="p-5 rounded-2xl border studio-border studio-surface space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-bold studio-ink">
                {lang === 'fr' ? 'TopoTwin — Couverture exacte des zones (MVP)' : 'TopoTwin — Exact zone coverage (MVP)'}
              </h2>
              <p className="text-[11px] studio-ink-muted mt-0.5 leading-relaxed">
                {lang === 'fr'
                  ? 'Intersections réelles des polygones (m²), frontières partagées et slivers — calculés sur les contours exacts, jamais sur les boîtes englobantes. Visualisez-les sur le plan via Vues → Symbologie « Couverture TopoTwin ».'
                  : 'Real polygon intersections (m²), shared boundaries and slivers — computed on exact outlines, never bounding boxes. Visualize them on plan via Views → Symbology "TopoTwin Coverage".'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => run('TopoTwin CSV', exportTopoCsv)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 text-white text-[11px] font-semibold hover:bg-teal-600 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              {lang === 'fr' ? 'Exporter la couverture (CSV)' : 'Export coverage (CSV)'}
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="text-left studio-ink-muted border-b studio-border">
                  <th className="py-1.5 pr-3 font-semibold">{lang === 'fr' ? 'Niveau' : 'Level'}</th>
                  <th className="py-1.5 pr-3 font-semibold text-right">{lang === 'fr' ? 'Zones' : 'Zones'}</th>
                  <th className="py-1.5 pr-3 font-semibold text-right">{lang === 'fr' ? 'Surface brute' : 'Gross area'}</th>
                  <th className="py-1.5 pr-3 font-semibold text-right">{lang === 'fr' ? 'Recouvrements' : 'Overlaps'}</th>
                  <th className="py-1.5 pr-3 font-semibold text-right">{lang === 'fr' ? 'Union estimée' : 'Union estimate'}</th>
                  <th className="py-1.5 font-semibold text-right">Slivers</th>
                </tr>
              </thead>
              <tbody>
                {topo.levels.map((l) => (
                  <tr key={l.levelId} className="border-b studio-border/60">
                    <td className="py-1.5 pr-3 font-medium studio-ink">{levelLabel(l.levelId)}</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{l.zoneCount}</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{l.grossAreaM2.toFixed(1)} m²</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{l.overlapPairSumM2.toFixed(1)} m²</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{l.unionEstimateM2.toFixed(1)} m²</td>
                    <td className="py-1.5 text-right font-mono">{l.sliverPairCount}</td>
                  </tr>
                ))}
                {topo.levels.length === 0 && (
                  <tr><td className="py-2 studio-ink-muted" colSpan={6}>{lang === 'fr' ? 'Aucune zone géoréférencée sur ce projet.' : 'No georeferenced zone in this project.'}</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {topo.overlaps.length > 0 && (
            <div className="overflow-x-auto">
              <div className="text-[10.5px] font-semibold studio-ink-muted uppercase tracking-wider mb-1">
                {lang === 'fr' ? 'Recouvrements exacts (m²)' : 'Exact overlaps (m²)'}
              </div>
              <table className="w-full text-[11px]">
                <tbody>
                  {topo.overlaps.slice(0, 30).map((o) => (
                    <tr key={`${o.zoneAId}|${o.zoneBId}`} className="border-b studio-border/60">
                      <td className="py-1 pr-3 font-mono">{zoneCodeById.get(o.zoneAId) ?? o.zoneAId} × {zoneCodeById.get(o.zoneBId) ?? o.zoneBId}</td>
                      <td className="py-1 pr-3 text-right font-mono">{o.overlapM2.toFixed(2)} m²</td>
                      <td className="py-1 pr-3 text-right font-mono">{(o.pctOfSmaller * 100).toFixed(1)} %</td>
                      <td className="py-1 text-right">
                        {o.isSliver
                          ? <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold">sliver</span>
                          : <span className="px-1.5 py-0.5 rounded bg-red-500/15 text-red-700 dark:text-red-300 font-semibold">{lang === 'fr' ? 'à corriger' : 'fix'}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {topo.overlaps.length > 30 && (
                <div className="text-[10px] studio-ink-muted mt-1">… {topo.overlaps.length - 30} {lang === 'fr' ? 'de plus — export CSV complet ci-dessus.' : 'more — full list in the CSV export above.'}</div>
              )}
            </div>
          )}

          <div className="border-t studio-border pt-3 space-y-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="text-[10.5px] font-semibold studio-ink-muted uppercase tracking-wider">
                  {lang === 'fr' ? 'Ouvertures — portes, sas & passages entre zones' : 'Openings — doors, airlocks & passages between zones'}
                </div>
                <div className="text-[10.5px] studio-ink-muted mt-0.5">
                  {storedOpenings.length} {lang === 'fr' ? 'enregistrée(s)' : 'registered'} · {unmatchedOpenings.length} {lang === 'fr' ? 'détectée(s) non enregistrée(s)' : 'detected, not yet registered'}
                </div>
              </div>
              <button
                type="button"
                disabled={!onRegisterOpenings || unmatchedOpenings.length === 0}
                onClick={() => onRegisterOpenings?.()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 text-white text-[11px] font-semibold hover:bg-teal-600 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {lang === 'fr' ? 'Enregistrer les ouvertures détectées' : 'Register detected openings'}
              </button>
            </div>
            {(storedOpenings.length > 0 || unmatchedOpenings.length > 0) ? (
              <div className="overflow-x-auto">
                <table className="w-full text-[11px]">
                  <tbody>
                    {storedOpenings.map((op) => (
                      <tr key={op.id} className="border-b studio-border/60">
                        <td className="py-1 pr-3 font-mono font-semibold">{op.code}</td>
                        <td className="py-1 pr-3">{op.kind}</td>
                        <td className="py-1 pr-3 font-mono">{zoneCodeById.get(op.zoneAId) ?? op.zoneAId} ↔ {op.zoneBId ? (zoneCodeById.get(op.zoneBId) ?? op.zoneBId) : 'EXT'}</td>
                        <td className="py-1 pr-3 text-right font-mono">{op.widthMeters?.value != null ? `${op.widthMeters.value.toFixed(2)} m` : '—'}</td>
                        <td className="py-1 pr-3 font-mono text-[10px]">{op.source}</td>
                        <td className="py-1 text-right">
                          <span className="px-1.5 py-0.5 rounded bg-teal-500/15 text-teal-700 dark:text-teal-300 font-semibold">{lang === 'fr' ? 'enregistrée' : 'registered'}</span>
                        </td>
                      </tr>
                    ))}
                    {unmatchedOpenings.slice(0, 30).map((cand, ci) => (
                      <tr key={`cand-${cand.zoneAId}-${cand.zoneBId}-${ci}`} className="border-b studio-border/60">
                        <td className="py-1 pr-3 font-mono text-amber-600 dark:text-amber-400">…</td>
                        <td className="py-1 pr-3">{cand.kind}</td>
                        <td className="py-1 pr-3 font-mono">{zoneCodeById.get(cand.zoneAId) ?? cand.zoneAId} ↔ {cand.zoneBId ? (zoneCodeById.get(cand.zoneBId) ?? cand.zoneBId) : 'EXT'}</td>
                        <td className="py-1 pr-3 text-right font-mono">{cand.widthMeters.value != null ? `${cand.widthMeters.value.toFixed(2)} m` : '—'}</td>
                        <td className="py-1 pr-3 font-mono text-[10px]">{cand.source} · {Math.round(cand.confidence * 100)}%</td>
                        <td className="py-1 text-right">
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold">{lang === 'fr' ? 'détectée' : 'detected'}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-[11px] studio-ink-muted leading-relaxed">
                {lang === 'fr'
                  ? 'Aucune ouverture pour le moment : une ouverture est détectée quand un segment de circulation, un flux tracé ou un nœud de contrôle franchit/existe sur une frontière partagée entre deux zones.'
                  : 'No opening yet: an opening is detected when a circulation segment, a drawn flow, or a checkpoint node crosses/sits on a shared boundary between two zones.'}
              </p>
            )}
          </div>

          {storedOpenings.length > 0 && (
            <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-2.5 space-y-1.5">
              <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-sky-700 dark:text-sky-300 uppercase tracking-wider">
                <Accessibility className="w-3.5 h-3.5" />
                {lang === 'fr' ? 'Graphe PMR / évacuation' : 'PMR / egress graph'} · ≥ {pmr.minWidthM.toFixed(2).replace('.', ',')} m
              </div>
              <p className="text-[11px] studio-ink-2 leading-relaxed">
                {lang === 'fr' ? 'Entrées publiques : ' : 'Public entrances: '}
                <span className="font-mono font-semibold">{pmr.entryZoneIds.length}</span>
                {' · '}
                {lang === 'fr' ? 'zones atteignables en PMR : ' : 'PMR-reachable zones: '}
                <span className="font-mono font-semibold">{pmr.pmrReachableZoneIds.size}/{project.zones.length}</span>
                {' · '}
                {lang === 'fr' ? 'avec issue PMR vers l’extérieur : ' : 'with PMR egress outside: '}
                <span className="font-mono font-semibold">{pmr.pmrEgressZoneIds.size}/{project.zones.length}</span>
              </p>
              {(pmr.unreachableZones.length > 0 || pmr.noPmrEgressZones.length > 0 || pmr.narrowPmrOpenings.length > 0 || pmr.unknownWidthOpenings.length > 0) ? (
                <ul className="text-[11px] space-y-0.5 text-amber-700 dark:text-amber-300">
                  {pmr.unreachableZones.length > 0 && (
                    <li>{lang === 'fr' ? 'Inatteignables en PMR depuis les entrées : ' : 'Unreachable for PMR from entrances: '}<span className="font-mono font-semibold">{pmr.unreachableZones.map((z) => z.code).join(', ')}</span></li>
                  )}
                  {pmr.noPmrEgressZones.length > 0 && (
                    <li>{lang === 'fr' ? 'Sans issue PMR vers l’extérieur : ' : 'No PMR egress to the outside: '}<span className="font-mono font-semibold">{pmr.noPmrEgressZones.map((z) => z.code).join(', ')}</span></li>
                  )}
                  {pmr.narrowPmrOpenings.length > 0 && (
                    <li>{lang === 'fr' ? `Passages piétons < ${pmr.minWidthM.toFixed(2).replace('.', ',')} m : ` : `Pedestrian passages < ${pmr.minWidthM.toFixed(2)} m: `}<span className="font-mono font-semibold">{pmr.narrowPmrOpenings.map((o) => o.code).join(', ')}</span></li>
                  )}
                  {pmr.unknownWidthOpenings.length > 0 && (
                    <li>{lang === 'fr' ? `Largeur non renseignée (PMR non vérifiable) : ${pmr.unknownWidthOpenings.length} ouverture(s)` : `Width not declared (PMR unverifiable): ${pmr.unknownWidthOpenings.length} opening(s)`}</li>
                  )}
                </ul>
              ) : (
                <p className="text-[11px] text-emerald-600 dark:text-emerald-400">
                  {lang === 'fr' ? 'Toutes les zones sont reliées aux entrées et à l’extérieur par des parcours conformes PMR.' : 'Every zone connects to entrances and to the outside via PMR-compliant routes.'}
                </p>
              )}
              <p className="text-[10px] studio-ink-muted">
                {lang === 'fr'
                  ? 'Basé sur les ouvertures enregistrées uniquement (piétonnes, non fermées) et les liaisons verticales ascenseur/rampe. Détail des alertes : onglet Validation (PMR_*).'
                  : 'Based on registered openings only (pedestrian, not closed) and lift/ramp vertical links. Alert details: Validation tab (PMR_*).'}
              </p>
            </div>
          )}

          <div className="text-[10.5px] studio-ink-muted">
            {lang === 'fr' ? 'Frontières partagées détectées : ' : 'Shared boundaries detected: '}
            <span className="font-mono font-semibold studio-ink">{topo.sharedBoundaries.filter((s) => s.sharedLengthM >= 0.05).length}</span>
            {lang === 'fr' ? ' paires de zones · l’union est estimée (exacte hors chevauchements triples).' : ' zone pairs · union is an estimate (exact unless triple overlaps exist).'}
          </div>
        </div>
      </div>
    </div>
  );
}
