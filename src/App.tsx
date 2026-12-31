import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildDemoAirportProject } from './data/demoTerminal';
import { BHS_EQUIPMENT_CATALOG, DEFAULT_VISIBILITY } from './schema/catalogs';
import type {
  AccessRestriction,
  AirportProject,
  BhsEquipmentType,
  Category,
  CirculationNode,
  CirculationSegment,
  DrawnFlowLine,
  EntityGeometry,
  Equipment,
  FlowColorPalette,
  LayerVisibilityState,
  Level,
  Lot,
  ModuleId,
  NodeType,
  Point2D,
  ProgressRecord,
  RawGeometry,
  ScenarioOverride,
  ValidationIssue,
  ValidationIssueStatus,
  VerticalElementCategory,
  Zone,
} from './schema/types';
import {
  buildZoneFromPolygon,
  instantiateFlowTemplate,
  translateEntityGeometry,
  type FlowProcessTemplate,
} from './engines/cadDrawingEngine';
import {
  getRequiredSecurityBadgeForZone,
  isAirsideZone,
  RESTRICTED_ACCESS_LEVELS,
  SECURITY_BADGE_META,
  verifyAirsideZoneAccess,
  type SecurityBadgeTier,
} from './engines/airsideSecurityEngine';
import { computeSegmentLength } from './engines/circulationEngine';
import { analyzeRawGeometry, hashString } from './engines/geometryEngine';
import {
  firstImportedLevelId,
  isDuplicateZoneGeometry,
  isHatchContourSameRoom,
  matchColorCategory,
  sanitizeImportedLevels,
  type DxfImportResult,
} from './engines/dxfParser';
import { exportProjectJson } from './engines/exportEngine';
import {
  createBlankProject,
  parseProjectFile,
  saveProjectToLibrary,
  type ProjectLibrarySummary,
} from './engines/projectFileManager';
import { duplicateScenario } from './engines/scenarioEngine';
import {
  loadSavedProject,
  loadSavedProjectAsync,
  loadUiPrefs,
  saveProjectAsync,
  saveUiPrefs,
  type UiPreferences,
} from './engines/storage';
import { runProjectValidation } from './engines/validationEngine';
import {
  computeZoneAdjacencies,
  convertGeometriesToZones,
  logicalMergeZones,
  logicalSplitZone,
  suggestCategoryId,
} from './engines/zoneIntelligenceEngine';
import {
  autoNameZonesFromGeometries,
  bulkUpdateZones,
  resolveTopoSlivers,
  splitZoneWithLine,
  splitZoneWithPolyline,
  type BulkZonePatch,
  type CadTextRecord,
} from './engines/zoneAuditEngine';
import { applyIncrementalDiff, type IncrementalDiffReport } from './engines/incrementalImportEngine';
import {
  createManualOpening,
  detectOpenings,
  duplicateOpeningOffset,
  findStoredOpeningNear,
  registerDetectedOpenings,
  resizeOpeningWidth,
  type ManualOpeningInput,
} from './engines/openingEngine';
import type { Opening } from './schema/types';
import { DxfImportWizardModal } from './components/DxfImportWizardModal';
import { ImportDrawingModal, type PrefilledDrawingFile } from './components/ImportDrawingModal';
import { ProjectManagerModal } from './components/ProjectManagerModal';
import { ZoneAuditModal } from './components/ZoneAuditModal';
import { GuidedTour } from './components/GuidedTour';
import { HelpCenter } from './components/HelpCenter';
import { LeftContextDrawer } from './components/LeftContextDrawer';
import { PlanCanvas, type SelectionTarget, type SymbologyMode } from './components/PlanCanvas';
import { RightInspectorDrawer } from './components/RightInspectorDrawer';
import { CommandPalette } from './components/CommandPalette';
import { ModuleIconRail, TopCommandBar } from './components/ShellChrome';
import { ToastStack } from './components/ToastStack';
import { exportProjectDxf } from './engines/dxfExportEngine';
import { exportProjectXlsx, exportSurfacesAndOpeningsXlsx, printCommitteeDossier } from './engines/exportEngine';
import { ValidationDrawer } from './components/ValidationDrawer';
import { AnalyticsView } from './components/views/AnalyticsView';
import { ConstructionView } from './components/views/ConstructionView';
import { OverviewDashboard } from './components/views/OverviewDashboard';
import { OverviewStrip } from './components/views/OverviewStrip';
import { PlansManagerView } from './components/views/PlansManagerView';
import { ReportsView } from './components/views/ReportsView';
import { ScenariosView } from './components/views/ScenariosView';
import { SettingsView } from './components/views/SettingsView';
import { applyTheme, loadSavedThemeId } from './design/ThemeRegistry';
import { toastBus } from './design/ToastService';
import {
  connectBridgeWebSocket,
  fetchBridgeInventory,
  focusBridgeSession,
  launchAutoCadVersion,
  runLaunchSequence,
  scanBridge,
  setBridgeAutoScan,
  setBridgeSimulationMode,
  switchBridgeSession,
  type BridgeSnapshot,
  type InstalledCadVersion,
  type LiveCadSession,
} from './services/bridgeClient';

const CANVAS_MODULES = new Set<ModuleId>([
  'overview',
  'zoning',
  'landside',
  'airside',
  'passenger-flow',
  'bhs',
  'vehicles',
  'animation',
]);

const TIMELINE_MODULES = new Set<ModuleId>([
  'animation',
  'passenger-flow',
  'landside',
  'airside',
  'bhs',
  'vehicles',
]);

export default function App() {
  const [ui, setUi] = useState<UiPreferences>(loadUiPrefs);
  const [project, setProject] = useState<AirportProject>(() => loadSavedProject() ?? buildDemoAirportProject());
  const [undoStack, setUndoStack] = useState<AirportProject[]>([]);
  const [redoStack, setRedoStack] = useState<AirportProject[]>([]);

  const [activeModule, setActiveModule] = useState<ModuleId>('overview');
  const [activeLevelId, setActiveLevelId] = useState<string>(() => {
    const initial = loadSavedProject() ?? buildDemoAirportProject();
    return initial.levels.find((l) => l.code === 'L1')?.id ?? initial.levels[0]?.id ?? '';
  });
  const [activeScenarioId, setActiveScenarioId] = useState<string>(() => project.scenarios[0]?.id ?? 'scn-base');
  const [visibility, setVisibility] = useState<LayerVisibilityState>({ ...DEFAULT_VISIBILITY });
  const [symbology, setSymbology] = useState<SymbologyMode>('CATEGORY');
  const [domainFilter, setDomainFilter] = useState<'ALL' | 'AIRSIDE' | 'LANDSIDE'>('ALL');
  const [badgeTierFilter, setBadgeTierFilter] = useState<'ALL' | SecurityBadgeTier>('ALL');
  const [showZoneRestrictions, setShowZoneRestrictions] = useState(true);

  const [selectedTargets, setSelectedTargets] = useState<SelectionTarget[]>([]);
  const [pendingBhsType, setPendingBhsType] = useState<BhsEquipmentType | null>(null);
  const [focusPointTrigger, setFocusPointTrigger] = useState<{ point: Point2D; nonce: number } | null>(null);
  const [validationOpen, setValidationOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [dxfWizardOpen, setDxfWizardOpen] = useState(false);
  const [importDrawingOpen, setImportDrawingOpen] = useState(false);
  const [projectManagerOpen, setProjectManagerOpen] = useState(false);
  const [projectManagerFocusNew, setProjectManagerFocusNew] = useState(false);
  const [dxfPrefill, setDxfPrefill] = useState<{ fileName: string; content: string; nonce: number } | null>(null);
  const [themeId, setThemeId] = useState<string>(() => loadSavedThemeId());
  const [overviewMode, setOverviewMode] = useState<'dashboard' | 'plan'>('dashboard');
  const [isolatedCadLayerId, setIsolatedCadLayerId] = useState<string | null>(null);
  /** Visibilités des calques photographiées à l'entrée en isolation (restaurées à la sortie). */
  const layerVisibilityBeforeIsolationRef = useRef<Map<string, boolean> | null>(null);
  const [cadLayerFocusNonce, setCadLayerFocusNonce] = useState(0);
  const [measureToggleNonce, setMeasureToggleNonce] = useState(0);

  // Real-Time AutoCAD Bridge State
  const [bridgeConnected, setBridgeConnected] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [bridgeSnapshot, setBridgeSnapshot] = useState<BridgeSnapshot | null>(null);
  const [scanningBridge, setScanningBridge] = useState(false);
  const [switchingSessionId, setSwitchingSessionId] = useState<string | null>(null);
  const [launchingVersionId, setLaunchingVersionId] = useState<string | null>(null);
  const bridgeWsRef = useRef<ReturnType<typeof connectBridgeWebSocket> | null>(null);
  const projectRef = useRef(project);
  projectRef.current = project;
  const userEditedRef = useRef(false);
  const skipNextCadPushRef = useRef(false);

  // Visual Animation State (strictly decoupled!)
  const [isPlaying, setIsPlaying] = useState(true);
  const [animSpeed, setAnimSpeed] = useState(1);
  const [paxSpeed, setPaxSpeed] = useState(1);
  const [baggageSpeed, setBaggageSpeed] = useState(1);
  const [vehicleSpeed, setVehicleSpeed] = useState(1);
  const [pmrSpeed, setPmrSpeed] = useState(1);
  const [zoneAuditOpen, setZoneAuditOpen] = useState(false);
  const [splitZoneTrigger, setSplitZoneTrigger] = useState<{ zoneId: string; nonce: number } | null>(null);
  const [progressiveReveal, setProgressiveReveal] = useState(false);
  const [densityFactor, setDensityFactor] = useState(1.0);

  const svgRef = useRef<SVGSVGElement | null>(null);

  const showToast = useCallback((msg: string, kind: 'info' | 'success' | 'warning' | 'error' = 'info') => {
    toastBus.push(kind, msg);
  }, []);

  // Multi-Theme application & persistence
  useEffect(() => {
    const applied = applyTheme(themeId);
    if (ui.theme !== applied.mode) {
      setUi((u) => ({ ...u, theme: applied.mode }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeId]);

  useEffect(() => {
    saveUiPrefs(ui);
  }, [ui]);

  // Real-time WebSocket Bridge Hub connection
  useEffect(() => {
    let active = true;
    fetchBridgeInventory().then((snap) => {
      if (active && snap) {
        setBridgeSnapshot(snap);
        setBridgeConnected(snap.sessions.some((s) => !s.isSimulated));
      }
    });

    const sock = connectBridgeWebSocket({
      onStatusChange: (connected) => {
        if (active) setWsConnected(connected);
      },
      onSnapshot: (snap) => {
        if (!active) return;
        setBridgeSnapshot(snap);
        setBridgeConnected(snap.sessions.some((s) => !s.isSimulated));
      },
      onSequenceUpdate: (sequence) => {
        if (!active) return;
        setBridgeSnapshot((prev) => (prev ? { ...prev, sequence } : prev));
      },
      onLatency: (ms) => {
        if (active) setLatencyMs(ms);
      },
      onSelectionSynced: ({ handles, fromCad }) => {
        if (!active || !fromCad || handles.length === 0) return;
        const proj = projectRef.current;
        const upper = new Set(handles.map((h) => h.trim().toUpperCase()));
        const geomIdsByHandle = new Set(
          proj.geometries
            .filter((g) => upper.has(g.dwgHandle.toUpperCase()) || upper.has(g.id.toUpperCase()))
            .map((g) => g.id)
        );
        const matched: SelectionTarget[] = [];
        let focusLvId: string | null = null;
        let focusPt: Point2D | null = null;

        for (const z of proj.zones) {
          if (
            upper.has(z.code.toUpperCase()) ||
            upper.has(z.id.toUpperCase()) ||
            z.geometryRefs.some((r) => geomIdsByHandle.has(r))
          ) {
            matched.push({ kind: 'ZONE', id: z.id });
            if (!focusLvId) {
              focusLvId = z.levelId;
              const fg = proj.geometries.find((g) => g.id === z.geometryRefs[0]);
              if (fg) focusPt = fg.centroid;
            }
          }
        }
        for (const n of proj.nodes) {
          if (upper.has(n.code.toUpperCase()) || upper.has(n.id.toUpperCase())) {
            matched.push({ kind: 'NODE', id: n.id });
            if (!focusLvId) { focusLvId = n.levelId; focusPt = n.position; }
          }
        }
        for (const eq of proj.equipment) {
          if (upper.has(eq.code.toUpperCase()) || upper.has(eq.id.toUpperCase())) {
            matched.push({ kind: 'EQUIPMENT', id: eq.id });
            if (!focusLvId) { focusLvId = eq.levelId; focusPt = eq.position; }
          }
        }

        if (matched.length > 0) {
          skipNextCadPushRef.current = true;
          setSelectedTargets(matched);
          setUi((u) => ({ ...u, rightDrawerOpen: true }));
          if (focusLvId) setActiveLevelId(focusLvId);
          if (focusPt) setFocusPointTrigger({ point: focusPt, nonce: Date.now() });
          toastBus.push('success', 'Sélection AutoCAD → Studio', `${matched.length} entité(s) synchronisée(s)`);
        } else {
          toastBus.push('info', 'Sélection synchronisée depuis AutoCAD', `${handles.length} handle(s)`);
        }
      },
      onZoomSynced: ({ handles, fromCad }) => {
        if (!active || !fromCad || handles.length === 0) return;
        toastBus.push('info', 'Zoom synchronisé depuis AutoCAD', handles[0]);
      },
      onEventLog: (evt) => {
        if (!active) return;
        if (evt.direction === 'acad→app') {
          toastBus.push('info', 'AutoCAD → Studio', evt.summary);
        }
      },
      onSessionSwitched: ({ activeDocument }) => {
        if (!active || !activeDocument) return;
        toastBus.push('success', 'Session AutoCAD synchronisée', activeDocument);
      },
    });
    bridgeWsRef.current = sock;
    return () => {
      active = false;
      sock.close();
      bridgeWsRef.current = null;
    };
  }, []);

  // Push web UI selection → AutoCAD Bridge in real time
  useEffect(() => {
    if (skipNextCadPushRef.current) {
      skipNextCadPushRef.current = false;
      return;
    }
    if (!wsConnected || !bridgeWsRef.current || !bridgeSnapshot?.activeSessionId || selectedTargets.length === 0) return;
    const handles: string[] = [];
    const proj = projectRef.current;
    for (const t of selectedTargets) {
      if (t.kind === 'ZONE') {
        const z = proj.zones.find((x) => x.id === t.id);
        if (z) {
          for (const ref of z.geometryRefs) {
            const g = proj.geometries.find((x) => x.id === ref);
            if (g?.dwgHandle) handles.push(g.dwgHandle);
          }
          if (z.code) handles.push(z.code);
        }
      } else if (t.kind === 'NODE') {
        const n = proj.nodes.find((x) => x.id === t.id);
        if (n?.code) handles.push(n.code);
      } else if (t.kind === 'EQUIPMENT') {
        const eq = proj.equipment.find((x) => x.id === t.id);
        if (eq?.code) handles.push(eq.code);
      } else if (t.kind === 'GEOMETRY') {
        const g = proj.geometries.find((x) => x.id === t.id);
        if (g?.dwgHandle) handles.push(g.dwgHandle);
      }
    }
    if (handles.length > 0) {
      const uniq = Array.from(new Set(handles)).slice(0, 24);
      const timer = window.setTimeout(() => {
        bridgeWsRef.current?.sendSelection(uniq);
      }, 120);
      return () => window.clearTimeout(timer);
    }
  }, [selectedTargets, wsConnected, bridgeSnapshot?.activeSessionId]);

  const handleScanBridge = useCallback(async () => {
    setScanningBridge(true);
    const snap = await scanBridge();
    if (snap) {
      setBridgeSnapshot(snap);
      setBridgeConnected(snap.sessions.some((s) => !s.isSimulated));
      toastBus.push(
        'info',
        'Scan bridge terminé',
        `${snap.sessions.length} session(s) · ${snap.installedVersions.length} variante(s)`
      );
    } else {
      toastBus.push('error', 'Hub bridge indisponible', 'Vérifiez que server.ts tourne (npm run dev).');
    }
    setScanningBridge(false);
  }, []);

  const handleRunBridgeSequence = useCallback(async () => {
    const snap = await runLaunchSequence();
    if (snap) {
      setBridgeSnapshot(snap);
      setBridgeConnected(snap.sessions.some((s) => !s.isSimulated));
      toastBus.push('success', 'Séquence bridge terminée', `${snap.sessions.length} session(s) · port :${snap.serverPort}`);
    } else {
      toastBus.push('error', 'Erreur séquence bridge', 'Impossible de contacter /api/bridge/launch-sequence.');
    }
  }, []);

  const handleToggleAutoScan = useCallback(async (enabled: boolean) => {
    const snap = await setBridgeAutoScan(enabled, 12);
    if (snap) {
      setBridgeSnapshot(snap);
      toastBus.push(
        'info',
        enabled ? 'Auto-scan activé (12s)' : 'Auto-scan désactivé',
        enabled ? 'Détection continue des instances AutoCAD en arrière-plan.' : undefined
      );
    }
  }, []);

  const handleToggleBridgeSim = useCallback(async (enabled: boolean) => {
    const snap = await setBridgeSimulationMode(enabled);
    if (snap) {
      setBridgeSnapshot(snap);
      toastBus.push(
        enabled ? 'warning' : 'info',
        enabled ? 'Mode DEMO SIMULATION activé' : 'Mode DEMO SIMULATION désactivé',
        enabled ? 'Sessions AutoCAD simulées pour tester le basculement temps réel.' : 'Retour au scan matériel réel uniquement.'
      );
    }
  }, []);

  const handleSwitchBridgeSession = useCallback(async (session: LiveCadSession, documentName?: string) => {
    setSwitchingSessionId(session.id);
    const res = await switchBridgeSession(session.id, documentName);
    if (res.ok && res.snapshot) {
      setBridgeSnapshot(res.snapshot);
      toastBus.push(
        'success',
        `Basculement → ${session.target}`,
        documentName ?? session.activeDoc ?? undefined
      );
    } else {
      toastBus.push('error', 'Échec du basculement', res.error);
    }
    setSwitchingSessionId(null);
  }, []);

  const handleFocusBridgeSession = useCallback(async (session: LiveCadSession) => {
    const res = await focusBridgeSession(session.id);
    if (res.ok && res.snapshot) {
      setBridgeSnapshot(res.snapshot);
      toastBus.push('success', `Fenêtre activée → ${session.target}`, session.isSimulated ? 'Mode DEMO SIMULATION.' : 'AutoCAD placé au premier plan.');
    } else {
      toastBus.push('error', 'Focus impossible', res.error);
    }
  }, []);

  const handleLaunchBridgeVersion = useCallback(async (version: InstalledCadVersion) => {
    setLaunchingVersionId(version.id);
    const res = await launchAutoCadVersion(version.id);
    if (res.ok && res.snapshot) {
      setBridgeSnapshot(res.snapshot);
      toastBus.push(
        'success',
        `${version.variant} lancé`,
        version.isSimulated ? 'Instance DEMO connectée sur le bridge.' : 'Ouverture en cours sur Windows.'
      );
    } else {
      toastBus.push('error', 'Lancement impossible', res.error);
    }
    setLaunchingVersionId(null);
  }, []);

  const handleSimulateCadToApp = useCallback(() => {
    bridgeWsRef.current?.simulateCadEvent(bridgeSnapshot?.activeDocument ?? undefined);
  }, [bridgeSnapshot?.activeDocument]);

  // Project autosave — débouncé : sérialiser un gros projet (dizaines de
  // milliers de géométries) à chaque frappe coûtait des frames entières.
  // Échec (quota localStorage) signalé une fois par projet, pas silencieux.
  const autosaveWarnedRef = useRef<string | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void saveProjectAsync(project).then((ok) => {
        if (!ok) {
          if (autosaveWarnedRef.current !== project.id) {
            autosaveWarnedRef.current = project.id;
            toastBus.push('warning', 'Autosave navigateur impossible', 'Projet trop volumineux pour le stockage local : exportez-le en .json pour le conserver durablement.');
          }
        } else {
          autosaveWarnedRef.current = null;
        }
      });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [project]);

  // Hydratation IndexedDB au boot : l'autosave vit en IDB (quota large) ;
  // le premier paint utilise le miroir localStorage synchrone s'il existe.
  // Si l'IDB contient un projet plus récent (ou le seul projet), on
  // l'hydrate — sauf si l'utilisateur a déjà édité entre-temps.
  useEffect(() => {
    let cancelled = false;
    loadSavedProjectAsync()
      .then((loaded) => {
        if (cancelled || !loaded || userEditedRef.current) return;
        const current = projectRef.current;
        if (loaded.id === current.id && (loaded.updatedAt ?? '') <= (current.updatedAt ?? '')) return;
        userEditedRef.current = true;
        projectRef.current = loaded;
        setProject(loaded);
        setUndoStack([]);
        setRedoStack([]);
        setSelectedTargets([]);
        setActiveLevelId(loaded.levels.find((l) => l.code === 'L1')?.id ?? loaded.levels[0]?.id ?? '');
        setActiveScenarioId(loaded.scenarios[0]?.id ?? '');
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // Boot uniquement : les gardes (userEditedRef / updatedAt) protègent l'édition.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep valid level & scenario ids
  useEffect(() => {
    if (!project.levels.some((l) => l.id === activeLevelId) && project.levels[0]) {
      setActiveLevelId(project.levels[0].id);
    }
    if (!project.scenarios.some((s) => s.id === activeScenarioId) && project.scenarios[0]) {
      setActiveScenarioId(project.scenarios[0].id);
    }
  }, [project.levels, project.scenarios, activeLevelId, activeScenarioId]);

  // Commit helper with clean Undo/Redo history (no nested setState inside updater) + live validation refresh
  const commitProject = useCallback((
    updater: (prev: AirportProject) => AirportProject,
    scenarioIdOverride?: string,
    options?: { validate?: boolean },
  ) => {
    userEditedRef.current = true;
    const prev = projectRef.current;
    const next = updater(prev);
    if (next === prev) return;
    const stamped: AirportProject = { ...next, updatedAt: new Date().toISOString() };
    // validate:false = paliers intermédiaires d'import par paliers : snapshot
    // undo quand même (1 Ctrl+Z = 1 palier), mais sans validation globale
    // coûteuse à chaque palier (elle tourne au palier final / import simple).
    if (options?.validate !== false) {
      stamped.validationIssues = runProjectValidation(stamped, scenarioIdOverride ?? activeScenarioId);
    }
    projectRef.current = stamped;
    setUndoStack((u) => [...u.slice(-29), prev]);
    setRedoStack([]);
    setProject(stamped);
  }, [activeScenarioId]);

  const pruneSelectionForProject = useCallback((proj: AirportProject) => {
    const zoneIds = new Set(proj.zones.map((z) => z.id));
    const nodeIds = new Set(proj.nodes.map((n) => n.id));
    const segIds = new Set(proj.segments.map((s) => s.id));
    const eqIds = new Set(proj.equipment.map((e) => e.id));
    const flIds = new Set((proj.drawnFlowLines ?? []).map((f) => f.id));
    const opIds = new Set((proj.openings ?? []).map((o) => o.id));
    const gIds = new Set(proj.geometries.map((g) => g.id));
    setSelectedTargets((cur) => cur.filter((t) => {
      switch (t.kind) {
        case 'ZONE': return zoneIds.has(t.id);
        case 'NODE': return nodeIds.has(t.id);
        case 'SEGMENT': return segIds.has(t.id);
        case 'EQUIPMENT': return eqIds.has(t.id);
        case 'FLOW_LINE': return flIds.has(t.id);
        case 'OPENING': return opIds.has(t.id);
        case 'GEOMETRY': return gIds.has(t.id);
        default: return true;
      }
    }));
  }, []);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    const current = projectRef.current;
    setRedoStack((r) => [...r, current]);
    setUndoStack((u) => u.slice(0, -1));
    projectRef.current = prev;
    setProject(prev);
    pruneSelectionForProject(prev);
    showToast('Action annulée (Ctrl+Y pour rétablir).', 'info');
  }, [undoStack, pruneSelectionForProject, showToast]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    const current = projectRef.current;
    setUndoStack((u) => [...u, current]);
    setRedoStack((r) => r.slice(0, -1));
    projectRef.current = next;
    setProject(next);
    pruneSelectionForProject(next);
    showToast('Action rétablie.', 'info');
  }, [redoStack, pruneSelectionForProject, showToast]);

  // Raccourcis standard Ctrl+Z (annuler) / Ctrl+Y ou Ctrl+Maj+Z (rétablir),
  // valables dans tous les modules — jamais dans un champ de saisie, où
  // l'annulation de texte native doit continuer de fonctionner.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // handleUndo/handleRedo lisent project + les piles : réabonnement à chaque mutation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, undoStack, redoStack]);

  // Adapt default visibility/level smoothly when switching business domain modules
  const handleSelectModule = (id: ModuleId) => {
    setActiveModule(id);
    if (id !== 'bhs') setPendingBhsType(null);
    if (id === 'bhs') {
      const b1 = project.levels.find((l) => l.code === 'L-1');
      if (b1) setActiveLevelId(b1.id);
      setSymbology('CATEGORY');
      setVisibility({ ...DEFAULT_VISIBILITY, landside: false, airside: false, vehicles: false, paxDeparture: false, paxArrival: false, paxTransfer: false, bhs: true, equipment: true });
    } else if (id === 'landside' || id === 'vehicles') {
      const l0 = project.levels.find((l) => l.code === 'L0');
      if (l0) setActiveLevelId(l0.id);
      setSymbology('DOMAIN');
      setVisibility({ ...DEFAULT_VISIBILITY, landside: true, airside: false, bhs: false, equipment: false, vehicles: true, paxDeparture: true, paxArrival: true, paxTransfer: false });
    } else if (id === 'airside') {
      const l1 = project.levels.find((l) => l.code === 'L1');
      if (l1) setActiveLevelId(l1.id);
      setSymbology('ACCESS');
      setVisibility({ ...DEFAULT_VISIBILITY, landside: false, airside: true, vehicles: false, bhs: false, equipment: false, paxDeparture: true, paxArrival: true, paxTransfer: true });
    } else if (id === 'zoning') {
      setSymbology('CATEGORY');
      setVisibility({ ...DEFAULT_VISIBILITY, functionalZoning: true, constructionZones: false, areaLabels: true, landside: false, airside: false, paxDeparture: false, paxArrival: false, paxTransfer: false, bhs: false, vehicles: false, equipment: false });
    } else if (id === 'animation') {
      setSymbology('DOMAIN');
      setVisibility({ ...DEFAULT_VISIBILITY, functionalZoning: true, areaLabels: false });
      setIsPlaying(true);
    } else if (id === 'overview') {
      setSymbology('CATEGORY');
      setVisibility({ ...DEFAULT_VISIBILITY });
    }
  };

  const handleSelectScenario = (scnId: string) => {
    setActiveScenarioId(scnId);
    setProject((prev) => ({
      ...prev,
      validationIssues: runProjectValidation(prev, scnId),
    }));
  };

  const handleSelectTarget = (target: SelectionTarget | null, additive = false) => {
    if (!target) {
      setSelectedTargets([]);
      return;
    }
    setSelectedTargets((prev) => {
      const next = additive && target.kind === 'ZONE'
        ? (prev.some((x) => x.kind === 'ZONE' && x.id === target.id)
          ? prev.filter((x) => !(x.kind === 'ZONE' && x.id === target.id))
          : [...prev, target])
        : [target];
      if (target.kind === 'ZONE' && bridgeWsRef.current) {
        const zone = project.zones.find((z) => z.id === target.id);
        if (zone && zone.geometryRefs.length > 0) {
          bridgeWsRef.current.sendSelection(zone.geometryRefs);
        }
      }
      return next;
    });
    setUi((u) => ({ ...u, rightDrawerOpen: true }));
  };

  /** Sélection multiple (fenêtre de sélection, Ctrl+A) : remplace la sélection courante. */
  const handleSelectManyTargets = (targets: SelectionTarget[]) => {
    setSelectedTargets(targets);
    if (targets.length > 0) setUi((u) => ({ ...u, rightDrawerOpen: true }));
  };

  // === Domain Mutations ===
  const handleUpdateZone = (id: string, patch: Partial<Zone>) => {
    commitProject((prev) => ({
      ...prev,
      zones: prev.zones.map((z) => (z.id === id ? { ...z, ...patch, updatedAt: new Date().toISOString() } : z)),
    }));
  };

  const handleUpdateProgress = (zoneId: string, patch: Partial<ProgressRecord>) => {
    commitProject((prev) => {
      const exists = prev.progressRecords.some((r) => r.zoneId === zoneId);
      const now = new Date().toISOString();
      const progressRecords = exists
        ? prev.progressRecords.map((r) =>
            r.zoneId === zoneId
              ? {
                  ...r, ...patch, lastUpdated: now,
                  history: [{ id: `h-${Date.now()}`, timestamp: now, field: Object.keys(patch).join(','), oldValue: String(r.percentComplete), newValue: String(patch.percentComplete ?? r.percentComplete), actor: 'User' }, ...r.history].slice(0, 25),
                }
              : r
          )
        : [
            ...prev.progressRecords,
            {
              id: `prog-${zoneId}`, zoneId, status: 'IN_PROGRESS', percentComplete: 0,
              contractor: 'Non attribué', responsible: '', plannedStart: now.slice(0, 10), plannedEnd: '',
              observations: '', lastUpdated: now, history: [], ...patch,
            },
          ];
      return { ...prev, progressRecords };
    });
  };

  /** TopoTwin : création manuelle d'une ouverture (clic sur une paroi ou formulaire du gestionnaire des baies). */
  const handleCreateOpening = (input: ManualOpeningInput) => {
    const existing = findStoredOpeningNear(projectRef.current, input, 0.8);
    if (existing) {
      setSelectedTargets([{ kind: 'OPENING', id: existing.id }]);
      showToast(
        ui.language === 'fr'
          ? `Une baie existe déjà à cet endroit (${existing.code}) — sélectionnée pour édition.`
          : `An opening already exists here (${existing.code}) — selected for editing.`,
        'info'
      );
      return;
    }
    const opening = createManualOpening(projectRef.current, input);
    commitProject((prev) => ({ ...prev, openings: [...(prev.openings ?? []), opening] }));
    setSelectedTargets([{ kind: 'OPENING', id: opening.id }]);
    const widthTxt = opening.widthMeters.value !== null ? `${opening.widthMeters.value.toFixed(2)} m` : (ui.language === 'fr' ? 'largeur n/d' : 'width n/a');
    showToast(
      ui.language === 'fr'
        ? `${opening.code} ajoutée (${widthTxt}). Ctrl+Z pour annuler.`
        : `${opening.code} added (${widthTxt}). Ctrl+Z to undo.`,
      'success'
    );
  };

  const handleUpdateOpening = (id: string, patch: Partial<Opening>) => {
    commitProject((prev) => ({
      ...prev,
      openings: (prev.openings ?? []).map((op) => (op.id === id ? { ...op, ...patch, updatedAt: new Date().toISOString() } : op)),
    }));
  };

  const handleResizeOpening = (id: string, widthM: number) => {
    commitProject((prev) => ({
      ...prev,
      openings: (prev.openings ?? []).map((op) =>
        op.id === id
          ? { ...op, widthMeters: resizeOpeningWidth(op, widthM), updatedAt: new Date().toISOString() }
          : op
      ),
    }));
  };

  const handleDuplicateOpening = (id: string) => {
    const current = projectRef.current;
    const source = (current.openings ?? []).find((o) => o.id === id);
    if (!source) return;
    const copy = duplicateOpeningOffset(source, current);
    commitProject((prev) => ({ ...prev, openings: [...(prev.openings ?? []), copy] }));
    setSelectedTargets([{ kind: 'OPENING', id: copy.id }]);
    showToast(
      ui.language === 'fr'
        ? `${source.code} dupliquée → ${copy.code} (Ctrl+Z pour annuler).`
        : `${source.code} duplicated → ${copy.code} (Ctrl+Z to undo).`,
      'success'
    );
  };

  const handleMoveOpening = (openingId: string, position: Point2D, angleRad: number) => {
    commitProject((prev) => ({
      ...prev,
      openings: (prev.openings ?? []).map((op) =>
        op.id === openingId ? { ...op, position, angleRad, updatedAt: new Date().toISOString() } : op
      ),
    }));
    showToast(
      ui.language === 'fr'
        ? 'Baie repositionnée sur la paroi (Ctrl+Z pour annuler).'
        : 'Opening repositioned along wall (Ctrl+Z to undo).',
      'info'
    );
  };

  const handleFixSlivers = (levelId?: string) => {
    const res = resolveTopoSlivers(projectRef.current, { levelId, onlyFlaggedSlivers: true });
    if (res.resolvedCount === 0) {
      showToast(
        ui.language === 'fr'
          ? 'Aucun micro-recouvrement (sliver) corrigé automatiquement.'
          : 'No micro-overlaps (slivers) needed automatic repair.',
        'info'
      );
      return;
    }
    commitProject((prev) => ({
      ...prev,
      zones: res.nextZones,
      geometries: res.nextGeometries,
      updatedAt: new Date().toISOString(),
    }));
    showToast(
      ui.language === 'fr'
        ? `${res.resolvedCount} micro-recouvrement(s) corrigé(s) (−${res.reducedOverlapM2.toFixed(2)} m²). Ctrl+Z pour annuler.`
        : `${res.resolvedCount} sliver(s) fixed (−${res.reducedOverlapM2.toFixed(2)} m²). Ctrl+Z to undo.`,
      'success'
    );
  };

  const handleApplyIncrementalDiff = (report: IncrementalDiffReport, selectedIds: Set<string>) => {
    const res = applyIncrementalDiff(projectRef.current, report, selectedIds);
    commitProject(() => res.nextProject);
    showToast(
      ui.language === 'fr'
        ? `Diff DXF appliqué : ${res.updatedCount} mise(s) à jour, ${res.addedCount} ajout(s), ${res.removedCount} retrait(s). Ctrl+Z pour annuler.`
        : `DXF diff applied: ${res.updatedCount} updated, ${res.addedCount} added, ${res.removedCount} removed. Ctrl+Z to undo.`,
      'success'
    );
  };

  const handleDeleteOpening = (id: string) => {
    const existing = (projectRef.current.openings ?? []).find((op) => op.id === id);
    commitProject((prev) => ({ ...prev, openings: (prev.openings ?? []).filter((op) => op.id !== id) }));
    setSelectedTargets((prev) => prev.filter((t) => !(t.kind === 'OPENING' && t.id === id)));
    showToast(
      ui.language === 'fr'
        ? `${existing ? existing.code : 'Baie'} supprimée (Ctrl+Z pour annuler).`
        : `${existing ? existing.code : 'Opening'} deleted (Ctrl+Z to undo).`,
      'info'
    );
  };

  /** TopoTwin : enregistre les ouvertures détectées (portes/sas) non encore présentes. */
  const handleRegisterDetectedOpenings = () => {
    let createdCount = 0;
    commitProject((prev) => {
      const created = registerDetectedOpenings(prev, detectOpenings(prev));
      createdCount = created.length;
      if (created.length === 0) return prev;
      return { ...prev, openings: [...(prev.openings ?? []), ...created] };
    });
    showToast(
      createdCount > 0
        ? ui.language === 'fr'
          ? `${createdCount} ouverture(s) détectée(s) enregistrée(s) — visibles et cliquables en symbologie Couverture TopoTwin.`
          : `${createdCount} detected opening(s) registered — visible and clickable in TopoTwin Coverage symbology.`
        : ui.language === 'fr'
          ? 'Aucune nouvelle ouverture détectée (toutes sont déjà enregistrées).'
          : 'No new detected opening (all already registered).',
      createdCount > 0 ? 'success' : 'info'
    );
  };

  const handleUpdateNode = (id: string, patch: Partial<CirculationNode>) => {
    commitProject((prev) => ({ ...prev, nodes: prev.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }));
  };

  const handleMoveZone = (zoneId: string, dx: number, dy: number) => {
    if (dx === 0 && dy === 0) return;
    commitProject((prev) => {
      const z = prev.zones.find((x) => x.id === zoneId);
      if (!z) return prev;
      const refSet = new Set(z.geometryRefs);
      return {
        ...prev,
        geometries: prev.geometries.map((g) => (refSet.has(g.id) ? translateEntityGeometry(g, dx, dy) : g)),
        zones: prev.zones.map((x) =>
          x.id === zoneId
            ? {
                ...x,
                syncState: x.syncState === 'SYNCED' ? 'CONFLICT' : x.syncState,
                updatedAt: new Date().toISOString(),
              }
            : x
        ),
      };
    });
    showToast(
      ui.language === 'fr'
        ? `Zone déplacée (ΔX ${dx >= 0 ? '+' : ''}${dx}m, ΔY ${dy >= 0 ? '+' : ''}${dy}m)`
        : `Zone moved (ΔX ${dx >= 0 ? '+' : ''}${dx}m, ΔY ${dy >= 0 ? '+' : ''}${dy}m)`,
      'success'
    );
  };

  /** Édition directe de sommets (double-clic CAD) : remplace la géométrie d'une zone et recalcule surface/périmètre/centroïde en un seul commit undo. */
  const handleReplaceZoneGeometry = (zoneId: string, geometryId: string, rawGeometry: RawGeometry) => {
    const zoneBefore = project.zones.find((z) => z.id === zoneId);
    let toastArea: number | null = null;
    commitProject((prev) => {
      const geometries = prev.geometries.map((g) => {
        if (g.id !== geometryId) return g;
        const analyzed = analyzeRawGeometry(rawGeometry);
        const areaScale = g.nativeArea > 1e-9 ? g.areaMeters2 / g.nativeArea : 1;
        const lenScale = g.nativePerimeter > 1e-9 ? g.perimeterMeters / g.nativePerimeter : 1;
        toastArea = Number((analyzed.area * areaScale).toFixed(1));
        return {
          ...g,
          rawGeometry,
          svgPath: analyzed.svgPath,
          fillRule: analyzed.fillRule,
          bbox: analyzed.bbox,
          centroid: analyzed.centroid,
          nativeArea: Number(analyzed.area.toFixed(4)),
          nativePerimeter: Number(analyzed.perimeter.toFixed(4)),
          areaMeters2: Number((analyzed.area * areaScale).toFixed(3)),
          perimeterMeters: Number((analyzed.perimeter * lenScale).toFixed(3)),
          isClosed: analyzed.isClosed,
          hasBulgeSegments: analyzed.hasBulgeSegments,
          holeCount: analyzed.holeCount,
          sourceHash: hashString(JSON.stringify(rawGeometry)),
          syncStatus: g.syncStatus === 'APP_LOGICAL' ? 'APP_LOGICAL' as const : 'MODIFIED' as const,
        };
      });
      const byId = new Map(geometries.map((g) => [g.id, g]));
      return {
        ...prev,
        geometries,
        zones: prev.zones.map((z) => {
          if (z.id !== zoneId) return z;
          return {
            ...z,
            areaMeters2: z.geometryRefs.reduce((s, r) => s + (byId.get(r)?.areaMeters2 ?? 0), 0),
            perimeterMeters: z.geometryRefs.reduce((s, r) => s + (byId.get(r)?.perimeterMeters ?? 0), 0),
            syncState: z.syncState === 'SYNCED' ? 'CONFLICT' as const : z.syncState,
            updatedAt: new Date().toISOString(),
          };
        }),
      };
    });
    if (zoneBefore) {
      showToast(
        ui.language === 'fr'
          ? `Zone ${zoneBefore.code} modifiée${toastArea != null ? ` (${Math.round(toastArea)} m²)` : ''} — Ctrl+Z pour annuler.`
          : `Zone ${zoneBefore.code} updated${toastArea != null ? ` (${Math.round(toastArea)} m²)` : ''} — Ctrl+Z to undo.`,
        'success'
      );
    }
  };

  /** Édition de sommets d'une ligne de flux (double-clic) : déplace un point (+ son étape numérotée). */
  const handleMoveFlowLinePoint = (lineId: string, index: number, pos: Point2D) => {
    commitProject((prev) => ({
      ...prev,
      drawnFlowLines: (prev.drawnFlowLines ?? []).map((fl) =>
        fl.id === lineId
          ? {
              ...fl,
              points: fl.points.map((p, i) => (i === index ? pos : p)),
              steps: fl.steps.map((s, i) => (i === index ? { ...s, position: pos } : s)),
            }
          : fl
      ),
    }));
  };

  /** Supprime un point d'une ligne de flux (Alt+clic sur un sommet en mode édition). */
  const handleRemoveFlowLinePoint = (lineId: string, index: number) => {
    commitProject((prev) => ({
      ...prev,
      drawnFlowLines: (prev.drawnFlowLines ?? []).map((fl) => {
        if (fl.id !== lineId || fl.points.length <= 2) return fl;
        const points = fl.points.filter((_, i) => i !== index);
        const steps = fl.steps
          .filter((_, i) => i !== index)
          .map((s, i) => ({ ...s, stepNumber: i + 1, position: points[i] ?? s.position }));
        return { ...fl, points, steps };
      }),
    }));
  };

  const handleMoveNode = (nodeId: string, pos: Point2D) => {
    commitProject((prev) => {
      const nextNodes = prev.nodes.map((n) => (n.id === nodeId ? { ...n, position: pos } : n));
      const nodeMap = new Map(nextNodes.map((n) => [n.id, n]));
      const levelsById = new Map(prev.levels.map((l) => [l.id, l]));
      const nextSegments = prev.segments.map((s) => {
        if (s.fromNodeId !== nodeId && s.toNodeId !== nodeId) return s;
        return { ...s, lengthMeters: computeSegmentLength(s, nodeMap, levelsById) };
      });
      return { ...prev, nodes: nextNodes, segments: nextSegments };
    });
    showToast(
      ui.language === 'fr'
        ? `Nœud déplacé (X ${pos.x}m, Y ${pos.y}m)`
        : `Node moved (X ${pos.x}m, Y ${pos.y}m)`,
      'success'
    );
  };

  const handleUpdateSegment = (id: string, patch: Partial<CirculationSegment>) => {
    commitProject((prev) => ({ ...prev, segments: prev.segments.map((s) => (s.id === id ? { ...s, ...patch } : s)) }));
  };

  const handleUpdateEquipment = (id: string, patch: Partial<Equipment>) => {
    commitProject((prev) => ({ ...prev, equipment: prev.equipment.map((e) => (e.id === id ? { ...e, ...patch } : e)) }));
  };

  const handleDeleteEquipment = (id: string) => {
    commitProject((prev) => ({
      ...prev,
      equipment: prev.equipment.filter((e) => e.id !== id).map((e) => ({ ...e, connectedToEquipmentIds: e.connectedToEquipmentIds.filter((c) => c !== id) })),
    }));
    setSelectedTargets([]);
  };

  const handlePlaceNode = (pos: Point2D) => {
    const newNode: CirculationNode = {
      id: `n-${Date.now().toString(36)}`,
      code: `N-${project.nodes.length + 1}`,
      label: `Nœud ${project.nodes.length + 1}`,
      type: 'DECISION',
      levelId: activeLevelId,
      position: pos,
      capacityPerHour: { value: null, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false },
    };
    commitProject((prev) => ({ ...prev, nodes: [...prev.nodes, newNode] }));
    setSelectedTargets([{ kind: 'NODE', id: newNode.id }]);
    setUi((u) => ({ ...u, rightDrawerOpen: true }));
    showToast(`Nœud ${newNode.code} placé sur ${project.levels.find((l) => l.id === activeLevelId)?.code}.`);
  };

  const handleConnectNodes = (fromId: string, toId: string) => {
    const nodesById = new Map(project.nodes.map((n) => [n.id, n]));
    const levelsById = new Map(project.levels.map((l) => [l.id, l]));
    const f = nodesById.get(fromId);
    const t = nodesById.get(toId);
    if (!f || !t) return;
    const domain: CirculationSegment['flowDomain'] =
      activeModule === 'vehicles' ? 'VEHICLE' : activeModule === 'bhs' ? 'BHS' : activeModule === 'airside' ? 'AIRSIDE' : 'LANDSIDE';
    const modes: CirculationSegment['allowedModes'] =
      domain === 'VEHICLE' ? ['VEHICLE'] : domain === 'BHS' ? ['BAGGAGE'] : ['PEDESTRIAN'];
    const seg: CirculationSegment = {
      id: `seg-${Date.now().toString(36)}`,
      code: `SEG-${project.segments.length + 1}`,
      fromNodeId: fromId, toNodeId: toId, levelId: f.levelId,
      isVerticalTransition: f.levelId !== t.levelId,
      direction: 'BIDIRECTIONAL',
      widthMeters: { value: null, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
      lengthMeters: computeSegmentLength({ fromNodeId: fromId, toNodeId: toId }, nodesById, levelsById),
      allowedModes: modes, flowDomain: domain,
      maxCapacityPerHour: { value: null, unit: domain === 'VEHICLE' ? 'veh/h' : 'pax/h', dataSource: 'USER_INPUT', isEstimate: false },
      restrictions: [], active: true,
    };
    commitProject((prev) => ({ ...prev, segments: [...prev.segments, seg] }));
    showToast(`Segment ${seg.code} créé (${seg.lengthMeters} m).`);
  };

  const handlePlaceBhsEquipment = (type: BhsEquipmentType, pos: Point2D) => {
    const meta = BHS_EQUIPMENT_CATALOG.find((c) => c.type === type);
    const eq: Equipment = {
      id: `eq-${Date.now().toString(36)}`,
      code: `${meta?.shortCode ?? 'BHS'}-${project.equipment.length + 1}`,
      name: meta?.labelFr ?? type,
      type, levelId: activeLevelId, position: pos, rotationDeg: 0,
      widthM: meta?.defaultWidthM ?? 3, lengthM: meta?.defaultLengthM ?? 5,
      ports: [{ id: 'in', kind: 'IN', offset: { x: -2, y: 0 } }, { id: 'out', kind: 'OUT', offset: { x: 2, y: 0 } }],
      connectedToEquipmentIds: [],
      capacityBagsPerHour: { value: null, unit: 'bags/h', dataSource: 'USER_INPUT', isEstimate: false, assumptions: ['Capacité constructeur non inventée — à saisir.'] },
      speedMps: { value: null, unit: 'm/s', dataSource: 'USER_INPUT', isEstimate: false },
      processingTimeSec: { value: null, unit: 's', dataSource: 'USER_INPUT', isEstimate: false },
      status: 'PLANNED', isCustom: true,
    };
    commitProject((prev) => ({ ...prev, equipment: [...prev.equipment, eq] }));
    setSelectedTargets([{ kind: 'EQUIPMENT', id: eq.id }]);
    setUi((u) => ({ ...u, rightDrawerOpen: true }));
    showToast(`Équipement ${eq.code} ajouté (capacité à renseigner).`);
  };

  const handleCreateDrawnZone = (input: {
    vertices: Point2D[];
    code: string;
    name: string;
    categoryId: string;
    accessRestriction: AccessRestriction;
    colorOverride?: string;
  }) => {
    const drawingId =
      project.levels.find((l) => l.id === activeLevelId)?.drawingIds[0] ??
      project.drawings[0]?.id ??
      'dwg-web';
    const layerId = project.layers[0]?.id ?? 'layer-web-zones';
    const { geometry, zone } = buildZoneFromPolygon({
      ...input,
      levelId: activeLevelId,
      drawingId,
      layerId,
    });
    commitProject((prev) => ({
      ...prev,
      geometries: [...prev.geometries, geometry],
      zones: [...prev.zones, zone],
    }));
    setSelectedTargets([{ kind: 'ZONE', id: zone.id }]);
    setUi((u) => ({ ...u, rightDrawerOpen: true }));
    if (RESTRICTED_ACCESS_LEVELS.has(zone.accessRestriction)) {
      const check = verifyAirsideZoneAccess(zone, {
        ...project,
        geometries: [...project.geometries, geometry],
        zones: [...project.zones, zone],
      });
      const toastKind = check.status === 'COMPLIANT' ? 'success' : check.status === 'CRITICAL' ? 'error' : 'warning';
      showToast(
        `Zone ${zone.code} (${Math.round(zone.areaMeters2)} m²) — ${check.summaryFr}`,
        toastKind
      );
    } else {
      showToast(`Zone ${zone.code} tracée (${Math.round(zone.areaMeters2)} m²).`, 'success');
    }
  };

  const handleDeleteZones = useCallback((ids: string[]) => {
    const idSet = new Set(ids.filter(Boolean));
    if (idSet.size === 0) return;
    const validIds = project.zones.filter((z) => idSet.has(z.id)).map((z) => z.id);
    if (validIds.length === 0) return;
    const validSet = new Set(validIds);
    commitProject((prev) => {
      const toDelete = prev.zones.filter((z) => validSet.has(z.id));
      if (toDelete.length === 0) return prev;
      const geomRefSet = new Set<string>();
      for (const z of toDelete) {
        for (const gid of z.geometryRefs) geomRefSet.add(gid);
      }
      return {
        ...prev,
        zones: prev.zones
          .filter((z) => !validSet.has(z.id))
          .map((z) =>
            z.adjacentZoneIds?.some((adjId) => validSet.has(adjId))
              ? { ...z, adjacentZoneIds: z.adjacentZoneIds.filter((adjId) => !validSet.has(adjId)) }
              : z,
          ),
        geometries: prev.geometries.filter((g) => !(geomRefSet.has(g.id) && g.syncStatus === 'APP_LOGICAL')),
      };
    });
    setSelectedTargets((prev) => prev.filter((t) => !(t.kind === 'ZONE' && validSet.has(t.id))));
    showToast(
      validIds.length === 1
        ? 'Zone supprimée. (Ctrl+Z pour annuler)'
        : `${validIds.length} zones supprimées. (Ctrl+Z pour annuler)`,
      'info',
    );
  }, [project.zones, commitProject, showToast]);

  const handleDeleteZone = (id: string) => handleDeleteZones([id]);

  const handleBulkUpdateZones = useCallback((ids: string[], patch: BulkZonePatch) => {
    let count = 0;
    commitProject((prev) => {
      const res = bulkUpdateZones(prev.zones, ids, patch);
      count = res.updatedCount;
      return { ...prev, zones: res.zones };
    });
    if (count > 0) {
      showToast(`${count} zone(s) mise(s) à jour en lot.`, 'success');
    }
  }, [commitProject, showToast]);

  const handleMergeZones = useCallback((ids: string[]) => {
    const idSet = new Set(ids);
    const toMerge = project.zones.filter((z) => idSet.has(z.id));
    if (toMerge.length < 2) return;
    const first = toMerge[0];
    const merged = logicalMergeZones(
      toMerge,
      `${first.name} (+${toMerge.length - 1})`,
      `${first.code}+`,
    );
    if (!merged) return;
    commitProject((prev) => ({
      ...prev,
      zones: [...prev.zones.filter((z) => !idSet.has(z.id)), merged],
    }));
    setSelectedTargets([{ kind: 'ZONE', id: merged.id }]);
    showToast(`${toMerge.length} zones fusionnées (${Math.round(merged.areaMeters2)} m²). (Ctrl+Z pour annuler)`, 'success');
  }, [project.zones, commitProject, showToast]);

  const splitSuffix = (index: number): string => {
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    if (index < letters.length) return letters[index];
    return `${letters[Math.floor(index / letters.length) - 1]}${letters[index % letters.length]}`;
  };

  const applyPolylineSplit = useCallback((zoneId: string, cutPoints: Point2D[]) => {
    let createdIds: string[] = [];
    let areaSummary = '';
    commitProject((prev) => {
      const zone = prev.zones.find((z) => z.id === zoneId);
      if (!zone) return prev;
      const geomById = new Map(prev.geometries.map((g) => [g.id, g]));
      const result = splitZoneWithPolyline(zone, geomById, cutPoints);
      if (!result || result.pieces.length < 2) return prev;

      const now = new Date().toISOString();
      const srcGeom = geomById.get(zone.geometryRefs[0]);
      const baseLayerId = srcGeom?.layerId ?? prev.layers[0]?.id ?? 'layer-drawn';
      const baseDrawingId = srcGeom?.drawingId ?? prev.drawings[0]?.id ?? 'dwg-local';

      const newGeoms: EntityGeometry[] = [];
      const newZones: Zone[] = [];
      result.pieces.forEach((pc, idx) => {
        const suf = splitSuffix(idx);
        const built = buildZoneFromPolygon({
          vertices: pc.vertices.map((v) => ({ x: v.x, y: v.y })),
          code: `${zone.code}-${suf}`,
          name: `${zone.name} — ${suf}`,
          categoryId: zone.categoryId,
          accessRestriction: zone.accessRestriction,
          colorOverride: zone.colorOverride,
          levelId: zone.levelId,
          drawingId: baseDrawingId,
          layerId: baseLayerId,
          idSuffix: suf,
        });
        const geom: EntityGeometry = { ...built.geometry, syncStatus: 'APP_LOGICAL' };
        newGeoms.push(geom);
        newZones.push({
          ...zone,
          id: built.zone.id,
          code: `${zone.code}-${suf}`,
          name: `${zone.name} — ${suf}`,
          geometryRefs: [geom.id],
          areaMeters2: pc.area,
          perimeterMeters: pc.perimeter,
          isLogicalSplit: true,
          parentZoneIds: [zone.id],
          syncState: 'APP_ONLY',
          updatedAt: now,
        });
      });
      createdIds = newZones.map((z) => z.id);
      areaSummary = newZones.map((z) => `${Math.round(z.areaMeters2)} m²`).join(' + ');
      return {
        ...prev,
        geometries: [...prev.geometries, ...newGeoms],
        zones: [...prev.zones.filter((z) => z.id !== zoneId), ...newZones],
      };
    });
    if (createdIds.length >= 2) {
      setSelectedTargets(createdIds.map((id, i) => ({ kind: 'ZONE', id, multi: i > 0 })));
      showToast(`Zone divisée en ${createdIds.length} entités (${areaSummary}). Ctrl+Z pour annuler.`, 'success');
    } else {
      showToast('La ligne polygonale doit traverser la zone pour former au moins 2 entités.', 'warning');
    }
  }, [commitProject, showToast]);

  const handleSplitZone = useCallback((zoneId: string, mode: 'horizontal' | 'vertical' | 'canvas') => {
    if (mode === 'canvas') {
      setSplitZoneTrigger({ zoneId, nonce: Date.now() });
      showToast('Tracez la ligne polygonale (2+ points, Entrée ou double-clic pour fractionner).', 'info');
      return;
    }
    const zone = project.zones.find((z) => z.id === zoneId);
    if (!zone) return;
    const geom = project.geometries.find((g) => g.id === zone.geometryRefs[0]);
    if (!geom) return;
    const cx = (geom.bbox.minX + geom.bbox.maxX) / 2;
    const cy = (geom.bbox.minY + geom.bbox.maxY) / 2;
    const span = Math.max(geom.bbox.maxX - geom.bbox.minX, geom.bbox.maxY - geom.bbox.minY, 10) * 2;
    const p1 = mode === 'horizontal' ? { x: cx - span, y: cy } : { x: cx, y: cy - span };
    const p2 = mode === 'horizontal' ? { x: cx + span, y: cy } : { x: cx, y: cy + span };
    const geomById = new Map(project.geometries.map((g) => [g.id, g]));
    if (splitZoneWithPolyline(zone, geomById, [p1, p2]) || splitZoneWithLine(zone, geomById, p1, p2)) {
      applyPolylineSplit(zoneId, [p1, p2]);
    } else {
      // Fallback: logical split if geometry is multi-part or non-polyline
      const [zA, zB] = logicalSplitZone(zone, 0.5);
      commitProject((prev) => ({
        ...prev,
        zones: [...prev.zones.filter((z) => z.id !== zoneId), zA, zB],
      }));
      setSelectedTargets([
        { kind: 'ZONE', id: zA.id },
        { kind: 'ZONE', id: zB.id, multi: true },
      ]);
      showToast('Zone séparée logiquement en 2 parties (contour complexe).', 'info');
    }
  }, [project.zones, project.geometries, applyPolylineSplit, commitProject, showToast]);

  const handleAutoNameZones = useCallback((ids?: string[], overwriteVerified = false) => {
    let renamed = 0;
    let reclass = 0;
    commitProject((prev) => {
      const res = autoNameZonesFromGeometries(
        prev.zones,
        prev.geometries,
        prev.layers,
        prev.cadTexts ?? [],
        prev.classificationRules,
        prev.categories,
        { targetIds: ids, overwriteVerified },
      );
      renamed = res.renamedCount;
      reclass = res.reclassifiedCount;
      return { ...prev, zones: res.zones };
    });
    if (renamed === 0 && reclass === 0) {
      showToast('Aucun texte ou convention CAD supplémentaire trouvé pour renommer.', 'info');
    } else {
      showToast(`${renamed} zone(s) renommée(s), ${reclass} reclassée(s) depuis les textes/calques CAD.`, 'success');
    }
  }, [commitProject, showToast]);

  // Touche Suppr (Delete) : supprime toutes les zones sélectionnées (Ctrl+Z pour annuler).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Del') return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (validationOpen || helpOpen || tourOpen || dxfWizardOpen || importDrawingOpen || projectManagerOpen || zoneAuditOpen) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      const zoneIds = selectedTargets.filter((t) => t.kind === 'ZONE').map((t) => t.id);
      if (zoneIds.length === 0) return;
      e.preventDefault();
      handleDeleteZones(zoneIds);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectedTargets,
    validationOpen,
    helpOpen,
    tourOpen,
    dxfWizardOpen,
    importDrawingOpen,
    projectManagerOpen,
    zoneAuditOpen,
    handleDeleteZones,
  ]);

  // Raccourci global Ctrl+K / Cmd+K : ouvre/ferme la palette de commandes rapide.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // === Filtrage & isolation en 1 clic des calques CAO / DXF ===
  const handleToggleCadLayer = useCallback((layerId: string) => {
    if (!isolatedCadLayerId) {
      setProject((prev) => ({
        ...prev,
        layers: prev.layers.map((l) => (l.id === layerId ? { ...l, visible: !l.visible } : l)),
      }));
      return;
    }
    // Pendant l'isolation, tout basculement manuel restaure d'abord la
    // visibilité d'avant isolation, puis applique le basculement demandé.
    const snapshot = layerVisibilityBeforeIsolationRef.current;
    layerVisibilityBeforeIsolationRef.current = null;
    setIsolatedCadLayerId(null);
    setProject((prev) => ({
      ...prev,
      layers: prev.layers.map((l) => {
        const restored = snapshot?.get(l.id);
        if (l.id === layerId) return { ...l, visible: !(restored ?? l.visible) };
        return restored !== undefined ? { ...l, visible: restored } : l;
      }),
    }));
  }, [isolatedCadLayerId]);

  // Restaure la visibilité des calques photographiée à l'entrée en isolation.
  const restoreLayerVisibility = useCallback(() => {
    const snapshot = layerVisibilityBeforeIsolationRef.current;
    layerVisibilityBeforeIsolationRef.current = null;
    setIsolatedCadLayerId(null);
    setProject((prev) => ({
      ...prev,
      layers: prev.layers.map((l) => {
        const restored = snapshot?.get(l.id);
        if (restored !== undefined) return { ...l, visible: restored };
        return snapshot ? l : { ...l, visible: true };
      }),
    }));
    return snapshot !== null;
  }, []);

  const handleIsolateCadLayer = useCallback((layerId: string) => {
    const targetName = project.layers.find((l) => l.id === layerId)?.name ?? layerId;
    if (isolatedCadLayerId === layerId) {
      const restored = restoreLayerVisibility();
      showToast(restored ? 'Visibilité des calques restaurée.' : 'Tous les calques CAO réaffichés.', 'info');
      return;
    }
    if (!layerVisibilityBeforeIsolationRef.current) {
      layerVisibilityBeforeIsolationRef.current = new Map(project.layers.map((l) => [l.id, l.visible]));
    }
    setIsolatedCadLayerId(layerId);
    setProject((prev) => ({
      ...prev,
      layers: prev.layers.map((l) => ({ ...l, visible: l.id === layerId })),
    }));
    showToast(`Calque isolé : ${targetName} (I pour réafficher).`, 'info');
  }, [isolatedCadLayerId, project.layers, restoreLayerVisibility, showToast]);

  const handleShowAllCadLayers = useCallback(() => {
    if (isolatedCadLayerId) {
      restoreLayerVisibility();
      showToast('Visibilité des calques restaurée (avant isolation).', 'info');
      return;
    }
    layerVisibilityBeforeIsolationRef.current = null;
    setProject((prev) => ({
      ...prev,
      layers: prev.layers.map((l) => (l.visible ? l : { ...l, visible: true })),
    }));
    showToast('Tous les calques CAO sont visibles.', 'info');
  }, [isolatedCadLayerId, restoreLayerVisibility, showToast]);

  // === Raccourcis clavier type AutoCAD : L (Calques), D (Mesure), M (Snap), I (Isoler) ===
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (validationOpen || helpOpen || tourOpen || dxfWizardOpen || importDrawingOpen || projectManagerOpen || zoneAuditOpen || commandPaletteOpen) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      const key = e.key.toLowerCase();
      if (key === 'l') {
        e.preventDefault();
        if (activeModule === 'overview' && overviewMode === 'dashboard') setOverviewMode('plan');
        setUi((u) => ({ ...u, leftDrawerOpen: true }));
        setCadLayerFocusNonce(Date.now());
      } else if (key === 'd') {
        e.preventDefault();
        if (activeModule === 'overview' && overviewMode === 'dashboard') setOverviewMode('plan');
        setMeasureToggleNonce(Date.now());
      } else if (key === 'm') {
        e.preventDefault();
        const nextEnabled = !ui.snap.enabled;
        setUi((u) => ({ ...u, snap: { ...u.snap, enabled: nextEnabled } }));
        showToast(
          nextEnabled ? 'Accrochage magnétique activé (M).' : 'Accrochage magnétique désactivé (M).',
          'info',
        );
      } else if (key === 'i') {
        e.preventDefault();
        let targetLayerId: string | null = null;
        const primary = selectedTargets[0];
        if (primary?.kind === 'GEOMETRY') {
          targetLayerId = project.geometries.find((g) => g.id === primary.id)?.layerId ?? null;
        } else if (primary?.kind === 'ZONE') {
          const zone = project.zones.find((z) => z.id === primary.id);
          const refId = zone?.geometryRefs[0];
          if (refId) targetLayerId = project.geometries.find((g) => g.id === refId)?.layerId ?? null;
        }
        if (targetLayerId) {
          handleIsolateCadLayer(targetLayerId);
        } else if (isolatedCadLayerId) {
          handleShowAllCadLayers();
        } else {
          showToast('Sélectionnez une entité ou zone puis appuyez sur I pour isoler son calque.', 'info');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeModule,
    overviewMode,
    validationOpen,
    helpOpen,
    tourOpen,
    dxfWizardOpen,
    importDrawingOpen,
    projectManagerOpen,
    zoneAuditOpen,
    commandPaletteOpen,
    selectedTargets,
    project.geometries,
    project.zones,
    isolatedCadLayerId,
    handleIsolateCadLayer,
    handleShowAllCadLayers,
    showToast,
    ui.snap.enabled,
  ]);

  const handleCreateVerticalNode = (input: {
    pos: Point2D;
    verticalCategory: VerticalElementCategory;
    type: NodeType;
    code: string;
    flowDirectionLabel: 'Up' | 'Down' | 'Up/Down';
    targetLevelId?: string;
    functionDesc: string;
  }) => {
    const activeCode = project.levels.find((l) => l.id === activeLevelId)?.code ?? activeLevelId;
    const targetCode = input.targetLevelId ? (project.levels.find((l) => l.id === input.targetLevelId)?.code ?? input.targetLevelId) : undefined;
    const connectedLevelIds = input.targetLevelId ? [activeLevelId, input.targetLevelId] : [activeLevelId];
    const newNode: CirculationNode = {
      id: `nv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 4)}`,
      code: input.code,
      label: input.functionDesc || input.code,
      type: input.type,
      levelId: activeLevelId,
      position: input.pos,
      isVerticalConnector: true,
      connectedLevelIds,
      verticalCategory: input.verticalCategory,
      flowDirectionLabel: input.flowDirectionLabel,
      connectionLabel: targetCode ? `${activeCode} - ${targetCode}` : activeCode,
      functionDesc: input.functionDesc,
      capacityPerHour: { value: null, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false },
    };
    commitProject((prev) => ({ ...prev, nodes: [...prev.nodes, newNode] }));
    setSelectedTargets([{ kind: 'NODE', id: newNode.id }]);
    setUi((u) => ({ ...u, rightDrawerOpen: true }));
    showToast(`Élément vertical ${newNode.code} (${newNode.verticalCategory}) ajouté.`, 'success');
  };

  const handleCreateFlowLine = (line: DrawnFlowLine) => {
    commitProject((prev) => ({
      ...prev,
      drawnFlowLines: [...(prev.drawnFlowLines ?? []), line],
    }));
    setSelectedTargets([{ kind: 'FLOW_LINE', id: line.id }]);
    setUi((u) => ({ ...u, rightDrawerOpen: true }));
    showToast(`Flux animé ${line.code} créé (${line.points.length} pts).`, 'success');
  };

  const handleUpdateFlowLine = (id: string, patch: Partial<DrawnFlowLine>) => {
    commitProject((prev) => ({
      ...prev,
      drawnFlowLines: (prev.drawnFlowLines ?? []).map((fl) => (fl.id === id ? { ...fl, ...patch } : fl)),
    }));
  };

  const handleDeleteFlowLine = (id: string) => {
    commitProject((prev) => ({
      ...prev,
      drawnFlowLines: (prev.drawnFlowLines ?? []).filter((fl) => fl.id !== id),
    }));
    setSelectedTargets([]);
    showToast('Ligne de flux supprimée.', 'info');
  };

  const handleDeployFlowTemplate = (tpl: FlowProcessTemplate, centerWcs: Point2D) => {
    const line = instantiateFlowTemplate(tpl, activeLevelId, centerWcs, 56);
    commitProject((prev) => ({
      ...prev,
      drawnFlowLines: [...(prev.drawnFlowLines ?? []), line],
    }));
    setSelectedTargets([{ kind: 'FLOW_LINE', id: line.id }]);
    setUi((u) => ({ ...u, rightDrawerOpen: true }));
    showToast(`Processus « ${tpl.titleFr} » implanté (${line.steps.length} étapes).`, 'success');
  };

  const handleMergeSelectedZones = () => {
    const ids = selectedTargets.filter((t) => t.kind === 'ZONE').map((t) => t.id);
    const toMerge = project.zones.filter((z) => ids.includes(z.id));
    if (toMerge.length < 2) return;
    const merged = logicalMergeZones(toMerge, `${toMerge[0].name} (fusion)`, `${toMerge[0].code}-M`);
    if (!merged) return;
    commitProject((prev) => ({
      ...prev,
      zones: [...prev.zones.filter((z) => !ids.includes(z.id)), merged],
    }));
    setSelectedTargets([{ kind: 'ZONE', id: merged.id }]);
    showToast(`Fusion logique de ${toMerge.length} zones effectuée (DWG intact).`);
  };

  const handleSplitSelectedZone = () => {
    const sel = selectedTargets.find((t) => t.kind === 'ZONE');
    if (!sel) return;
    const zone = project.zones.find((z) => z.id === sel.id);
    if (!zone) return;
    const [zA, zB] = logicalSplitZone(zone, 0.5);
    commitProject((prev) => ({
      ...prev,
      zones: [...prev.zones.filter((z) => z.id !== zone.id), zA, zB],
    }));
    setSelectedTargets([{ kind: 'ZONE', id: zA.id }]);
    showToast(`Zone ${zone.code} séparée logiquement en ${zA.code} / ${zB.code}.`);
  };

  const handleRunAutoClassify = () => {
    commitProject((prev) => {
      const layerMap = new Map(prev.layers.map((l) => [l.id, l.name]));
      const geomMap = new Map(prev.geometries.map((g) => [g.id, g]));
      return {
        ...prev,
        zones: prev.zones.map((z) => {
          if (z.verifiedByUser && z.categoryId !== 'cat-unclassified') return z;
          const g = geomMap.get(z.geometryRefs[0]);
          const lyrName = g ? (layerMap.get(g.layerId) ?? '') : '';
          const suggested = suggestCategoryId(z.name, lyrName, prev.classificationRules);
          return suggested !== 'cat-unclassified' ? { ...z, categoryId: suggested } : z;
        }),
      };
    });
    showToast('Classification automatique appliquée selon vos règles.');
  };

  // Import Drawing (DWG & DXF) : le DXF — direct ou converti via le Bridge
  // V01 (document/open + export-dxf/DxfOut) — est chargé dans l'assistant
  // d'import existant (unités, calques, niveaux), sans dupliquer sa logique.
  const handleDrawingReady = useCallback((file: PrefilledDrawingFile) => {
    setDxfPrefill({ fileName: file.fileName, content: file.content, nonce: Date.now() });
    setImportDrawingOpen(false);
    setDxfWizardOpen(true);
  }, []);

  const handleCompleteDxfImport = (
    result: DxfImportResult,
    autoDetectZones: boolean,
    newLevelsCreated: Level[],
    options?: {
      isBatchIntermediate?: boolean;
      isBatchFinal?: boolean;
      batchTotalEntities?: number;
      batchStageCount?: number;
      batchWarnings?: string[];
      colorCategoryMap?: Record<string, string>;
    },
  ) => {
    const isIntermediate = !!options?.isBatchIntermediate;
    const isFinal = !!options?.isBatchFinal;
    // Niveau effectivement importé (pour basculer l'éditeur dessus ensuite) et
    // garde-fou anti-orphelins : aucune entité ne doit pointer vers un niveau
    // absent du projet récepteur, sinon le Canvas (filtre par niveau actif)
    // afficherait un plan vide alors que l'import a bien réussi.
    const mergedLevelsPreview = [...project.levels, ...newLevelsCreated.filter((l) => !project.levels.some((p) => p.id === l.id))];
    const validLevelIds = new Set(mergedLevelsPreview.map((l) => l.id));
    const rawImportedLevelId = firstImportedLevelId(result.geometries, result.layers);
    const importedLevelId = rawImportedLevelId && validLevelIds.has(rawImportedLevelId)
      ? rawImportedLevelId
      : mergedLevelsPreview[0]?.id ?? activeLevelId;

    const applyImport = (prev: AirportProject): AirportProject => {
      const levelsMerged = [...prev.levels, ...newLevelsCreated.filter((l) => !prev.levels.some((p) => p.id === l.id))];
      const validIds = new Set(levelsMerged.map((l) => l.id));
      const { geometries: importedGeometries, layers: importedLayers } = sanitizeImportedLevels(
        result.geometries, result.layers, validIds, levelsMerged[0]?.id ?? importedLevelId,
      );
      const existingGeomIds = new Set(prev.geometries.map((g) => g.id));
      const existingLayerIds = new Set(prev.layers.map((l) => l.id));
      const existingDrawingIds = new Set(prev.drawings.map((d) => d.id));
      const allGeoms = [...prev.geometries, ...importedGeometries.filter((g) => !existingGeomIds.has(g.id))];
      const allLayers = [...prev.layers, ...importedLayers.filter((l) => !existingLayerIds.has(l.id))];
      const allDrawings = existingDrawingIds.has(result.drawing.id)
        ? prev.drawings.map((d) =>
            d.id === result.drawing.id
              ? { ...d, revision: (d.revision ?? 1) + 1, extractedAt: result.drawing.extractedAt, notes: result.drawing.notes }
              : d,
          )
        : [...prev.drawings, result.drawing];
      const candidateSet = new Set(result.candidateZoneGeomIds);
      let candidateGeoms = autoDetectZones
        ? importedGeometries.filter((g) => candidateSet.has(g.id))
        : [];
      if (autoDetectZones && candidateGeoms.length > 0 && prev.zones.length > 0) {
        const LOG_BUCKET = Math.log(1.05);
        const existingBuckets = new Map<string, EntityGeometry[]>();
        const existingZoneGeoms: EntityGeometry[] = [];
        const prevGeomById = new Map(prev.geometries.map((g) => [g.id, g]));
        for (const z of prev.zones) {
          const refId = z.geometryRefs[0];
          const g = refId ? prevGeomById.get(refId) : undefined;
          if (!g || g.areaMeters2 < 0.5) continue;
          existingZoneGeoms.push(g);
          const b = Math.floor(Math.log(g.areaMeters2) / LOG_BUCKET);
          const key = `${g.levelId}:${b}`;
          const list = existingBuckets.get(key);
          if (list) list.push(g);
          else existingBuckets.set(key, [g]);
        }
        candidateGeoms = candidateGeoms.filter((g) => {
          if (g.areaMeters2 < 0.5) return true;
          const b = Math.floor(Math.log(g.areaMeters2) / LOG_BUCKET);
          for (let d = -1; d <= 1; d += 1) {
            const list = existingBuckets.get(`${g.levelId}:${b + d}`);
            if (list && list.some((ez) => isDuplicateZoneGeometry(ez, g))) return false;
          }
          // Même pièce par contenance (hachure inset face à une zone déjà
          // créée depuis son contour, ou inverse) — périmètre complet, pas
          // seulement les buckets de surface ±5 %.
          const gIsHatch = Boolean(g.attributes?.HATCH_PATTERN);
          return !existingZoneGeoms.some((ez) =>
            gIsHatch
              ? isHatchContourSameRoom(g, ez)
              : Boolean(ez.attributes?.HATCH_PATTERN) && isHatchContourSameRoom(ez, g),
          );
        });
      }
      const rawNewZones = autoDetectZones
        ? convertGeometriesToZones(
            candidateGeoms,
            allLayers, result.texts, prev.classificationRules, prev.categories, existingGeomIds
          )
        : [];
      const colorMap = options?.colorCategoryMap;
      const newZones = colorMap && Object.keys(colorMap).length > 0
        ? (() => {
            const catById = new Map(prev.categories.map((c) => [c.id, c]));
            const candById = new Map(candidateGeoms.map((g) => [g.id, g]));
            return rawNewZones.map((z) => {
              const g = candById.get(z.geometryRefs[0]);
              if (!g?.trueColorHex) return z;
              const match = matchColorCategory(g.trueColorHex, colorMap, 20);
              if (!match) return z;
              const cat = catById.get(match.categoryId);
              if (!cat) return z;
              return {
                ...z,
                categoryId: cat.id,
                accessRestriction: cat.defaultAccessLevel,
                colorOverride: match.matchedHex,
                identificationConfidence: 1,
                identificationRationale: `Couleur DXF ${match.matchedHex} associée manuellement → ${cat.name}`,
              };
            });
          })()
        : rawNewZones;
      let mergedZones = [...prev.zones, ...newZones];
      // Pour les paliers intermédiaires d'un import automatique, on diffère le
      // calcul d'adjacence et la validation globale jusqu'au palier final.
      // IMMUABLE : on ne mute jamais les objets Zone de l'état précédent
      // (ils sont référencés par les snapshots undo !).
      if (!isIntermediate) {
        const adj = computeZoneAdjacencies(mergedZones, allGeoms, 2.0);
        mergedZones = mergedZones.map((z) => {
          const nextAdj = adj[z.id] ?? [];
          const same =
            nextAdj.length === z.adjacentZoneIds.length &&
            nextAdj.every((id, i) => id === z.adjacentZoneIds[i]);
          return same ? z : { ...z, adjacentZoneIds: nextAdj };
        });
      }
      const newCadTexts: CadTextRecord[] = result.texts.map((t) => ({
        handle: t.handle,
        text: t.text,
        position: t.position,
        layer: t.layer,
        levelId: importedLevelId,
      }));
      const textKeyOf = (tx: CadTextRecord) =>
        `${tx.handle}|${tx.text}|${Math.round(tx.position.x * 1000)}|${Math.round(tx.position.y * 1000)}|${tx.layer}|${tx.levelId}`;
      const seenTextKeys = new Set((prev.cadTexts ?? []).map(textKeyOf));
      const freshCadTexts = newCadTexts.filter((tx) => {
        const k = textKeyOf(tx);
        if (seenTextKeys.has(k)) return false;
        seenTextKeys.add(k);
        return true;
      });
      const mergedCadTexts = [...(prev.cadTexts ?? []), ...freshCadTexts].slice(-15000);
      return {
        ...prev,
        isDemoData: false,
        drawings: allDrawings,
        levels: levelsMerged,
        layers: allLayers,
        geometries: allGeoms,
        cadTexts: mergedCadTexts,
        zones: mergedZones,
      };
    };

    if (isIntermediate) {
      // Commit SANS validation globale (coûteuse) mais AVEC snapshot undo :
      // chaque palier est annulable/rétablissable indépendamment (Ctrl+Z par
      // palier), au lieu d'un undo qui ne retirait que le palier final.
      commitProject(applyImport, undefined, { validate: false });
      if (importedLevelId) setActiveLevelId(importedLevelId);
      return;
    }

    commitProject(applyImport);
    // Bascule immédiate sur le niveau importé (et retour au plan si l'import
    // a été lancé depuis le gestionnaire de plans).
    if (importedLevelId) setActiveLevelId(importedLevelId);
    if (activeModule === 'plans') {
      setActiveModule('overview');
      setOverviewMode('plan');
    }
    const importedLevelCode = mergedLevelsPreview.find((l) => l.id === importedLevelId)?.code;
    const totalCount = isFinal && options?.batchTotalEntities ? options.batchTotalEntities : result.geometries.length;
    const stageSuffix = isFinal && options?.batchStageCount && options.batchStageCount > 1
      ? ` (${options.batchStageCount} paliers)`
      : '';
    showToast(`DXF importé : ${totalCount.toLocaleString('fr-FR')} entités${stageSuffix}${autoDetectZones ? ' + zones détectées' : ''}${importedLevelCode ? ` sur ${importedLevelCode}` : ''}.`);
    const importWarnings = options?.batchWarnings?.length ? options.batchWarnings : result.warnings;
    if (importWarnings.length > 0) {
      const firstWarning = importWarnings[0];
      const preview = firstWarning.length > 170 ? `${firstWarning.slice(0, 167)}…` : firstWarning;
      showToast(`Import DXF : ${importWarnings.length} avertissement(s) — ${preview}`, 'warning');
    }
  };

  // === Gestionnaire de projets fichiers (nouveau / enregistrer / ouvrir) ===
  // Point d'entrée unique d'ouverture : recalcule la validation, réinitialise
  // undo/sélection et choisit un niveau/scénario valides. L'autosave navigateur
  // (useEffect saveProject) persiste ensuite automatiquement le projet ouvert.
  const applyOpenedProject = useCallback((opened: AirportProject) => {
    const firstScenarioId = opened.scenarios[0]?.id ?? '';
    setProject({ ...opened, validationIssues: runProjectValidation(opened, firstScenarioId) });
    setActiveLevelId(opened.levels.find((l) => l.code === 'L1')?.id ?? opened.levels[0]?.id ?? '');
    setActiveScenarioId(firstScenarioId);
    setUndoStack([]);
    setRedoStack([]);
    setSelectedTargets([]);
    // Aucune trace de l'ancien projet : module, caméra (focus), filtres
    // d'affichage, modales et états temporaires sont réinitialisés. Le
    // nouveau projet s'ouvre donc sur son plan, vierge et centré par défaut.
    setFocusPointTrigger(null);
    setPendingBhsType(null);
    setDxfPrefill(null);
    setValidationOpen(false);
    setActiveModule('overview');
    setOverviewMode('plan');
    setVisibility({ ...DEFAULT_VISIBILITY });
    setSymbology('CATEGORY');
    setDomainFilter('ALL');
    setBadgeTierFilter('ALL');
    setShowZoneRestrictions(true);
  }, []);

  const handleCreateNewProject = useCallback((name: string) => {
    const fresh = createBlankProject(name);
    applyOpenedProject(fresh);
    // Autosave explicite du projet vierge : il remplace immédiatement
    // l'ancien projet dans le stockage navigateur. Sans cela (ou si
    // l'écriture échoue silencieusement), un rechargement restaurerait
    // l'ancien projet — l'utilisateur croirait que la création a échoué.
    void saveProjectAsync(fresh).then((ok) => {
      if (!ok) {
        toastBus.push('warning', 'Nouveau projet créé, mais autosave impossible', 'Stockage navigateur plein ou indisponible : exportez le projet en .json pour le conserver.');
      }
    });
    toastBus.push('success', 'Nouveau projet créé', `« ${fresh.name} » — vierge, prêt pour vos imports DWG/DXF (aucun Bridge requis).`);
  }, [applyOpenedProject]);

  const handleOpenManagedProject = useCallback((opened: AirportProject, sourceLabel: string) => {
    applyOpenedProject(opened);
    toastBus.push('success', 'Projet ouvert', `${opened.name} (${sourceLabel})`);
  }, [applyOpenedProject]);

  const handleSaveProjectToLibrary = useCallback((name: string): ProjectLibrarySummary => {
    return saveProjectToLibrary(projectRef.current, undefined, { name });
  }, []);

  const handleQuickSaveProject = useCallback(() => {
    try {
      const summary = handleSaveProjectToLibrary(projectRef.current.name);
      toastBus.push('success', 'Projet enregistré (bibliothèque locale)', `« ${summary.name} » — ${summary.zoneCount} zones, ${summary.levelCount} niveaux.`);
    } catch (err) {
      toastBus.push('error', 'Enregistrement impossible', (err as Error).message);
    }
  }, [handleSaveProjectToLibrary]);

  const handleExportCurrentProjectJson = useCallback(() => {
    exportProjectJson(projectRef.current);
    toastBus.push('success', 'Projet exporté (.json)', projectRef.current.name);
  }, []);

  const handleImportProjectJson = (jsonText: string) => {
    const parsed = parseProjectFile(jsonText);
    if (!parsed.ok) {
      showToast(`Erreur import JSON : ${parsed.error}`);
      return;
    }
    applyOpenedProject(parsed.project);
    showToast(`Projet JSON importé : ${parsed.project.name}.`);
  };

  const handleDuplicateScenario = (srcId: string) => {
    const src = project.scenarios.find((s) => s.id === srcId);
    if (!src) return;
    const copy = duplicateScenario(src, `${src.name} (Variante)`, `VAR-${project.scenarios.length}`);
    commitProject((prev) => ({ ...prev, scenarios: [...prev.scenarios, copy] }), copy.id);
    setActiveScenarioId(copy.id);
    showToast(`Scénario dupliqué : ${copy.code}.`);
  };

  const handleToggleFlowVisible = (kind: 'PAX' | 'BHS' | 'VEH', id: string) => {
    commitProject((prev) => {
      if (kind === 'PAX') return { ...prev, passengerFlows: prev.passengerFlows.map((f) => (f.id === id ? { ...f, visible: !f.visible } : f)) };
      if (kind === 'BHS') return { ...prev, baggageFlows: prev.baggageFlows.map((f) => (f.id === id ? { ...f, visible: !f.visible } : f)) };
      return { ...prev, vehicleFlows: prev.vehicleFlows.map((f) => (f.id === id ? { ...f, visible: !f.visible } : f)) };
    });
  };

  const handleLocateIssue = (issue: ValidationIssue) => {
    if (issue.levelId) setActiveLevelId(issue.levelId);
    if (!CANVAS_MODULES.has(activeModule)) setActiveModule('overview');
    if (issue.locationWcs) setFocusPointTrigger({ point: issue.locationWcs, nonce: Date.now() });
    setSelectedTargets([{ kind: 'ISSUE', id: issue.id }]);
    setUi((u) => ({ ...u, rightDrawerOpen: true }));
  };

  const handleUpdateIssueStatus = (issueId: string, status: ValidationIssueStatus) => {
    setProject((prev) => ({
      ...prev,
      validationIssues: prev.validationIssues.map((i) => (i.id === issueId ? { ...i, status } : i)),
    }));
  };

  const handleResetDemo = () => {
    const fresh = buildDemoAirportProject();
    setProject(fresh);
    setActiveLevelId(fresh.levels.find((l) => l.code === 'L1')?.id ?? fresh.levels[0].id);
    setActiveScenarioId(fresh.scenarios[0].id);
    setUndoStack([]);
    setRedoStack([]);
    setSelectedTargets([]);
    showToast('Terminal DÉMO multi-niveaux réinitialisé.');
  };

  const activeScenario = useMemo(
    () => project.scenarios.find((s) => s.id === activeScenarioId) ?? project.scenarios[0],
    [project.scenarios, activeScenarioId]
  );

  const openIssues = useMemo(() => project.validationIssues.filter((i) => i.status === 'OPEN'), [project.validationIssues]);
  const criticalCount = useMemo(() => openIssues.filter((i) => i.severity === 'critical').length, [openIssues]);

  const selectedZones = useMemo(() => {
    const ids = new Set(selectedTargets.filter((t) => t.kind === 'ZONE').map((t) => t.id));
    if (ids.size === 0) return [];
    return project.zones.filter((z) => ids.has(z.id));
  }, [selectedTargets, project.zones]);

  const selectedZone = selectedZones[0];

  const catByIdMap = useMemo(
    () => new Map(project.categories.map((c) => [c.id, c])),
    [project.categories]
  );

  const selectedAirsideCount = useMemo(
    () => selectedZones.filter((z) => isAirsideZone(z, catByIdMap)).length,
    [selectedZones, catByIdMap]
  );
  const selectedLandsideCount = selectedZones.length - selectedAirsideCount;

  const applyDomainFilter = useCallback((next: 'ALL' | 'AIRSIDE' | 'LANDSIDE') => {
    setDomainFilter(next);

    // Filter selected zones instantaneously when 1+ zones are selected
    let keptCount: number | null = null;
    if (next !== 'ALL' && selectedZones.length > 0) {
      const matchingIds = new Set(
        selectedZones
          .filter((z) => (next === 'AIRSIDE' ? isAirsideZone(z, catByIdMap) : !isAirsideZone(z, catByIdMap)))
          .map((z) => z.id)
      );
      keptCount = matchingIds.size;
      if (matchingIds.size !== selectedZones.length) {
        setSelectedTargets((prev) => prev.filter((t) => t.kind !== 'ZONE' || matchingIds.has(t.id)));
      }
    }

    if (next === 'AIRSIDE') {
      setShowZoneRestrictions(true);
      setSymbology('ACCESS');
      setVisibility((v) => ({
        ...v,
        airside: true,
        paxDeparture: true,
        paxArrival: true,
        paxTransfer: true,
        securityZones: true,
        landside: false,
        vehicles: false,
      }));
      if (activeModule === 'overview' && overviewMode === 'dashboard') setOverviewMode('plan');
      showToast(
        ui.language === 'fr'
          ? keptCount !== null
            ? `Filtre Airside : ${keptCount}/${selectedZones.length} zone(s) sélectionnée(s) conservée(s)`
            : 'Filtre restrictions Airside actif'
          : keptCount !== null
            ? `Airside filter: kept ${keptCount}/${selectedZones.length} selected zone(s)`
            : 'Airside restriction filter active',
        'info'
      );
    } else if (next === 'LANDSIDE') {
      setShowZoneRestrictions(true);
      setSymbology('ACCESS');
      setVisibility((v) => ({
        ...v,
        landside: true,
        vehicles: true,
        airside: false,
        paxTransfer: false,
        securityZones: false,
      }));
      if (activeModule === 'overview' && overviewMode === 'dashboard') setOverviewMode('plan');
      showToast(
        ui.language === 'fr'
          ? keptCount !== null
            ? `Filtre Landside : ${keptCount}/${selectedZones.length} zone(s) sélectionnée(s) conservée(s)`
            : 'Filtre restrictions Landside actif'
          : keptCount !== null
            ? `Landside filter: kept ${keptCount}/${selectedZones.length} selected zone(s)`
            : 'Landside restriction filter active',
        'info'
      );
    } else {
      setSymbology('CATEGORY');
      setVisibility((v) => ({
        ...v,
        airside: true,
        landside: true,
        vehicles: true,
        securityZones: true,
        paxDeparture: true,
        paxArrival: true,
        paxTransfer: true,
      }));
      showToast(
        ui.language === 'fr' ? 'Filtre Airside/Landside désactivé' : 'Airside/Landside filter cleared',
        'info'
      );
    }
  }, [selectedZones, catByIdMap, activeModule, overviewMode, ui.language]);

  const handleToggleDomainFilter = useCallback(() => {
    let next: 'ALL' | 'AIRSIDE' | 'LANDSIDE';
    if (domainFilter === 'ALL' && selectedZone) {
      next = isAirsideZone(selectedZone, catByIdMap) ? 'AIRSIDE' : 'LANDSIDE';
    } else if (domainFilter === 'ALL') {
      next = 'AIRSIDE';
    } else if (domainFilter === 'AIRSIDE') {
      next = 'LANDSIDE';
    } else {
      next = 'ALL';
    }
    applyDomainFilter(next);
  }, [domainFilter, selectedZone, catByIdMap, applyDomainFilter]);

  const handleSetBadgeTierFilter = useCallback((tier: 'ALL' | SecurityBadgeTier) => {
    setBadgeTierFilter(tier);
    if (tier !== 'ALL' && selectedZones.length > 0) {
      const matchingIds = new Set(
        selectedZones
          .filter((z) => getRequiredSecurityBadgeForZone(z, catByIdMap).tier === tier)
          .map((z) => z.id)
      );
      if (matchingIds.size !== selectedZones.length) {
        setSelectedTargets((prev) => prev.filter((t) => t.kind !== 'ZONE' || matchingIds.has(t.id)));
      }
      if (activeModule === 'overview' && overviewMode === 'dashboard') setOverviewMode('plan');
      showToast(
        ui.language === 'fr'
          ? `Filtre badge ${SECURITY_BADGE_META[tier].nameFr} : ${matchingIds.size}/${selectedZones.length} sélectionnée(s)`
          : `${SECURITY_BADGE_META[tier].nameEn} filter: ${matchingIds.size}/${selectedZones.length} selected`,
        'info'
      );
      return;
    }
    if (tier !== 'ALL') {
      if (activeModule === 'overview' && overviewMode === 'dashboard') setOverviewMode('plan');
      showToast(
        ui.language === 'fr'
          ? `Filtre badge ${SECURITY_BADGE_META[tier].nameFr} actif`
          : `${SECURITY_BADGE_META[tier].nameEn} filter active`,
        'info'
      );
    } else {
      showToast(ui.language === 'fr' ? 'Filtre badge A/B/C désactivé' : 'A/B/C badge filter cleared', 'info');
    }
  }, [selectedZones, catByIdMap, activeModule, overviewMode, ui.language]);

  const handleToggleZoneRestrictions = useCallback(() => {
    setShowZoneRestrictions((prev) => {
      const next = !prev;
      showToast(
        ui.language === 'fr'
          ? next
            ? selectedZone
              ? `Restrictions Airside/Landside affichées (${selectedZone.code})`
              : 'Restrictions Airside/Landside affichées'
            : selectedZone
              ? `Restrictions Airside/Landside masquées (${selectedZone.code})`
              : 'Restrictions Airside/Landside masquées'
          : next
            ? 'Airside/Landside restrictions shown'
            : 'Airside/Landside restrictions hidden',
        'info'
      );
      return next;
    });
  }, [selectedZone, ui.language]);

  const showCanvas = CANVAS_MODULES.has(activeModule);
  const showTimeline = TIMELINE_MODULES.has(activeModule);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden kjl-app-root">
      <TopCommandBar
        project={project}
        activeLevelId={activeLevelId}
        onSelectLevel={(id) => { setActiveLevelId(id); setSelectedTargets([]); }}
        onOpenAddLevel={() => setActiveModule('plans')}
        activeScenario={activeScenario}
        onSelectScenario={handleSelectScenario}
        bridgeSnapshot={bridgeSnapshot}
        wsConnected={wsConnected}
        scanningBridge={scanningBridge}
        switchingSessionId={switchingSessionId}
        launchingVersionId={launchingVersionId}
        onScanBridge={handleScanBridge}
        onToggleBridgeSim={handleToggleBridgeSim}
        onSwitchBridgeSession={handleSwitchBridgeSession}
        onLaunchBridgeVersion={handleLaunchBridgeVersion}
        onSimulateCadToApp={handleSimulateCadToApp}
        onOpenPlansManager={() => setActiveModule('plans')}
        onOpenProjectManager={() => setProjectManagerOpen(true)}
        onQuickSaveProject={handleQuickSaveProject}
        onExportProjectJson={handleExportCurrentProjectJson}
        onCreateNewProject={() => { setProjectManagerFocusNew(true); setProjectManagerOpen(true); }}
        openIssuesCount={openIssues.length}
        criticalIssuesCount={criticalCount}
        onToggleValidation={() => setValidationOpen((v) => !v)}
        onToggleHelp={() => setHelpOpen((v) => !v)}
        onOpenCommandPalette={() => setCommandPaletteOpen((v) => !v)}
        lang={ui.language}
        onChangeLang={(language) => setUi((u) => ({ ...u, language }))}
        themeId={themeId}
        onSelectTheme={setThemeId}
        leftOpen={ui.leftDrawerOpen}
        onToggleLeft={() => setUi((u) => ({ ...u, leftDrawerOpen: !u.leftDrawerOpen }))}
        rightOpen={ui.rightDrawerOpen}
        onToggleRight={() => setUi((u) => ({ ...u, rightDrawerOpen: !u.rightDrawerOpen }))}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        mouseMoveEnabled={ui.mouseMoveEnabled}
        onChangeMouseMoveEnabled={(enabled) => setUi((u) => ({ ...u, mouseMoveEnabled: enabled }))}
        snapEnabled={ui.snap.enabled}
        onChangeSnapEnabled={(enabled) => setUi((u) => ({ ...u, snap: { ...u.snap, enabled } }))}
        domainFilter={domainFilter}
        badgeTierFilter={badgeTierFilter}
        selectedZoneCode={selectedZone?.code}
        selectedZoneCount={selectedZones.length}
        selectedAirsideCount={selectedAirsideCount}
        selectedLandsideCount={selectedLandsideCount}
        onToggleDomainFilter={handleToggleDomainFilter}
        onSetDomainFilter={applyDomainFilter}
        onSetBadgeTierFilter={handleSetBadgeTierFilter}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <ModuleIconRail
          activeModule={activeModule}
          onSelectModule={handleSelectModule}
          expanded={ui.railExpanded}
          onToggleExpand={() => setUi((u) => ({ ...u, railExpanded: !u.railExpanded }))}
          lang={ui.language}
        />

        {ui.leftDrawerOpen && showCanvas && (
          <LeftContextDrawer
            project={project}
            activeModule={activeModule}
            activeLevelId={activeLevelId}
            activeScenarioId={activeScenarioId}
            visibility={visibility}
            onToggleVisibility={(k) => setVisibility((v) => ({ ...v, [k]: !v[k] }))}
            onApplyPreset={(pid) => {
              const p = project.layerPresets.find((x) => x.id === pid);
              if (p) { setVisibility({ ...p.visibility }); setSymbology(p.symbology); }
            }}
            symbology={symbology}
            onChangeSymbology={setSymbology}
            selectedTargets={selectedTargets}
            onSelect={(t, add) => handleSelectTarget(t, add)}
            onJumpToLevel={setActiveLevelId}
            onOpenDxfWizard={() => setDxfWizardOpen(true)}
            onMergeSelectedZones={handleMergeSelectedZones}
            onSplitSelectedZone={handleSplitSelectedZone}
            onRunAutoClassify={handleRunAutoClassify}
            onPickBhsCatalog={setPendingBhsType}
            pendingBhsType={pendingBhsType}
            onToggleFlowVisible={handleToggleFlowVisible}
            onDuplicateScenario={handleDuplicateScenario}
            onSelectScenario={handleSelectScenario}
            domainFilter={domainFilter}
            badgeTierFilter={badgeTierFilter}
            onToggleCadLayer={handleToggleCadLayer}
            onIsolateCadLayer={handleIsolateCadLayer}
            onShowAllCadLayers={handleShowAllCadLayers}
            isolatedCadLayerId={isolatedCadLayerId}
            cadLayerFocusNonce={cadLayerFocusNonce}
            lang={ui.language}
          />
        )}

        {/* Main Workspace Stage */}
        <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden relative">
          {activeModule === 'overview' && overviewMode === 'dashboard' && (
            <OverviewDashboard
              project={project}
              activeScenarioId={activeScenarioId}
              onNavigate={handleSelectModule}
              onSwitchToPlan={() => setOverviewMode('plan')}
              bridgeSnapshot={bridgeSnapshot}
              wsConnected={wsConnected}
              latencyMs={latencyMs}
              onRunSequence={handleRunBridgeSequence}
              onToggleAutoScan={handleToggleAutoScan}
              lang={ui.language}
            />
          )}

          {activeModule === 'overview' && overviewMode === 'plan' && (
            <div className="shrink-0 flex items-center justify-between border-b studio-border studio-surface-alt pr-3">
              <div className="flex-1 min-w-0">
                <OverviewStrip
                  project={project}
                  activeScenarioId={activeScenarioId}
                  onNavigate={handleSelectModule}
                  bridgeSnapshot={bridgeSnapshot}
                  lang={ui.language}
                />
              </div>
              <button
                type="button"
                onClick={() => setOverviewMode('dashboard')}
                className="kjl-glow-hover ml-2 px-2.5 py-1.5 rounded-lg border studio-border studio-surface text-[11px] font-semibold studio-ink hover:border-[var(--accent)] cursor-pointer whitespace-nowrap shrink-0"
              >
                {ui.language === 'fr' ? '← Tableau de bord' : '← Dashboard'}
              </button>
            </div>
          )}

          {showCanvas && !(activeModule === 'overview' && overviewMode === 'dashboard') && (
            <PlanCanvas
              project={project}
              activeModule={activeModule}
              activeLevelId={activeLevelId}
              activeScenarioId={activeScenarioId}
              visibility={visibility}
              symbology={symbology}
              onChangeSymbology={setSymbology}
              onToggleVisibility={(k) => setVisibility((v) => ({ ...v, [k]: !v[k] }))}
              onApplyPreset={(pid) => {
                const p = project.layerPresets.find((x) => x.id === pid);
                if (p) { setVisibility({ ...p.visibility }); setSymbology(p.symbology); }
              }}
              selectedTargets={selectedTargets}
              onSelect={handleSelectTarget}
              onSelectMany={handleSelectManyTargets}
              mouseMoveEnabled={ui.mouseMoveEnabled}
              onCreateOpening={handleCreateOpening}
              onUpdateOpening={handleUpdateOpening}
              onResizeOpening={handleResizeOpening}
              onMoveOpening={handleMoveOpening}
              onDuplicateOpening={handleDuplicateOpening}
              onDeleteOpening={handleDeleteOpening}
              onRegisterDetectedOpenings={handleRegisterDetectedOpenings}
              snapSettings={ui.snap}
              onChangeSnapSettings={(next) => setUi((u) => ({ ...u, snap: next }))}
              onJumpToLevel={setActiveLevelId}
              pendingBhsType={pendingBhsType}
              onPlaceNode={handlePlaceNode}
              onConnectNodes={handleConnectNodes}
              onPlaceBhsEquipment={handlePlaceBhsEquipment}
              onCreateDrawnZone={handleCreateDrawnZone}
              onCreateVerticalNode={handleCreateVerticalNode}
              onCreateFlowLine={handleCreateFlowLine}
              onDeployFlowTemplate={handleDeployFlowTemplate}
              focusPointTrigger={focusPointTrigger}
              svgRefExternal={svgRef}
              lang={ui.language}
              theme={ui.theme}
              isPlaying={isPlaying}
              onTogglePlay={() => setIsPlaying((v) => !v)}
              onStopAnim={() => setIsPlaying(false)}
              animSpeed={animSpeed}
              onChangeAnimSpeed={setAnimSpeed}
              paxSpeed={paxSpeed}
              onChangePaxSpeed={setPaxSpeed}
              baggageSpeed={baggageSpeed}
              onChangeBaggageSpeed={setBaggageSpeed}
              vehicleSpeed={vehicleSpeed}
              onChangeVehicleSpeed={setVehicleSpeed}
              pmrSpeed={pmrSpeed}
              onChangePmrSpeed={setPmrSpeed}
              splitZoneTrigger={splitZoneTrigger}
              onCompleteSplitZonePolyline={applyPolylineSplit}
              canUndo={undoStack.length > 0}
              canRedo={redoStack.length > 0}
              onUndo={handleUndo}
              onRedo={handleRedo}
              progressiveReveal={progressiveReveal}
              onToggleProgressiveReveal={() => setProgressiveReveal((v) => !v)}
              densityFactor={densityFactor}
              onChangeDensity={setDensityFactor}
              showTimelineBar={showTimeline}
              domainFilter={domainFilter}
              measureToggleNonce={measureToggleNonce}
              badgeTierFilter={badgeTierFilter}
              showSelectedZoneRestrictions={showZoneRestrictions}
              onMoveZone={handleMoveZone}
              onMoveNode={handleMoveNode}
              onReplaceZoneGeometry={handleReplaceZoneGeometry}
              onMoveFlowLinePoint={handleMoveFlowLinePoint}
              onRemoveFlowLinePoint={handleRemoveFlowLinePoint}
            />
          )}

          {activeModule === 'plans' && (
            <PlansManagerView
              project={project}
              activeLevelId={activeLevelId}
              onSelectLevel={(id) => { setActiveLevelId(id); setActiveModule('overview'); }}
              onAddLevel={(lv) => { commitProject((p) => ({ ...p, levels: [...p.levels, lv] })); setActiveLevelId(lv.id); showToast(`Niveau ${lv.code} créé.`, 'success'); }}
              onUpdateLevel={(id, patch) => commitProject((p) => ({ ...p, levels: p.levels.map((l) => (l.id === id ? { ...l, ...patch } : l)) }))}
              onDeleteLevel={(id) => commitProject((p) => ({ ...p, levels: p.levels.filter((l) => l.id !== id) }))}
              onImportDrawing={() => setImportDrawingOpen(true)}
              bridgeConnected={bridgeConnected}
              onBridgeStatusChange={setBridgeConnected}
              bridgeSnapshot={bridgeSnapshot}
              wsConnected={wsConnected}
              latencyMs={latencyMs}
              scanning={scanningBridge}
              launchingId={launchingVersionId}
              onScanBridge={handleScanBridge}
              onRunSequence={handleRunBridgeSequence}
              onToggleAutoScan={handleToggleAutoScan}
              onToggleSimulation={handleToggleBridgeSim}
              onSwitchSession={handleSwitchBridgeSession}
              onFocusSession={handleFocusBridgeSession}
              onLaunchVersion={handleLaunchBridgeVersion}
              onSimulateCadToApp={handleSimulateCadToApp}
              onApplyIncrementalDiff={handleApplyIncrementalDiff}
              lang={ui.language}
            />
          )}

          {activeModule === 'scenarios' && (
            <ScenariosView
              project={project}
              activeScenarioId={activeScenarioId}
              onSelectScenario={handleSelectScenario}
              onDuplicate={handleDuplicateScenario}
              onAddOverride={(scnId, ov: ScenarioOverride) => commitProject((p) => ({ ...p, scenarios: p.scenarios.map((s) => (s.id === scnId && !s.isReferenceLocked ? { ...s, overrides: [...s.overrides, ov], updatedAt: new Date().toISOString() } : s)) }))}
              onRemoveOverride={(scnId, ovId) => commitProject((p) => ({ ...p, scenarios: p.scenarios.map((s) => (s.id === scnId && !s.isReferenceLocked ? { ...s, overrides: s.overrides.filter((o) => o.id !== ovId) } : s)) }))}
              onArchiveScenario={(scnId) => commitProject((p) => ({ ...p, scenarios: p.scenarios.map((s) => (s.id === scnId ? { ...s, isArchived: true } : s)) }))}
              lang={ui.language}
            />
          )}

          {activeModule === 'analytics' && (
            <AnalyticsView project={project} activeScenarioId={activeScenarioId} lang={ui.language} />
          )}

          {activeModule === 'construction' && (
            <ConstructionView
              project={project}
              onUpdateProgress={handleUpdateProgress}
              onOpenZoneOnPlan={(zid, lvid) => {
                setActiveLevelId(lvid);
                setActiveModule('overview');
                setSymbology('CONSTRUCTION_STATUS');
                setVisibility({ ...DEFAULT_VISIBILITY, functionalZoning: false, constructionZones: true, areaLabels: true, landside: false, airside: false, paxDeparture: false, paxArrival: false, paxTransfer: false, bhs: false, vehicles: false, equipment: false });
                setSelectedTargets([{ kind: 'ZONE', id: zid }]);
                setUi((u) => ({ ...u, rightDrawerOpen: true }));
              }}
              lang={ui.language}
            />
          )}

          {activeModule === 'reports' && (
            <ReportsView project={project} activeLevelId={activeLevelId} activeScenarioId={activeScenarioId} svgRef={svgRef} lang={ui.language} onRegisterOpenings={handleRegisterDetectedOpenings} />
          )}

          {activeModule === 'settings' && (
            <SettingsView
              project={project}
              onUpdateFlowColors={(patch: Partial<FlowColorPalette>) => commitProject((p) => ({ ...p, graphicStyle: { ...p.graphicStyle, flowColors: { ...p.graphicStyle.flowColors, ...patch } } }))}
              onAddCategory={(cat: Category) => commitProject((p) => ({ ...p, categories: [...p.categories, cat] }))}
              onAddLot={(lot: Lot) => commitProject((p) => ({ ...p, lots: [...p.lots, lot] }))}
              onToggleSeparationRule={(rid) => commitProject((p) => ({ ...p, separationRules: p.separationRules.map((r) => (r.id === rid ? { ...r, enabled: !r.enabled } : r)) }))}
              snap={ui.snap}
              onChangeSnap={(next) => setUi((u) => ({ ...u, snap: next }))}
              onResetDemo={handleResetDemo}
              lang={ui.language}
            />
          )}

        </main>

        {ui.rightDrawerOpen && showCanvas && (
          <RightInspectorDrawer
            project={project}
            selectedTargets={selectedTargets}
            onClose={() => setUi((u) => ({ ...u, rightDrawerOpen: false }))}
            onUpdateZone={handleUpdateZone}
            onBulkUpdateZones={handleBulkUpdateZones}
            onMergeZones={handleMergeZones}
            onSplitZone={handleSplitZone}
            onAutoNameZones={handleAutoNameZones}
            onOpenZoneAudit={() => setZoneAuditOpen(true)}
            onDeleteZone={handleDeleteZone}
            onDeleteZones={handleDeleteZones}
            onUpdateProgress={handleUpdateProgress}
            onUpdateNode={handleUpdateNode}
            onUpdateSegment={handleUpdateSegment}
            onUpdateEquipment={handleUpdateEquipment}
            onDeleteEquipment={handleDeleteEquipment}
            onUpdateFlowLine={handleUpdateFlowLine}
            onUpdateOpening={handleUpdateOpening}
            onDeleteOpening={handleDeleteOpening}
            onDeleteFlowLine={handleDeleteFlowLine}
            onJumpToLevel={setActiveLevelId}
            domainFilter={domainFilter}
            onSetDomainFilter={applyDomainFilter}
            showZoneRestrictions={showZoneRestrictions}
            onToggleZoneRestrictions={handleToggleZoneRestrictions}
            lang={ui.language}
          />
        )}
      </div>

      <ValidationDrawer
        open={validationOpen}
        onClose={() => setValidationOpen(false)}
        issues={project.validationIssues}
        onLocate={handleLocateIssue}
        onUpdateStatus={handleUpdateIssueStatus}
        lang={ui.language}
      />

      <ZoneAuditModal
        open={zoneAuditOpen}
        onClose={() => setZoneAuditOpen(false)}
        project={project}
        activeLevelId={activeLevelId}
        lang={ui.language}
        onSelectZones={(ids) => {
          setSelectedTargets(ids.map((id, i) => ({ kind: 'ZONE', id, multi: i > 0 })));
          setUi((u) => ({ ...u, rightDrawerOpen: true }));
        }}
        onDeleteZones={handleDeleteZones}
        onAutoNameZones={handleAutoNameZones}
        onFixSlivers={handleFixSlivers}
      />

      <ProjectManagerModal
        open={projectManagerOpen}
        focusNewSection={projectManagerFocusNew}
        onClose={() => { setProjectManagerOpen(false); setProjectManagerFocusNew(false); }}
        lang={ui.language}
        project={project}
        bridgeConnected={bridgeConnected}
        simulationMode={Boolean(bridgeSnapshot?.simulationMode)}
        onToggleSimulation={handleToggleBridgeSim}
        onCreateNew={handleCreateNewProject}
        onOpenProject={handleOpenManagedProject}
        onSaveToLibrary={handleSaveProjectToLibrary}
      />

      <ImportDrawingModal
        open={importDrawingOpen}
        onClose={() => setImportDrawingOpen(false)}
        lang={ui.language}
        bridgePort={
          bridgeSnapshot?.sessions.find((s) => s.id === bridgeSnapshot.activeSessionId)?.port ??
          bridgeSnapshot?.sessions[0]?.port
        }
        simulationMode={Boolean(bridgeSnapshot?.simulationMode)}
        bridgeConnected={bridgeConnected}
        onReady={handleDrawingReady}
      />

      <DxfImportWizardModal
        open={dxfWizardOpen}
        onClose={() => {
          setDxfWizardOpen(false);
          setDxfPrefill(null);
        }}
        levels={project.levels}
        categories={project.categories}
        activeLevelId={activeLevelId}
        lang={ui.language}
        onCompleteImport={handleCompleteDxfImport}
        onImportProjectJson={handleImportProjectJson}
        prefilledFile={dxfPrefill}
      />
      <HelpCenter
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        activeModule={activeModule}
        onStartTour={() => setTourOpen(true)}
        lang={ui.language}
      />

      <GuidedTour
        open={tourOpen}
        onClose={() => setTourOpen(false)}
        onNavigate={handleSelectModule}
        lang={ui.language}
      />

      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        lang={ui.language}
        project={project}
        activeLevelId={activeLevelId}
        activeScenarioId={activeScenarioId}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        onSelectModule={handleSelectModule}
        onSelectLevel={(id) => { setActiveLevelId(id); setSelectedTargets([]); }}
        onSelectScenario={handleSelectScenario}
        onSelectSymbology={(mode) => {
          setSymbology(mode);
          if (activeModule === 'overview') setOverviewMode('plan');
        }}
        onJumpToZone={(zoneId, levelId) => {
          setActiveLevelId(levelId);
          setSelectedTargets([{ kind: 'ZONE', id: zoneId }]);
          setActiveModule('zoning');
          const z = project.zones.find((x) => x.id === zoneId);
          const g = z ? project.geometries.find((geo) => geo.id === z.geometryRefs[0]) : undefined;
          if (g) setFocusPointTrigger({ point: g.centroid, nonce: Date.now() });
        }}
        onJumpToOpening={(openingId, levelId) => {
          setActiveLevelId(levelId);
          setSelectedTargets([{ kind: 'OPENING', id: openingId }]);
          setActiveModule('zoning');
          const op = (project.openings ?? []).find((x) => x.id === openingId);
          if (op) setFocusPointTrigger({ point: op.position, nonce: Date.now() });
        }}
        onExportDxfLevel={() => {
          exportProjectDxf(project, { levelId: activeLevelId, scenarioLabel: activeScenario.code });
          showToast('Export DXF AutoCAD (niveau actif) généré.', 'success');
        }}
        onExportDxfAll={() => {
          exportProjectDxf(project, { levelId: 'ALL', scenarioLabel: activeScenario.code });
          showToast('Export DXF AutoCAD (tous niveaux) généré.', 'success');
        }}
        onExportSurfacesXlsx={() => {
          exportSurfacesAndOpeningsXlsx(project);
          showToast('Export Excel Surfaces & Ouvertures généré.', 'success');
        }}
        onExportFullXlsx={() => {
          exportProjectXlsx(project, activeScenarioId);
          showToast('Export Excel complet (10 onglets) généré.', 'success');
        }}
        onPrintDossier={() => printCommitteeDossier(project, activeLevelId, activeScenarioId, svgRef.current)}
        onUndo={handleUndo}
        onRedo={handleRedo}
      />

      <ToastStack />
    </div>
  );
}
