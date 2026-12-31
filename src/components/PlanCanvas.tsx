import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Accessibility,
  ArrowUpDown,
  Check,
  ChevronDown,
  Crosshair,
  DoorOpen,
  FastForward,
  GitCommitHorizontal,
  Grid,
  Hand,
  Layers,
  Magnet,
  Maximize2,
  MousePointer2,
  Pause,
  Pencil,
  PenTool,
  Pentagon,
  Play,
  PlusCircle,
  RectangleHorizontal,
  Redo2,
  RotateCcw,
  Ruler,
  Scissors,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  SquareDashed,
  Table2,
  Tag,
  Undo2,
  Waypoints,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { splitZoneWithPolyline } from '../engines/zoneAuditEngine';
import { BHS_EQUIPMENT_CATALOG } from '../schema/catalogs';
import {
  bboxIsSubPixel,
  bboxVisibleInView,
  blockMarkerSizeWorld,
  buildSpatialGeomIndex,
  cadStrokeWidthWorld,
  parseDashPattern,
  querySpatialGeomIndex,
  readableCadStrokeColor,
  strokeWorldForPx,
  visibleRectForViewBox,
} from '../engines/renderStrokeEngine';
import type {
  AccessRestriction,
  AirportProject,
  AppLanguage,
  BhsEquipmentType,
  CadVertex,
  CirculationNode,
  DrawnFlowLine,
  EntityGeometry,
  LayerVisibilityState,
  ModuleId,
  NodeType,
  Point2D,
  RawGeometry,
  ThemeMode,
  VerticalElementCategory,
  Opening,
  Zone,
} from '../schema/types';
import { buildRouteGeometry, getSegmentPolyline } from '../engines/circulationEngine';
import { computeParticlesAtTime, type AnimatedTrack } from '../engines/animationEngine';
import { contourToSvgPath, mergeBBoxes, pointInRawGeometry, wcsBBoxToSvgViewBox } from '../engines/geometryEngine';
import {
  buildEditedRawGeometry,
  getEditableZoneContour,
  insertVertexOnEdge,
  moveVertex,
  removeVertex,
  vertexHandleHalfSize,
  type EditableZoneContour,
} from '../engines/zoneEditor';
import { analyzeTopoCoverage, closestPointOnSegment } from '../engines/topoTwinEngine';
import {
  OPENING_KIND_META,
  PMR_MIN_CLEAR_WIDTH_M,
  clampOpeningWidth,
  detectOpenings,
  openingCandidateMatchesStored,
  snapOpeningToAnyBoundaryOrContour,
  snapOpeningToSharedBoundary,
  type ManualOpeningInput,
  type SnappedOpeningCandidate,
} from '../engines/openingEngine';
import { analyzePmrGraph, findPmrPath, PMR_EXTERIOR } from '../engines/pmrGraphEngine';
import { evaluateHourlyPulse } from '../engines/pulseTimelineEngine';
import { PmrPathPanel } from './canvas/PmrPathPanel';
import { OpeningsManagerPanel, type OpeningPlacementPreset } from './canvas/OpeningsManagerPanel';
import { applyScenarioOverrides } from '../engines/scenarioEngine';
import { analyzePassengerFlows } from '../engines/passengerFlowEngine';
import { analyzeBhsSystem } from '../engines/bhsEngine';
import {
  DEFAULT_SNAP_SETTINGS,
  TERMINAL_FLOW_PRESETS,
  VERTICAL_ELEMENT_PRESETS,
  buildFlowSvgPath,
  computeMeasureMetrics,
  computeSnapPoint,
  polygonAreaAndPerimeter,
  snapToleranceMeters,
  type FlowProcessTemplate,
  type SnapResult,
  type SnapSettings,
} from '../engines/cadDrawingEngine';
import {
  getRequiredSecurityBadgeForZone,
  isAirsideZone,
  RESTRICTED_ACCESS_LEVELS,
  verifyAirsideZoneAccess,
  type SecurityBadgeTier,
} from '../engines/airsideSecurityEngine';
import {
  collectAllSelectableTargets,
  collectPickStackAtPoint,
  collectSelectionInWindow,
  cyclePickTarget,
  normalizeWindowRect,
  pickTargetKey,
  type WindowSelectMode,
} from '../engines/selectionPick';
import { FlowLineRenderer } from './canvas/FlowLineRenderer';
import { FlowProcessSidebar } from './canvas/FlowProcessSidebar';
import { VerticalCirculationTable } from './canvas/VerticalCirculationTable';
import { FlowSpeedPanel } from './canvas/FlowSpeedPanel';
import {
  DrawingStudioBar,
  type FlowLineDraftConfig,
  type VerticalDraftConfig,
  type ZoneDraftConfig,
} from './canvas/DrawingStudioBar';
import { ACCESS_LABELS } from '../i18n';

export type CanvasTool =
  | 'select'
  | 'window-select'
  | 'pan'
  | 'measure-dist'
  | 'measure-area'
  | 'add-node'
  | 'add-segment'
  | 'place-bhs'
  | 'draw-zone-rect'
  | 'draw-zone-poly'
  | 'draw-security-zone'
  | 'draw-flow-line'
  | 'place-vertical'
  | 'add-opening'
  | 'split-zone';
export type SymbologyMode = 'CATEGORY' | 'LOT' | 'DOMAIN' | 'ACCESS' | 'CONSTRUCTION_STATUS' | 'CONSTRUCTION_PROGRESS' | 'HEATMAP' | 'TOPO_COVERAGE' | 'COMPLIANCE';

export interface SelectionTarget {
  kind: 'ZONE' | 'NODE' | 'SEGMENT' | 'EQUIPMENT' | 'ISSUE' | 'FLOW_LINE' | 'GEOMETRY' | 'OPENING';
  id: string;
  multi?: boolean;
}

interface PlanCanvasProps {
  project: AirportProject;
  activeModule: ModuleId;
  activeLevelId: string;
  activeScenarioId: string;
  visibility: LayerVisibilityState;
  symbology: SymbologyMode;
  onChangeSymbology: (s: SymbologyMode) => void;
  onToggleVisibility: (k: keyof LayerVisibilityState) => void;
  onApplyPreset: (presetId: string) => void;
  selectedTargets: SelectionTarget[];
  onSelect: (target: SelectionTarget | null, additive?: boolean) => void;
  /** Sélection multiple (fenêtre de sélection, Ctrl+A). Fallback : premier élément via onSelect. */
  onSelectMany?: (targets: SelectionTarget[]) => void;
  onJumpToLevel: (levelId: string) => void;
  pendingBhsType: BhsEquipmentType | null;
  onPlaceNode: (pos: Point2D) => void;
  onConnectNodes: (fromId: string, toId: string) => void;
  onPlaceBhsEquipment: (type: BhsEquipmentType, pos: Point2D) => void;
  onCreateDrawnZone: (input: {
    vertices: Point2D[];
    code: string;
    name: string;
    categoryId: string;
    accessRestriction: AccessRestriction;
    colorOverride?: string;
  }) => void;
  onCreateVerticalNode: (input: {
    pos: Point2D;
    verticalCategory: VerticalElementCategory;
    type: NodeType;
    code: string;
    flowDirectionLabel: 'Up' | 'Down' | 'Up/Down';
    targetLevelId?: string;
    functionDesc: string;
  }) => void;
  onCreateFlowLine: (line: DrawnFlowLine) => void;
  onDeployFlowTemplate: (tpl: FlowProcessTemplate, centerWcs: Point2D) => void;
  focusPointTrigger?: { point: Point2D; nonce: number } | null;
  svgRefExternal?: React.RefObject<SVGSVGElement | null>;
  lang: AppLanguage;
  theme: ThemeMode;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onStopAnim: () => void;
  animSpeed: number;
  onChangeAnimSpeed: (s: number) => void;
  paxSpeed?: number;
  onChangePaxSpeed?: (s: number) => void;
  baggageSpeed?: number;
  onChangeBaggageSpeed?: (s: number) => void;
  vehicleSpeed?: number;
  onChangeVehicleSpeed?: (s: number) => void;
  pmrSpeed?: number;
  onChangePmrSpeed?: (s: number) => void;
  splitZoneTrigger?: { zoneId: string; nonce: number } | null;
  onCompleteSplitZonePolyline?: (zoneId: string, points: Point2D[]) => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  progressiveReveal: boolean;
  onToggleProgressiveReveal: () => void;
  densityFactor: number;
  onChangeDensity: (d: number) => void;
  timelineMaxSec?: number;
  showTimelineBar: boolean;
  domainFilter?: 'ALL' | 'AIRSIDE' | 'LANDSIDE';
  badgeTierFilter?: 'ALL' | SecurityBadgeTier;
  showSelectedZoneRestrictions?: boolean;
  /** TopoTwin : création manuelle d'une ouverture au clic ou via le gestionnaire des baies. */
  onCreateOpening?: (input: ManualOpeningInput) => void;
  /** TopoTwin : mise à jour des attributs d'une ouverture (nom, type, sens, état, badge, largeur). */
  onUpdateOpening?: (openingId: string, patch: Partial<Opening>) => void;
  /** TopoTwin : redimensionnement rapide (agrandir / diminuer) d'une ouverture. */
  onResizeOpening?: (openingId: string, widthM: number) => void;
  /** TopoTwin : déplacement d'une ouverture enregistré (aimanté à la frontière partagée). */
  onMoveOpening?: (openingId: string, position: Point2D, angleRad: number) => void;
  /** TopoTwin : duplication d'une ouverture le long de la même paroi. */
  onDuplicateOpening?: (openingId: string) => void;
  /** TopoTwin : suppression d'une ouverture (annulable Ctrl+Z). */
  onDeleteOpening?: (openingId: string) => void;
  /** TopoTwin : enregistrement en lot des ouvertures détectées (blocs AutoCAD / croisements). */
  onRegisterDetectedOpenings?: () => void;
  onMoveZone?: (zoneId: string, dx: number, dy: number) => void;
  onMoveNode?: (nodeId: string, pos: Point2D) => void;
  /** Case « Déplacer zones » (barre supérieure) : false = positions verrouillées, le glisser ne déplace plus rien. */
  mouseMoveEnabled?: boolean;
  /** Configuration d'accrochage CAD pilotée par le parent (préférence persistée, onglet Paramètres) ; repli local si absente. */
  snapSettings?: SnapSettings;
  onChangeSnapSettings?: (next: SnapSettings) => void;
  /** Édition directe de sommets (double-clic) : remplace la géométrie d'une zone au relâchement. */
  onReplaceZoneGeometry?: (zoneId: string, geometryId: string, rawGeometry: RawGeometry) => void;
  /** Édition de sommets d'une ligne de flux : déplace/supprime un point au relâchement / Alt+clic. */
  onMoveFlowLinePoint?: (lineId: string, index: number, pos: Point2D) => void;
  onRemoveFlowLinePoint?: (lineId: string, index: number) => void;
  /** Incrémenté par le raccourci D : bascule l'outil de mesure libre. */
  measureToggleNonce?: number;
}

interface ViewBox { x: number; y: number; w: number; h: number; }

/** Glisser d'un sommet en mode édition (zone ou ligne de flux) : aperçu via baseVertices + delta. */
interface VertexDragState {
  target: 'ZONE' | 'FLOW_LINE';
  id: string;
  index: number;
  baseVertices: CadVertex[];
  origin: Point2D;
  dx: number;
  dy: number;
  /** Zone en cours d'édition : sa géométrie est exclue des candidats d'accrochage (pas d'auto-attraction). */
  excludeGeometryId?: string;
}

function progressColor(pct: number): string {
  if (pct <= 0) return '#94A3B8';
  if (pct < 30) return '#F59E0B';
  if (pct < 65) return '#0EA5E9';
  if (pct < 100) return '#6366F1';
  return '#10B981';
}

function heatColor(pct: number | null): string {
  if (pct === null) return '#94A3B8';
  if (pct < 50) return '#10B981';
  if (pct < 75) return '#84CC16';
  if (pct < 95) return '#F59E0B';
  return '#EF4444';
}

function domainColor(domain: string): string {
  switch (domain) {
    case 'LANDSIDE_PUBLIC': return '#3B82F6';
    case 'AIRSIDE_CONTROLLED': return '#6366F1';
    case 'OPERATIONAL': return '#64748B';
    case 'BHS': return '#06B6D4';
    case 'EXTERNAL_VEHICLE': return '#F97316';
    default: return '#94A3B8';
  }
}

export function PlanCanvas({
  project, activeModule, activeLevelId, activeScenarioId,
  visibility, symbology, onChangeSymbology, onToggleVisibility, onApplyPreset,
  selectedTargets, onSelect, onSelectMany, onJumpToLevel, pendingBhsType,
  onPlaceNode, onConnectNodes, onPlaceBhsEquipment,
  onCreateDrawnZone, onCreateVerticalNode, onCreateFlowLine, onDeployFlowTemplate,
  focusPointTrigger, svgRefExternal, lang, theme,
  isPlaying, onTogglePlay, onStopAnim, animSpeed, onChangeAnimSpeed,
  paxSpeed = 1, onChangePaxSpeed, baggageSpeed = 1, onChangeBaggageSpeed,
  vehicleSpeed = 1, onChangeVehicleSpeed, pmrSpeed = 1, onChangePmrSpeed,
  splitZoneTrigger, onCompleteSplitZonePolyline,
  canUndo = false, canRedo = false, onUndo, onRedo,
  progressiveReveal, onToggleProgressiveReveal, densityFactor, onChangeDensity,
  timelineMaxSec = 60, showTimelineBar, domainFilter = 'ALL', badgeTierFilter = 'ALL', showSelectedZoneRestrictions = true,
  onMoveZone, onMoveNode, mouseMoveEnabled = true,
  onCreateOpening, onUpdateOpening, onResizeOpening, onMoveOpening, onDuplicateOpening, onDeleteOpening, onRegisterDetectedOpenings,
  snapSettings: snapSettingsProp, onChangeSnapSettings,
  onReplaceZoneGeometry, onMoveFlowLinePoint, onRemoveFlowLinePoint,
  measureToggleNonce = 0,
}: PlanCanvasProps) {
  const internalSvgRef = useRef<SVGSVGElement | null>(null);
  const svgRef = svgRefExternal ?? internalSvgRef;
  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const bgPathCacheRef = useRef<{ projectId: string; paths: Map<string, Path2D | null> }>({ projectId: '', paths: new Map() });
  const bgColorCacheRef = useRef<{ theme: string; colors: Map<string, string> }>({ theme: '', colors: new Map() });
  const bgQueryBufRef = useRef<number[]>([]);
  const [viewportPx, setViewportPx] = useState({ w: 0, h: 0 });

  // Taille écran du SVG (redessin du fond canvas au redimensionnement).
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      setViewportPx((prev) => (Math.abs(prev.w - r.width) < 1 && Math.abs(prev.h - r.height) < 1 ? prev : { w: r.width, h: r.height }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [svgRef]);
  const particleLayerRef = useRef<SVGGElement | null>(null);
  const phaseByKindRef = useRef<{ PASSENGER: number; BAGGAGE: number; VEHICLE: number; PMR: number }>({
    PASSENGER: 0,
    BAGGAGE: 0,
    VEHICLE: 0,
    PMR: 0,
  });
  const animSpeedRef = useRef(animSpeed);
  animSpeedRef.current = animSpeed;
  const paxSpeedRef = useRef(paxSpeed);
  paxSpeedRef.current = paxSpeed;
  const baggageSpeedRef = useRef(baggageSpeed);
  baggageSpeedRef.current = baggageSpeed;
  const vehicleSpeedRef = useRef(vehicleSpeed);
  vehicleSpeedRef.current = vehicleSpeed;
  const pmrSpeedRef = useRef(pmrSpeed);
  pmrSpeedRef.current = pmrSpeed;
  const [speedPanelOpen, setSpeedPanelOpen] = useState(false);
  const [tool, setTool] = useState<CanvasTool>('select');
  const [splitZoneId, setSplitZoneId] = useState<string | null>(null);
  const [splitPts, setSplitPts] = useState<Point2D[]>([]);
  const [splitRedoPts, setSplitRedoPts] = useState<Point2D[]>([]);
  useEffect(() => {
    if (!splitZoneTrigger) return;
    setSplitZoneId(splitZoneTrigger.zoneId);
    setSplitPts([]);
    setSplitRedoPts([]);
    setTool('split-zone');
  }, [splitZoneTrigger]);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const presetsRef = useRef<HTMLDivElement | null>(null);
  // Fermeture du menu « Vues » au clic extérieur / Échap (le panneau est
  // épinglé hors du conteneur scrollable du dock : plus de clipping).
  useEffect(() => {
    if (!presetsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (presetsRef.current && !presetsRef.current.contains(e.target as Node)) setPresetsOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setPresetsOpen(false); };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [presetsOpen]);
  const [processPanelOpen, setProcessPanelOpen] = useState(false);
  const [verticalTableOpen, setVerticalTableOpen] = useState(false);
  const [connectStartNodeId, setConnectStartNodeId] = useState<string | null>(null);
  const [measurePts, setMeasurePts] = useState<Point2D[]>([]);
  const [measureClosed, setMeasureClosed] = useState(false);
  const [snapPopoverOpen, setSnapPopoverOpen] = useState(false);
  const snapPopoverRef = useRef<HTMLDivElement | null>(null);
  const [cursorWcs, setCursorWcs] = useState<Point2D | null>(null);
  const prevMeasureNonceRef = useRef(measureToggleNonce);

  useEffect(() => {
    if (prevMeasureNonceRef.current === measureToggleNonce) return;
    prevMeasureNonceRef.current = measureToggleNonce;
    setTool((prev) => {
      if (prev === 'measure-dist' || prev === 'measure-area') {
        setMeasurePts([]);
        setMeasureClosed(false);
        return 'select';
      }
      setMeasurePts([]);
      setMeasureClosed(false);
      setDraftPts([]);
      setRectStart(null);
      return 'measure-dist';
    });
  }, [measureToggleNonce]);

  useEffect(() => {
    if (!snapPopoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (snapPopoverRef.current && !snapPopoverRef.current.contains(e.target as Node)) setSnapPopoverOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setSnapPopoverOpen(false); };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [snapPopoverOpen]);
  const [hoverZone, setHoverZone] = useState<Zone | null>(null);
  const [timelineSec, setTimelineSec] = useState(0);
  const animTimeRef = useRef(0);
  const [dragEntity, setDragEntity] = useState<{
    kind: 'ZONE' | 'NODE';
    id: string;
    startWcs: Point2D;
    originWcs: Point2D;
    dx: number;
    dy: number;
  } | null>(null);
  const dragEntityMovedRef = useRef(false);

  // Drag-and-drop d'une ouverture (porte/sas) aimanté à sa frontière partagée.
  const [openingDrag, setOpeningDrag] = useState<{
    id: string;
    position: Point2D;
    angleRad: number;
  } | null>(null);
  const openingDragMovedRef = useRef(false);

  // Poignées de redimensionnement direct (agrandir / diminuer une baie sur le plan).
  const [openingResizeDrag, setOpeningResizeDrag] = useState<{
    id: string;
    widthM: number;
  } | null>(null);
  const openingResizeMovedRef = useRef(false);

  // Fenêtre dédiée « Baies & Ouvertures » (ajout, déplacement, redimensionnement, suppression).
  const [openingsPanelOpen, setOpeningsPanelOpen] = useState(false);
  const [showOpeningsAllModes, setShowOpeningsAllModes] = useState(true);
  const [openingPlacementPreset, setOpeningPlacementPreset] = useState<OpeningPlacementPreset>({
    kind: 'DOOR',
    widthMeters: 1.2,
    direction: 'BIDIRECTIONAL',
    state: 'OPEN',
  });
  const [openingHoverPreview, setOpeningHoverPreview] = useState<SnappedOpeningCandidate | null>(null);
  useEffect(() => {
    if (tool !== 'add-opening') setOpeningHoverPreview(null);
  }, [tool]);

  // Parcours PMR / évacuation interactif sur le plan (+ simulation fermetures & déviations).
  const [pmrPanelOpen, setPmrPanelOpen] = useState(false);
  const [pmrFromZoneId, setPmrFromZoneId] = useState('');
  const [pmrToZoneId, setPmrToZoneId] = useState<string>(PMR_EXTERIOR);
  const [pmrMinWidthM, setPmrMinWidthM] = useState(0.9);
  const [pmrPickTarget, setPmrPickTarget] = useState<'from' | 'to' | null>(null);
  const [pmrBlockedZoneIds, setPmrBlockedZoneIds] = useState<string[]>([]);
  const [pmrBlockedOpeningIds, setPmrBlockedOpeningIds] = useState<string[]>([]);
  const pmrNominalResult = useMemo(() => {
    if (!pmrPanelOpen || !pmrFromZoneId || !pmrToZoneId) return null;
    return findPmrPath(project, pmrFromZoneId, pmrToZoneId, { minWidthM: pmrMinWidthM });
  }, [pmrPanelOpen, project, pmrFromZoneId, pmrToZoneId, pmrMinWidthM]);
  const pmrPathResult = useMemo(() => {
    if (!pmrPanelOpen || !pmrFromZoneId || !pmrToZoneId) return null;
    return findPmrPath(project, pmrFromZoneId, pmrToZoneId, {
      minWidthM: pmrMinWidthM,
      blockedZoneIds: pmrBlockedZoneIds,
      blockedOpeningIds: pmrBlockedOpeningIds,
    });
  }, [pmrPanelOpen, project, pmrFromZoneId, pmrToZoneId, pmrMinWidthM, pmrBlockedZoneIds, pmrBlockedOpeningIds]);

  // Cartographie conformité PMR & Sûreté Airside.
  const complianceSummary = useMemo(() => {
    if (symbology !== 'COMPLIANCE') return null;
    const pmr = analyzePmrGraph(project, { minWidthM: pmrMinWidthM });
    const unreachable = new Set(pmr.unreachableZones.map((z) => z.id));
    const noEgress = new Set(pmr.noPmrEgressZones.map((z) => z.id));
    const statusByZone = new Map<string, 'OK' | 'WARN' | 'CRIT'>();
    let ok = 0;
    let warn = 0;
    let crit = 0;
    for (const z of project.zones) {
      let s: 'OK' | 'WARN' | 'CRIT' = 'OK';
      if (RESTRICTED_ACCESS_LEVELS.has(z.accessRestriction)) {
        const chk = verifyAirsideZoneAccess(z, project);
        if (chk.status === 'CRITICAL') s = 'CRIT';
        else if (chk.status === 'WARNING') s = 'WARN';
      }
      if ((project.openings ?? []).length > 0) {
        if (noEgress.has(z.id) && s !== 'CRIT') s = 'CRIT';
        else if (unreachable.has(z.id) && s === 'OK') s = 'WARN';
      }
      statusByZone.set(z.id, s);
      if (s === 'CRIT') crit += 1;
      else if (s === 'WARN') warn += 1;
      else ok += 1;
    }
    return { statusByZone, ok, warn, crit, narrowCount: pmr.narrowPmrOpenings.length };
  }, [symbology, project, pmrMinWidthM]);

  // Pulse horaire 24h (demande dynamique par tranche horaire).
  const [pulseEnabled, setPulseEnabled] = useState(false);
  const [pulseHour, setPulseHour] = useState(8.5);
  const pulseState = useMemo(() => evaluateHourlyPulse(pulseHour), [pulseHour]);
  const pulseEnabledRef = useRef(pulseEnabled);
  pulseEnabledRef.current = pulseEnabled;
  const pulseStateRef = useRef(pulseState);
  pulseStateRef.current = pulseState;

  // Cyclage de sélection (Tab) : pile des objets superposés au dernier point
  // cliqué/survolé, du premier plan vers l'arrière-plan (voir selectionPick).
  const [pickStack, setPickStack] = useState<{
    point: Point2D;
    toleranceMeters: number;
    candidates: SelectionTarget[];
    index: number;
  } | null>(null);
  const pickStackRef = useRef(pickStack);
  pickStackRef.current = pickStack;
  const cursorWcsRef = useRef<Point2D | null>(null);
  cursorWcsRef.current = cursorWcs;
  const cycleSelectionRef = useRef<(direction: 1 | -1) => boolean>(() => false);

  // Sélection par fenêtre (AutoCAD) : glisser en cours (rectangle + mode),
  // amorcée depuis le fond en mode Sélection ou partout en mode Fenêtre.
  const [windowSelect, setWindowSelect] = useState<{
    start: Point2D;
    current: Point2D;
    mode: WindowSelectMode;
  } | null>(null);
  const windowDragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startWcs: Point2D;
    currentWcs: Point2D;
    activated: boolean;
  } | null>(null);
  const selectAllRef = useRef<() => boolean>(() => false);

  // Édition directe CAD (double-clic) : zone/ligne en mode édition de sommets.
  const [editingZoneId, setEditingZoneId] = useState<string | null>(null);
  const [editingFlowLineId, setEditingFlowLineId] = useState<string | null>(null);
  const [vertexDrag, setVertexDrag] = useState<VertexDragState | null>(null);
  const vertexDragRef = useRef<VertexDragState | null>(null);
  const [editUnsupportedMsg, setEditUnsupportedMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!editUnsupportedMsg) return;
    const t = window.setTimeout(() => setEditUnsupportedMsg(null), 4200);
    return () => window.clearTimeout(t);
  }, [editUnsupportedMsg]);

  // La pile n'a de sens que pour le niveau/projet/outils courants.
  useEffect(() => {
    setPickStack(null); setWindowSelect(null); windowDragRef.current = null;
    setEditingZoneId(null); setEditingFlowLineId(null); setVertexDrag(null); vertexDragRef.current = null;
  }, [activeLevelId, project.id]);
  useEffect(() => {
    if (tool !== 'select') {
      setPickStack(null);
      setEditingZoneId(null); setEditingFlowLineId(null); setVertexDrag(null); vertexDragRef.current = null;
    }
  }, [tool]);
  useEffect(() => { if (tool !== 'select' && tool !== 'window-select') setWindowSelect(null); }, [tool]);

  // CAD snapping : configuration pilotée par le parent (préférence UI
  // persistée — case barre supérieure, barre de dessin, onglet
  // Paramètres & Normes). Repli en état local si la prop est absente.
  const [localSnapSettings, setLocalSnapSettings] = useState<SnapSettings>(DEFAULT_SNAP_SETTINGS);
  const snapSettings: SnapSettings = snapSettingsProp ?? localSnapSettings;
  const setSnapSettings = useCallback((next: SnapSettings) => {
    if (onChangeSnapSettings) onChangeSnapSettings(next);
    else setLocalSnapSettings(next);
  }, [onChangeSnapSettings]);
  const snapSettingsRef = useRef(snapSettings);
  snapSettingsRef.current = snapSettings;
  const setSnapSettingsRef = useRef(setSnapSettings);
  setSnapSettingsRef.current = setSnapSettings;
  const [snapState, setSnapState] = useState<SnapResult>({ point: { x: 0, y: 0 }, kind: 'NONE' });
  const [draftPts, setDraftPts] = useState<Point2D[]>([]);
  const [rectStart, setRectStart] = useState<Point2D | null>(null);
  const rectDraggingRef = useRef(false);

  const [zoneDraft, setZoneDraft] = useState<ZoneDraftConfig>(() => ({
    code: 'Z-NEW',
    name: lang === 'fr' ? 'Nouvelle zone' : 'New zone',
    categoryId: project.categories[0]?.id ?? 'cat-unclassified',
    accessRestriction: 'PUBLIC',
    colorOverride: project.categories[0]?.colorHex ?? '#0284C7',
  }));
  const [verticalDraft, setVerticalDraft] = useState<VerticalDraftConfig>(() => ({
    verticalCategory: 'PAX',
    type: 'ESCALATOR',
    code: 'ESC-A01',
    flowDirectionLabel: 'Up/Down',
    targetLevelId: project.levels.find((l) => l.id !== activeLevelId)?.id ?? '',
    functionDesc: 'Transports passengers between levels',
  }));
  const [flowDraft, setFlowDraft] = useState<FlowLineDraftConfig>(() => {
    const p = TERMINAL_FLOW_PRESETS[0];
    return {
      code: 'INTDEP',
      name: lang === 'fr' ? p.labelFr : p.labelEn,
      category: p.category,
      colorHex: p.colorHex,
      width: p.defaultWidth,
      opacity: 0.94,
      lineStyle: p.defaultStyle,
      routing: p.defaultRouting,
      startHead: 'dot',
      endHead: p.defaultEndHead,
      animated: true,
      animationDir: 'forward',
      animationSpeed: p.defaultSpeed,
      glow: p.defaultGlow,
      showStepNumbers: true,
      calloutFrom: '',
      calloutTo: '',
    };
  });

  // Switch into BHS placement tool automatically when catalog item chosen
  useEffect(() => {
    if (pendingBhsType) setTool('place-bhs');
    else if (tool === 'place-bhs') setTool('select');
  }, [pendingBhsType]);

  // Memoized lookups
  const geomById = useMemo(() => new Map(project.geometries.map((g) => [g.id, g])), [project.geometries]);
  const catById = useMemo(() => new Map(project.categories.map((c) => [c.id, c])), [project.categories]);
  const lotById = useMemo(() => new Map(project.lots.map((l) => [l.id, l])), [project.lots]);
  const nodeById = useMemo(() => new Map(project.nodes.map((n) => [n.id, n])), [project.nodes]);
  const progByZone = useMemo(() => new Map(project.progressRecords.map((r) => [r.zoneId, r])), [project.progressRecords]);
  const statusById = useMemo(() => new Map(project.constructionStatuses.map((s) => [s.id, s])), [project.constructionStatuses]);

  const effective = useMemo(() => applyScenarioOverrides(project, activeScenarioId), [project, activeScenarioId]);
  const paxAnalysis = useMemo(
    () => analyzePassengerFlows(effective.passengerFlows, project.routes, project.nodes, effective.segments, project.zones, project.levels, { disabledSegmentIds: effective.disabledSegmentIds, disabledZoneIds: effective.disabledZoneIds }),
    [effective, project.routes, project.nodes, project.zones, project.levels]
  );
  const bhsAnalysis = useMemo(
    () => analyzeBhsSystem(effective.equipment, effective.baggageFlows, { disabledEquipmentIds: effective.disabledEquipmentIds }),
    [effective]
  );

  // Active level geometry bounds
  const baseViewBox = useMemo<ViewBox>(() => {
    const levelGeoms = project.geometries.filter((g) => g.levelId === activeLevelId);
    const levelNodes = project.nodes.filter((n) => n.levelId === activeLevelId);
    const boxes = levelGeoms.map((g) => g.bbox);
    for (const n of levelNodes) boxes.push({ minX: n.position.x - 4, minY: n.position.y - 4, maxX: n.position.x + 4, maxY: n.position.y + 4 });
    const raw = wcsBBoxToSvgViewBox(mergeBBoxes(boxes), 0.08);
    return { x: raw.minX, y: raw.minY, w: raw.width, h: raw.height };
  }, [project.geometries, project.nodes, activeLevelId]);

  const [vb, setVb] = useState<ViewBox>(baseViewBox);
  useEffect(() => { setVb(baseViewBox); }, [activeLevelId, project.id]);

  // Refit automatique après import sur un niveau vide ou hors vue : sans cela,
  // le viewBox reste figé sur la zone par défaut (0..120 m, niveau vide) et un
  // plan importé ailleurs (coordonnées WCS réelles, autre origine) paraît
  // « absent » alors qu'il est bien là. On ne recentre que si le niveau vient
  // de recevoir ses premières géométries ou si le plan est entièrement hors
  // de la vue courante — le pan/zoom manuel n'est jamais écrasé sinon.
  const prevLevelGeomCountRef = useRef(0);
  useEffect(() => {
    const count = project.geometries.reduce((n, g) => n + (g.levelId === activeLevelId ? 1 : 0), 0);
    const wasEmpty = prevLevelGeomCountRef.current === 0;
    prevLevelGeomCountRef.current = count;
    if (count === 0) return;
    if (wasEmpty) {
      setVb(baseViewBox);
      return;
    }
    setVb((prev) => {
      const disjoint =
        baseViewBox.x >= prev.x + prev.w || baseViewBox.x + baseViewBox.w <= prev.x ||
        baseViewBox.y >= prev.y + prev.h || baseViewBox.y + baseViewBox.h <= prev.y;
      return disjoint ? baseViewBox : prev;
    });
  }, [baseViewBox, project.geometries, activeLevelId]);

  useEffect(() => {
    if (!focusPointTrigger) return;
    setVb((prev) => {
      const w = Math.min(prev.w, 60);
      const h = (w / prev.w) * prev.h;
      return { x: focusPointTrigger.point.x - w / 2, y: -focusPointTrigger.point.y - h / 2, w, h };
    });
  }, [focusPointTrigger]);

  const hiddenCadLayerIds = useMemo(() => {
    const s = new Set<string>();
    for (const l of project.layers) {
      if (!l.visible) s.add(l.id);
    }
    return s;
  }, [project.layers]);

  const levelBgGeoms = useMemo(() => {
    const zoneGeomIds = new Set(project.zones.flatMap((z) => z.geometryRefs));
    return project.geometries.filter(
      (g) => g.levelId === activeLevelId && !zoneGeomIds.has(g.id) && !hiddenCadLayerIds.has(g.layerId),
    );
  }, [project.geometries, project.zones, activeLevelId, hiddenCadLayerIds]);

  // Handles racines des INSERT expansés à l'import (enfants « <handle>#n ») :
  // leur marqueur n'est pas dessiné, les enfants portent le vrai dessin.
  const expandedInsertRoots = useMemo(() => {
    const roots = new Set<string>();
    for (const g of levelBgGeoms) {
      const cut = g.dwgHandle.indexOf('#');
      if (cut > 0) roots.add(g.dwgHandle.slice(0, cut));
    }
    return roots;
  }, [levelBgGeoms]);


  const levelGeomsAll = useMemo(
    () => project.geometries.filter((g) => g.levelId === activeLevelId && !hiddenCadLayerIds.has(g.layerId)),
    [project.geometries, activeLevelId, hiddenCadLayerIds],
  );
  const levelZones = useMemo(() => project.zones.filter((z) => z.levelId === activeLevelId), [project.zones, activeLevelId]);
  // TopoTwin : rapport exact calculé en symbologie Couverture, quand le panneau Baies est ouvert ou en mode pose.
  const topoActive = symbology === 'TOPO_COVERAGE' || openingsPanelOpen || tool === 'add-opening';
  const topoReport = useMemo(
    () => (topoActive ? analyzeTopoCoverage(project, { levelId: activeLevelId }) : null),
    [topoActive, project, activeLevelId]
  );
  const topoStatusByZone = useMemo(
    () => new Map((topoReport?.zoneStatus ?? []).map((s) => [s.zoneId, s])),
    [topoReport]
  );
  // Openings détectées (TopoTwin) : calculées en Couverture ou quand le panneau Baies est ouvert.
  const topoOpenings = useMemo(
    () => (topoActive ? detectOpenings(project, topoReport ?? undefined) : null),
    [topoActive, project, topoReport]
  );
  const levelNodes = useMemo(() => project.nodes.filter((n) => n.levelId === activeLevelId), [project.nodes, activeLevelId]);
  const levelSegments = useMemo(
    () => effective.segments.filter((s) => s.levelId === activeLevelId && !s.isVerticalTransition),
    [effective.segments, activeLevelId]
  );
  const levelEquipment = useMemo(() => effective.equipment.filter((e) => e.levelId === activeLevelId), [effective.equipment, activeLevelId]);
  const levelFlowLines = useMemo(
    () => (project.drawnFlowLines ?? []).filter((fl) => fl.levelId === activeLevelId),
    [project.drawnFlowLines, activeLevelId]
  );
  const levelIssues = useMemo(
    () => project.validationIssues.filter((i) => i.status === 'OPEN' && i.levelId === activeLevelId && i.locationWcs),
    [project.validationIssues, activeLevelId]
  );

  // Keep default vertical target level valid when switching floors
  useEffect(() => {
    setVerticalDraft((prev) =>
      prev.targetLevelId && prev.targetLevelId !== activeLevelId
        ? prev
        : { ...prev, targetLevelId: project.levels.find((l) => l.id !== activeLevelId)?.id ?? '' }
    );
  }, [activeLevelId, project.levels]);

  const isDrawingTool =
    tool === 'draw-zone-rect' ||
    tool === 'draw-zone-poly' ||
    tool === 'draw-security-zone' ||
    tool === 'draw-flow-line' ||
    tool === 'place-vertical' ||
    tool === 'split-zone';

  const commitPolygonZone = useCallback((vertices: Point2D[]) => {
    if (vertices.length < 3) return;
    const isSec = tool === 'draw-security-zone';
    const nextIdx = isSec
      ? project.zones.filter((z) => z.code.toUpperCase().startsWith('SEC-')).length + 1
      : project.zones.filter((z) => z.syncState === 'APP_ONLY').length + 1;
    const defaultCode = isSec ? `SEC-${String(nextIdx).padStart(2, '0')}` : `Z-W${String(nextIdx).padStart(2, '0')}`;
    const code = zoneDraft.code.trim() || defaultCode;
    const name = zoneDraft.name.trim() || (isSec ? (lang === 'fr' ? `Zone sûreté ${code}` : `Security Zone ${code}`) : `${lang === 'fr' ? 'Zone' : 'Zone'} ${code}`);
    onCreateDrawnZone({
      vertices,
      code,
      name,
      categoryId: zoneDraft.categoryId,
      accessRestriction: zoneDraft.accessRestriction,
      colorOverride: zoneDraft.colorOverride,
    });
    setZoneDraft((prev) => ({
      ...prev,
      code: isSec ? `SEC-${String(nextIdx + 1).padStart(2, '0')}` : `Z-W${String(nextIdx + 1).padStart(2, '0')}`,
      name: isSec ? (lang === 'fr' ? 'Zone sûreté restreinte' : 'Restricted Security Zone') : prev.name,
    }));
    setDraftPts([]);
    setRectStart(null);
  }, [tool, project.zones, zoneDraft, lang, onCreateDrawnZone]);

  const commitFlowLine = useCallback((pts: Point2D[]) => {
    if (pts.length < 2) return;
    const preset = TERMINAL_FLOW_PRESETS.find((p) => p.category === flowDraft.category) ?? TERMINAL_FLOW_PRESETS[0];
    const nextIdx = (project.drawnFlowLines?.length ?? 0) + 1;
    const id = `fl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const line: DrawnFlowLine = {
      id,
      code: `${flowDraft.code.trim() || preset.shortLabel.toUpperCase().replace(/[^A-Z0-9]/g, '')}-${nextIdx}`,
      name: flowDraft.name.trim() || (lang === 'fr' ? preset.labelFr : preset.labelEn),
      levelId: activeLevelId,
      category: flowDraft.category,
      domain: preset.domain,
      points: pts,
      colorHex: flowDraft.colorHex,
      width: flowDraft.width,
      opacity: flowDraft.opacity,
      lineStyle: flowDraft.lineStyle,
      routing: flowDraft.routing,
      startHead: flowDraft.startHead,
      endHead: flowDraft.endHead,
      animated: flowDraft.animated,
      animationDir: flowDraft.animationDir,
      animationSpeed: flowDraft.animationSpeed,
      glow: flowDraft.glow,
      showStepNumbers: flowDraft.showStepNumbers,
      calloutFrom: flowDraft.calloutFrom.trim() || undefined,
      calloutTo: flowDraft.calloutTo.trim() || undefined,
      visible: true,
      createdAt: new Date().toISOString(),
      steps: pts.map((p, i) => ({
        id: `${id}-s${i + 1}`,
        stepNumber: i + 1,
        label: i === 0 ? 'Départ' : i === pts.length - 1 ? 'Arrivée' : `Étape ${i + 1}`,
        position: p,
        levelId: activeLevelId,
        nodeShape: i === 0 || i === pts.length - 1 ? 'endpoint' : 'step',
      })),
    };
    onCreateFlowLine(line);
    setDraftPts([]);
  }, [flowDraft, project.drawnFlowLines, activeLevelId, lang, onCreateFlowLine]);

  const undoSplitPoint = useCallback(() => {
    setSplitPts((prev) => {
      if (prev.length === 0) return prev;
      const popped = prev[prev.length - 1];
      setSplitRedoPts((r) => [...r, popped]);
      return prev.slice(0, -1);
    });
  }, []);

  const redoSplitPoint = useCallback(() => {
    setSplitRedoPts((r) => {
      if (r.length === 0) return r;
      const restored = r[r.length - 1];
      setSplitPts((prev) => [...prev, restored]);
      return r.slice(0, -1);
    });
  }, []);

  const commitSplitPolyline = useCallback(() => {
    if (!splitZoneId || splitPts.length < 2) return;
    onCompleteSplitZonePolyline?.(splitZoneId, splitPts);
    setSplitPts([]);
    setSplitRedoPts([]);
    setSplitZoneId(null);
    setTool('select');
  }, [splitZoneId, splitPts, onCompleteSplitZonePolyline]);

  const handleFinishDraft = useCallback(() => {
    if (tool === 'draw-zone-poly' && draftPts.length >= 3) {
      commitPolygonZone(draftPts);
    } else if (tool === 'draw-flow-line' && draftPts.length >= 2) {
      commitFlowLine(draftPts);
    } else if (tool === 'split-zone' && splitPts.length >= 2) {
      commitSplitPolyline();
    }
  }, [tool, draftPts, splitPts, commitPolygonZone, commitFlowLine, commitSplitPolyline]);

  const handleCancelDraft = useCallback(() => {
    setDraftPts([]);
    setSplitPts([]);
    setSplitRedoPts([]);
    setSplitZoneId(null);
    setRectStart(null);
    rectDraggingRef.current = false;
    setMeasurePts([]);
    setMeasureClosed(false);
    setConnectStartNodeId(null);
    setPickStack(null);
    setEditingZoneId(null); setEditingFlowLineId(null); setVertexDrag(null); vertexDragRef.current = null;
    setTool('select');
  }, []);

  // Keyboard shortcuts for fast CAD drafting
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (e.key === 'Escape') {
        handleCancelDraft();
      } else if (e.key === 'Enter' && (tool === 'measure-dist' || tool === 'measure-area')) {
        if (measurePts.length >= 3) {
          e.preventDefault();
          setMeasureClosed(true);
        }
      } else if (e.key === 'Enter' && (tool === 'draw-zone-poly' || tool === 'draw-flow-line' || tool === 'split-zone')) {
        e.preventDefault();
        handleFinishDraft();
      } else if (e.key === 'Backspace' && tool === 'split-zone') {
        if (e.shiftKey && splitRedoPts.length > 0) {
          e.preventDefault();
          redoSplitPoint();
        } else if (!e.shiftKey && splitPts.length > 0) {
          e.preventDefault();
          undoSplitPoint();
        }
      } else if (e.key === 'Backspace' && draftPts.length > 0 && (tool === 'draw-zone-poly' || tool === 'draw-flow-line')) {
        e.preventDefault();
        setDraftPts((prev) => prev.slice(0, -1));
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A') && (tool === 'select' || tool === 'window-select')) {
        // Ctrl+A : tout sélectionner sur le niveau actif (façon AutoCAD).
        e.preventDefault();
        selectAllRef.current();
      } else if (e.key === 'Tab' && tool === 'select' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // Cyclage entre les objets superposés au point cliqué/survolé.
        // Sans candidat, on laisse le focus circuler normalement.
        if (cycleSelectionRef.current(e.shiftKey ? -1 : 1)) e.preventDefault();
      } else if (e.key === 'o' || e.key === 'O') {
        const cur = snapSettingsRef.current;
        setSnapSettingsRef.current({ ...cur, ortho: !cur.ortho });
      } else if (e.key === 's' || e.key === 'S') {
        if (!e.ctrlKey && !e.metaKey) {
          const cur = snapSettingsRef.current;
          setSnapSettingsRef.current({ ...cur, enabled: !cur.enabled });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tool, draftPts.length, measurePts.length, splitPts.length, splitRedoPts.length, handleCancelDraft, handleFinishDraft, undoSplitPoint, redoSplitPoint]);

  const selectedIds = useMemo(() => new Set(selectedTargets.map((t) => `${t.kind}:${t.id}`)), [selectedTargets]);

  const pickGeomIds = useMemo(() => {
    if (!pickStack || pickStack.candidates.length === 0) return null;
    const s = new Set<string>();
    for (const c of pickStack.candidates) {
      if (c.kind === 'GEOMETRY') s.add(c.id);
    }
    return s.size > 0 ? s : null;
  }, [pickStack]);

  // Très gros plans : le fond DWG passe en <canvas> (un seul élément,
  // Path2D mis en cache, index spatial + LOD sub-pixel, regroupement d'états)
  // dès 500 entités pour garder un pan/zoom fluide à 60 fps.
  const useCanvasBg = levelBgGeoms.length > 500;
  const bgSpatialIndex = useMemo(
    () => (useCanvasBg ? buildSpatialGeomIndex(levelBgGeoms) : null),
    [useCanvasBg, levelBgGeoms],
  );
  const svgVisibleRect = useMemo(
    () => visibleRectForViewBox(vb, viewportPx.w, viewportPx.h),
    [vb, viewportPx.w, viewportPx.h],
  );

  useEffect(() => {
    if (!useCanvasBg) return;
    const canvas = bgCanvasRef.current;
    const svg = svgRef.current;
    if (!canvas || !svg) return;

    const rafId = requestAnimationFrame(() => {
      const rect = svg.getBoundingClientRect();
      const ctx = canvas.getContext('2d');
      if (!ctx || !(rect.width > 0) || !(rect.height > 0) || !(vb.w > 0) || !(vb.h > 0)) return;
      const dpr = window.devicePixelRatio || 1;
      const W = Math.max(1, Math.round(rect.width * dpr));
      const H = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);
      if (!visibility.dwgGeometry) return;
      const ppm = Math.min(rect.width / vb.w, rect.height / vb.h);
      if (!(ppm > 0)) return;
      const view = visibleRectForViewBox(vb, rect.width, rect.height);
      ctx.setTransform(dpr * ppm, 0, 0, dpr * ppm, -view.ox * dpr * ppm, -view.oy * dpr * ppm);

      const cache = bgPathCacheRef.current;
      if (cache.projectId !== project.id || cache.paths.size > 60_000) {
        cache.projectId = project.id;
        cache.paths.clear();
      }
      const cCache = bgColorCacheRef.current;
      if (cCache.theme !== theme) {
        cCache.theme = theme;
        cCache.colors.clear();
      }
      const bgOpacity = project.graphicStyle.backgroundOpacity;
      const defaultAlpha = theme === 'dark' ? 0.98 : 0.92;
      const colorCache = cCache.colors;
      const widthCache = new Map<string, number>();
      const strokeColor = (g: EntityGeometry): string => {
        let c = colorCache.get(g.trueColorHex);
        if (!c) { c = readableCadStrokeColor(g.trueColorHex, theme); colorCache.set(g.trueColorHex, c); }
        return c;
      };

      // Cache d'état Canvas2D : évite les appels redondants strokeStyle/lineWidth/setLineDash.
      let lastAlpha = -1;
      let lastColor = '';
      let lastWidth = -1;
      let lastDashKey = '__init__';
      const drawGeom = (g: EntityGeometry, alpha: number, color: string, widthWorld: number, dashKey: string, dash: number[]) => {
        if (!g.svgPath) return;
        let path = cache.paths.get(g.id);
        if (path === undefined) {
          try { path = new Path2D(g.svgPath); } catch { path = null; }
          cache.paths.set(g.id, path);
        }
        if (!path) return;
        if (lastAlpha !== alpha) { ctx.globalAlpha = alpha; lastAlpha = alpha; }
        if (lastColor !== color) { ctx.strokeStyle = color; lastColor = color; }
        if (lastWidth !== widthWorld) { ctx.lineWidth = widthWorld; lastWidth = widthWorld; }
        if (lastDashKey !== dashKey) { ctx.setLineDash(dash); lastDashKey = dashKey; }
        ctx.stroke(path);
      };

      // Seuil LOD sub-pixel sur les très gros plans (les entités sélectionnées
      // ou en pile de picking ne sont jamais ignorées).
      const lodMinPx = levelBgGeoms.length > 25_000 ? 1.2 : levelBgGeoms.length > 5_000 ? 0.8 : 0;
      const candidateIndices = bgSpatialIndex
        ? querySpatialGeomIndex(bgSpatialIndex, view, bgQueryBufRef.current)
        : null;
      const count = candidateIndices ? candidateIndices.length : levelBgGeoms.length;
      const pass2: Array<{ g: EntityGeometry; isSel: boolean }> = [];

      // Passe 1 unique : fond courant + collecte de la sélection / pile de picking.
      for (let ci = 0; ci < count; ci++) {
        const g = levelBgGeoms[candidateIndices ? candidateIndices[ci] : ci];
        const isSel = selectedIds.has(`GEOMETRY:${g.id}`);
        const inPick = !isSel && !!pickGeomIds && pickGeomIds.has(g.id);
        if (isSel || inPick) {
          if (!(g.entityType === 'BlockReference' && expandedInsertRoots.has(g.dwgHandle)) && bboxVisibleInView(g.bbox, view)) {
            pass2.push({ g, isSel });
          }
          continue;
        }
        if (!bboxVisibleInView(g.bbox, view)) continue;
        if (g.entityType === 'BlockReference') {
          if (expandedInsertRoots.has(g.dwgHandle)) continue;
          const sz = blockMarkerSizeWorld(ppm);
          if (sz * ppm < 2.0) continue;
          const rotDeg = Number(g.attributes?.BLOCK_ROTATION_DEG ?? 0);
          const color = strokeColor(g);
          const w = cadStrokeWidthWorld(g.lineWeight, ppm, 0.5, 1.4);
          const markerAlpha = bgOpacity * 0.58;
          if (rotDeg === 0) {
            if (lastAlpha !== markerAlpha) { ctx.globalAlpha = markerAlpha; lastAlpha = markerAlpha; }
            if (lastColor !== color) { ctx.strokeStyle = color; lastColor = color; }
            if (lastWidth !== w) { ctx.lineWidth = w; lastWidth = w; }
            if (lastDashKey !== '') { ctx.setLineDash([]); lastDashKey = ''; }
            ctx.strokeRect(g.centroid.x - sz / 2, -g.centroid.y - sz / 2, sz, sz);
          } else {
            const rot = (rotDeg * Math.PI) / 180;
            ctx.save();
            ctx.translate(g.centroid.x, -g.centroid.y);
            ctx.rotate(-rot);
            ctx.globalAlpha = markerAlpha;
            ctx.strokeStyle = color;
            ctx.lineWidth = w;
            ctx.setLineDash([]);
            ctx.strokeRect(-sz / 2, -sz / 2, sz, sz);
            ctx.restore();
            lastAlpha = -1;
            lastColor = '';
            lastWidth = -1;
            lastDashKey = '__init__';
          }
          continue;
        }
        if (lodMinPx > 0 && bboxIsSubPixel(g.bbox, ppm, lodMinPx)) continue;
        const lwKey = String(g.lineWeight ?? -1);
        let w = widthCache.get(lwKey);
        if (w === undefined) { w = cadStrokeWidthWorld(g.lineWeight, ppm, 0.7, 2.2); widthCache.set(lwKey, w); }
        const dashKey = g.dashArray ?? '';
        drawGeom(g, bgOpacity * (g.opacity ?? defaultAlpha), strokeColor(g), w, dashKey, parseDashPattern(g.dashArray));
      }

      // Passe 2 : sélection / pile de picking par-dessus (sans rescanner tout le plan).
      if (pass2.length > 0) {
        const pickDash = [strokeWorldForPx(5, ppm), strokeWorldForPx(3, ppm)];
        for (let i = 0; i < pass2.length; i++) {
          const { g, isSel } = pass2[i];
          drawGeom(
            g, 1,
            isSel ? (theme === 'dark' ? '#38BDF8' : '#0284C7') : '#F59E0B',
            cadStrokeWidthWorld(g.lineWeight, ppm, isSel ? 1.8 : 1.4, isSel ? 3.4 : 2.8),
            isSel ? '' : '__pick__',
            isSel ? [] : pickDash,
          );
        }
      }
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    });

    return () => cancelAnimationFrame(rafId);
  }, [useCanvasBg, bgSpatialIndex, visibility.dwgGeometry, levelBgGeoms, vb, theme, project.id, project.graphicStyle.backgroundOpacity, selectedIds, pickGeomIds, expandedInsertRoots, viewportPx, svgRef]);
  const segLoadById = useMemo(() => new Map(paxAnalysis.segmentLoads.map((s) => [s.segmentId, s])), [paxAnalysis]);
  const eqLoadById = useMemo(() => new Map(bhsAnalysis.equipmentLoads.map((e) => [e.equipmentId, e])), [bhsAnalysis]);
  const zoneLoadById = useMemo(() => new Map(paxAnalysis.zoneLoads.map((z) => [z.zoneId, z])), [paxAnalysis]);

  // Build decoupled VISUAL animation tracks for the active floor
  const animatedTracks = useMemo<AnimatedTrack[]>(() => {
    const tracks: AnimatedTrack[] = [];
    const fc = project.graphicStyle.flowColors;
    const routeById = new Map(project.routes.map((r) => [r.id, r]));

    // Passenger flows
    for (const pf of effective.passengerFlows) {
      if (!pf.visible) continue;
      if (pf.type === 'DEPARTURE' && !visibility.paxDeparture) continue;
      if (pf.type === 'ARRIVAL' && !visibility.paxArrival) continue;
      if (pf.type.startsWith('TRANSFER') && !visibility.paxTransfer) continue;
      if (pf.scope === 'LANDSIDE' && !visibility.landside) continue;
      if (pf.scope === 'AIRSIDE' && !visibility.airside) continue;
      const route = routeById.get(pf.routeId);
      if (!route) continue;
      const rg = buildRouteGeometry(route, project.nodes, effective.segments, project.levels);
      const chunks = rg.segmentsByLevel[activeLevelId] ?? [];
      const rate = pf.hourlyRate.value ?? 200;
      const color =
        pf.type === 'DEPARTURE' ? fc.departure :
        pf.type === 'ARRIVAL' ? fc.arrival :
        pf.type.startsWith('TRANSFER') ? fc.transfer :
        pf.type === 'PRM' ? fc.prm : fc.public;

      chunks.forEach((pts, idx) => {
        tracks.push({
          id: `trk-pax-${pf.id}-${idx}`,
          kind: pf.type === 'PRM' ? 'PMR' : 'PASSENGER',
          colorHex: color,
          points: pts,
          lengthMeters: 0,
          particleCount: Math.max(2, Math.min(10, Math.round(rate / 95))),
          speedScale: pf.type === 'PRM' ? 0.65 : 0.9,
          label: pf.code,
        });
      });
    }

    // Vehicle flows
    if (visibility.vehicles) {
      for (const vf of project.vehicleFlows) {
        if (!vf.visible) continue;
        const route = routeById.get(vf.routeId);
        if (!route) continue;
        const rg = buildRouteGeometry(route, project.nodes, effective.segments, project.levels);
        const chunks = rg.segmentsByLevel[activeLevelId] ?? [];
        chunks.forEach((pts, idx) => {
          tracks.push({
            id: `trk-veh-${vf.id}-${idx}`,
            kind: 'VEHICLE',
            colorHex: vf.colorHex || fc.vehicle,
            points: pts,
            lengthMeters: 0,
            particleCount: Math.max(2, Math.min(8, Math.round((vf.hourlyVehicles.value ?? 60) / 55))),
            speedScale: 1.55,
          });
        });
      }
    }

    // BHS baggage flows
    if (visibility.bhs) {
      const eqById = new Map(effective.equipment.map((e) => [e.id, e]));
      for (const bf of effective.baggageFlows) {
        if (!bf.visible) continue;
        const chainInfo = bhsAnalysis.activeChainByFlowId[bf.id];
        if (!chainInfo || chainInfo.blocked) continue;
        const pts: Point2D[] = [];
        for (const eid of chainInfo.chainIds) {
          const eq = eqById.get(eid);
          if (eq && eq.levelId === activeLevelId) pts.push(eq.position);
        }
        if (pts.length >= 2) {
          tracks.push({
            id: `trk-bhs-${bf.id}`,
            kind: 'BAGGAGE',
            colorHex: bf.colorHex || fc.baggage,
            points: pts,
            lengthMeters: 0,
            particleCount: Math.max(3, Math.min(12, Math.round((bf.hourlyBags.value ?? 300) / 80))),
            speedScale: 1.1,
          });
        }
      }
    }
    return tracks;
  }, [effective, project.routes, project.nodes, project.levels, project.vehicleFlows, project.graphicStyle.flowColors, activeLevelId, visibility, bhsAnalysis]);

  // Direct DOM particle update via requestAnimationFrame — silky 60fps without React re-render overhead!
  const renderParticlesToDom = useCallback((tSec: number) => {
    const g = particleLayerRef.current;
    if (!g) return;
    const pts = computeParticlesAtTime(animatedTracks, tSec, {
      densityFactor: densityFactor * project.graphicStyle.particleDensity,
      progressiveReveal,
      phaseByKind: phaseByKindRef.current,
    });
    const svgNs = 'http://www.w3.org/2000/svg';
    while (g.firstChild) g.removeChild(g.firstChild);
    for (const p of pts) {
      if (p.kind === 'VEHICLE') {
        const rect = document.createElementNS(svgNs, 'rect');
        rect.setAttribute('x', String(p.x - 1.55));
        rect.setAttribute('y', String(-p.y - 0.85));
        rect.setAttribute('width', '3.1');
        rect.setAttribute('height', '1.7');
        rect.setAttribute('rx', '0.4');
        rect.setAttribute('fill', p.colorHex);
        rect.setAttribute('fill-opacity', String(p.opacity));
        rect.setAttribute('transform', `rotate(${p.angleDeg} ${p.x} ${-p.y})`);
        g.appendChild(rect);
      } else if (p.kind === 'BAGGAGE') {
        const rect = document.createElementNS(svgNs, 'rect');
        rect.setAttribute('x', String(p.x - 0.85));
        rect.setAttribute('y', String(-p.y - 0.65));
        rect.setAttribute('width', '1.7');
        rect.setAttribute('height', '1.3');
        rect.setAttribute('rx', '0.25');
        rect.setAttribute('fill', p.colorHex);
        rect.setAttribute('stroke', theme === 'dark' ? '#0F172A' : '#FFFFFF');
        rect.setAttribute('stroke-width', '0.2');
        rect.setAttribute('fill-opacity', String(p.opacity));
        rect.setAttribute('transform', `rotate(${p.angleDeg} ${p.x} ${-p.y})`);
        g.appendChild(rect);
      } else if (p.kind === 'PMR') {
        const circle = document.createElementNS(svgNs, 'circle');
        circle.setAttribute('cx', String(p.x));
        circle.setAttribute('cy', String(-p.y));
        circle.setAttribute('r', '1.1');
        circle.setAttribute('fill', p.colorHex);
        circle.setAttribute('stroke', theme === 'dark' ? '#FFFFFF' : '#1E1B4B');
        circle.setAttribute('stroke-width', '0.3');
        circle.setAttribute('fill-opacity', String(p.opacity));
        g.appendChild(circle);
      } else {
        const circle = document.createElementNS(svgNs, 'circle');
        circle.setAttribute('cx', String(p.x));
        circle.setAttribute('cy', String(-p.y));
        circle.setAttribute('r', '0.95');
        circle.setAttribute('fill', p.colorHex);
        circle.setAttribute('fill-opacity', String(p.opacity));
        if (project.graphicStyle.glowEnabled && theme === 'dark') {
          circle.setAttribute('filter', 'url(#kjl-glow)');
        }
        g.appendChild(circle);
      }
    }
  }, [animatedTracks, densityFactor, progressiveReveal, project.graphicStyle.particleDensity, project.graphicStyle.glowEnabled, theme]);

  useEffect(() => {
    renderParticlesToDom(animTimeRef.current);
  }, [renderParticlesToDom]);

  useEffect(() => {
    if (!isPlaying) return;
    let raf = 0;
    let lastTs = performance.now();
    let uiTick = 0;
    const step = (ts: number) => {
      const dt = Math.min(0.1, (ts - lastTs) / 1000);
      lastTs = ts;
      const gSpeed = animSpeedRef.current;
      const pMult = pulseEnabledRef.current ? pulseStateRef.current.multipliers : null;
      animTimeRef.current = (animTimeRef.current + dt * gSpeed) % timelineMaxSec;
      phaseByKindRef.current.PASSENGER += dt * gSpeed * paxSpeedRef.current * (pMult ? pMult.PASSENGER : 1);
      phaseByKindRef.current.BAGGAGE += dt * gSpeed * baggageSpeedRef.current * (pMult ? pMult.BAGGAGE : 1);
      phaseByKindRef.current.VEHICLE += dt * gSpeed * vehicleSpeedRef.current * (pMult ? pMult.VEHICLE : 1);
      phaseByKindRef.current.PMR += dt * gSpeed * pmrSpeedRef.current * (pMult ? pMult.PMR : 1);
      renderParticlesToDom(animTimeRef.current);
      if (++uiTick % 8 === 0) setTimelineSec(animTimeRef.current);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, timelineMaxSec, renderParticlesToDom]);

  // Pointer pan/zoom helpers
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; startVb: ViewBox } | null>(null);

  const clientToWcs = useCallback((cx: number, cy: number): Point2D | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const scale = Math.min(rect.width / vb.w, rect.height / vb.h);
    const rW = rect.width / scale;
    const rH = rect.height / scale;
    const ox = vb.x - (rW - vb.w) / 2;
    const oy = vb.y - (rH - vb.h) / 2;
    const sx = ox + ((cx - rect.left) / rect.width) * rW;
    const sy = oy + ((cy - rect.top) / rect.height) * rH;
    return { x: Number(sx.toFixed(2)), y: Number((-sy).toFixed(2)) };
  }, [vb, svgRef]);

  const zoomBy = (factor: number, cx?: number, cy?: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const rx = cx !== undefined ? (cx - rect.left) / rect.width : 0.5;
    const ry = cy !== undefined ? (cy - rect.top) / rect.height : 0.5;
    setVb((prev) => {
      const nextW = Math.max(8, Math.min(baseViewBox.w * 6, prev.w * factor));
      const ratio = nextW / prev.w;
      const nextH = prev.h * ratio;
      const fx = prev.x + rx * prev.w;
      const fy = prev.y + ry * prev.h;
      return { x: fx - (fx - prev.x) * ratio, y: fy - (fy - prev.y) * ratio, w: nextW, h: nextH };
    });
  };

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    zoomBy(e.deltaY > 0 ? 1.15 : 0.87, e.clientX, e.clientY);
  };

  const isFlowRelevant = (segDomain: string) => {
    if (segDomain === 'LANDSIDE') return visibility.landside;
    if (segDomain === 'AIRSIDE') return visibility.airside;
    if (segDomain === 'VEHICLE') return visibility.vehicles;
    if (segDomain === 'BHS') return visibility.bhs;
    return true;
  };

  /** Tolérance de touché du cyclage de sélection, convertie depuis ~10 px écran. */
  const pickToleranceMeters = (): number => {
    const svg = svgRef.current;
    if (!svg) return 1;
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return 1;
    const metersPerPixel = Math.max(vb.w / rect.width, vb.h / rect.height);
    return Math.max(0.35, Math.min(12, metersPerPixel * 10));
  };

  /** Pile des objets superposés à un point WCS (premier plan → arrière-plan). */
  const computePickStackAt = (pt: Point2D): SelectionTarget[] =>
    collectPickStackAtPoint(project, {
      point: pt,
      toleranceMeters: pickToleranceMeters(),
      activeLevelId,
      visibility,
      zones: levelZones,
      segments: levelSegments,
      equipment: levelEquipment,
      nodes: levelNodes,
      flowLines: levelFlowLines,
      nodeById,
      geomById,
      isFlowRelevant,
    });

  /** Enregistre la pile superposée au clic pour permettre le cyclage Tab. */
  const registerPickSelection = (target: SelectionTarget, e: { clientX: number; clientY: number }) => {
    const pt = clientToWcs(e.clientX, e.clientY);
    if (!pt) return;
    // Cliquer un autre objet termine l'édition de sommets en cours.
    if (!(target.kind === 'ZONE' && target.id === editingZoneId) && !(target.kind === 'FLOW_LINE' && target.id === editingFlowLineId)) {
      setEditingZoneId(null);
      setEditingFlowLineId(null);
    }
    const candidates = computePickStackAt(pt);
    const idx = candidates.findIndex((c) => c.kind === target.kind && c.id === target.id);
    const stackCandidates = idx >= 0 ? candidates : [target, ...candidates];
    setPickStack({
      point: pt,
      toleranceMeters: pickToleranceMeters(),
      candidates: stackCandidates,
      index: Math.max(0, idx),
    });
  };

  /**
   * Tab / Maj+Tab : passe à l'objet superposé suivant/précédent au point
   * cliqué — ou, si le curseur a bougé depuis, au point survolé.
   * Retourne true si la touche a été consommée par le cyclage.
   */
  const cycleSelection = (direction: 1 | -1): boolean => {
    if (tool !== 'select') return false;
    let stack = pickStackRef.current;
    const cursor = cursorWcsRef.current;
    const movedAway = cursor && (!stack || Math.hypot(cursor.x - stack.point.x, cursor.y - stack.point.y) > Math.max(2 * stack.toleranceMeters, 1.5));
    if (cursor && movedAway) {
      const candidates = computePickStackAt(cursor);
      if (candidates.length === 0) {
        if (stack) setPickStack(null);
        return false;
      }
      stack = { point: cursor, toleranceMeters: pickToleranceMeters(), candidates, index: -1 };
    }
    if (!stack || stack.candidates.length === 0) return false;
    const current: SelectionTarget | null =
      selectedTargets.length === 1
        ? selectedTargets[0]
        : stack.index >= 0 && stack.index < stack.candidates.length
          ? stack.candidates[stack.index]
          : null;
    const next = cyclePickTarget(stack.candidates, current, direction);
    if (!next) return false;
    const nextIndex = stack.candidates.findIndex((c) => pickTargetKey(c) === pickTargetKey(next));
    setPickStack({ ...stack, index: nextIndex });
    onSelect({ kind: next.kind, id: next.id } as SelectionTarget);
    return true;
  };
  cycleSelectionRef.current = cycleSelection;

  /** Libellé lisible d'un candidat de la pile (pastille de cyclage). */
  const describePickTarget = (t: SelectionTarget): string => {
    switch (t.kind) {
      case 'ZONE': {
        const z = project.zones.find((x) => x.id === t.id);
        return z ? `${lang === 'fr' ? 'Zone' : 'Zone'} ${z.code}` : 'Zone';
      }
      case 'NODE': {
        const n = nodeById.get(t.id);
        return n ? `${lang === 'fr' ? 'Nœud' : 'Node'} ${n.code}` : 'Node';
      }
      case 'SEGMENT': {
        const s = levelSegments.find((x) => x.id === t.id) ?? project.segments.find((x) => x.id === t.id);
        return s ? `${lang === 'fr' ? 'Segment' : 'Segment'} ${s.code}` : 'Segment';
      }
      case 'EQUIPMENT': {
        const eq = levelEquipment.find((x) => x.id === t.id);
        return eq ? `${lang === 'fr' ? 'Équipement' : 'Equipment'} ${eq.code}` : 'Equipment';
      }
      case 'FLOW_LINE': {
        const fl = levelFlowLines.find((x) => x.id === t.id);
        return fl ? `${lang === 'fr' ? 'Flux' : 'Flow'} ${fl.code}` : 'Flow line';
      }
      case 'ISSUE': {
        const iss = project.validationIssues.find((x) => x.id === t.id);
        return iss ? `${lang === 'fr' ? 'Anomalie' : 'Issue'} ${iss.code}` : 'Issue';
      }
      case 'GEOMETRY': {
        const g = geomById.get(t.id);
        const layer = g ? project.layers.find((l) => l.id === g.layerId) : undefined;
        return `${lang === 'fr' ? 'Géométrie CAD' : 'CAD geometry'}${layer ? ` · ${layer.name}` : ''}${g ? ` · ${g.entityType}` : ''}`;
      }
      case 'OPENING': {
        const op = (project.openings ?? []).find((x) => x.id === t.id);
        return op ? `${lang === 'fr' ? 'Ouverture' : 'Opening'} ${op.code}` : 'Opening';
      }
    }
  };

  // --- Édition directe de sommets (double-clic) ---
  const clearVertexEdit = () => {
    setEditingZoneId(null);
    setEditingFlowLineId(null);
    setVertexDrag(null);
    vertexDragRef.current = null;
  };

  const draggedPoint = (vd: VertexDragState): Point2D => ({ x: vd.origin.x + vd.dx, y: vd.origin.y + vd.dy });

  const effectiveZoneVertices = (info: EditableZoneContour, drag: VertexDragState | null): CadVertex[] =>
    drag && drag.target === 'ZONE' ? moveVertex(drag.baseVertices, drag.index, draggedPoint(drag)) : info.vertices;

  const enterZoneEdit = (zone: Zone) => {
    const info = getEditableZoneContour(zone, geomById);
    if (!info) {
      setEditUnsupportedMsg(lang === 'fr'
        ? `Édition de sommets non disponible pour la zone ${zone.code} (géométrie multi-parties) — déplacez-la en bloc par glisser.`
        : `Vertex editing unavailable for zone ${zone.code} (multi-part geometry) — drag it as a whole instead.`);
      return;
    }
    setEditingFlowLineId(null);
    setEditingZoneId(zone.id);
    onSelect({ kind: 'ZONE', id: zone.id });
  };

  const enterFlowLineEdit = (fl: DrawnFlowLine) => {
    setEditingZoneId(null);
    setEditingFlowLineId(fl.id);
    onSelect({ kind: 'FLOW_LINE', id: fl.id });
  };

  const startVertexDrag = (e: React.PointerEvent, vd: Omit<VertexDragState, 'dx' | 'dy'>) => {
    e.stopPropagation();
    e.preventDefault();
    const state: VertexDragState = { ...vd, dx: 0, dy: 0 };
    vertexDragRef.current = state;
    setVertexDrag(state);
  };

  const commitVertexDrag = (vd: VertexDragState) => {
    if (Math.hypot(vd.dx, vd.dy) < 0.01) return;
    const rawPt = draggedPoint(vd);
    const pt: Point2D = { x: Number(rawPt.x.toFixed(2)), y: Number(rawPt.y.toFixed(2)) };
    if (vd.target === 'ZONE') {
      const zone = project.zones.find((z) => z.id === vd.id);
      const info = zone ? getEditableZoneContour(zone, geomById) : null;
      if (!zone || !info || !onReplaceZoneGeometry) return;
      const vertices = moveVertex(vd.baseVertices, vd.index, pt);
      onReplaceZoneGeometry(zone.id, info.geometry.id, buildEditedRawGeometry(info.geometry, info.contourIndex, vertices));
    } else {
      onMoveFlowLinePoint?.(vd.id, vd.index, pt);
    }
  };

  const deleteZoneVertex = (zone: Zone, info: EditableZoneContour, index: number) => {
    const next = removeVertex(info.vertices, index);
    if (next && onReplaceZoneGeometry) {
      onReplaceZoneGeometry(zone.id, info.geometry.id, buildEditedRawGeometry(info.geometry, info.contourIndex, next));
    }
  };

  /** Paramètres communs de collecte (pile Tab, fenêtre, Ctrl+A). */
  const selectionCollectOpts = () => ({
    activeLevelId,
    visibility,
    zones: levelZones,
    segments: levelSegments,
    equipment: levelEquipment,
    nodes: levelNodes,
    flowLines: levelFlowLines,
    nodeById,
    geomById,
    isFlowRelevant,
  });

  const collectWindowTargets = (a: Point2D, b: Point2D, mode: WindowSelectMode): SelectionTarget[] =>
    collectSelectionInWindow(project, { ...selectionCollectOpts(), rect: normalizeWindowRect(a, b), mode });

  /** Applique une sélection multiple (fenêtre / Ctrl+A), additive si Maj maintenu au relâchement. */
  const applySelectionTargets = (targets: SelectionTarget[], additive: boolean) => {
    const final = additive
      ? Array.from(new Map([...selectedTargets, ...targets].map((t) => [pickTargetKey(t), t])).values())
      : targets;
    setPickStack(null);
    if (onSelectMany) onSelectMany(final);
    else onSelect(final[0] ?? null);
  };

  /** Ctrl+A : tous les objets sélectionnables du niveau actif. */
  const selectAllOnLevel = (): boolean => {
    const targets = collectAllSelectableTargets(project, selectionCollectOpts());
    if (targets.length === 0) return false;
    applySelectionTargets(targets, false);
    return true;
  };
  selectAllRef.current = selectAllOnLevel;

  /** Aperçu en direct du nombre d'objets que la fenêtre en cours sélectionnerait. */
  const windowPreviewCount = useMemo(() => {
    if (!windowSelect) return 0;
    return collectWindowTargets(windowSelect.start, windowSelect.current, windowSelect.mode).length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowSelect, project, activeLevelId, visibility, levelZones, levelSegments, levelEquipment, levelNodes, levelFlowLines, geomById, nodeById]);

  /** Amorce un glisser de sélection par fenêtre (clic simple différé au relâchement). */
  const startWindowDrag = (e: React.PointerEvent<SVGSVGElement>, pt: Point2D) => {
    windowDragRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startWcs: pt,
      currentWcs: pt,
      activated: false,
    };
    try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* capture optionnelle */ }
  };

  const snapWcsPoint = useCallback((raw: Point2D): SnapResult => {
    const anchor =
      rectStart ??
      (tool.startsWith('measure') && measurePts.length > 0 && !measureClosed
        ? measurePts[measurePts.length - 1]
        : draftPts.length > 0
          ? draftPts[draftPts.length - 1]
          : null);
    // Même ouverture en pixels écran que pour les poignées : constante à
    // l'écran à tout zoom et toute échelle de coordonnées.
    const rect = svgRef.current?.getBoundingClientRect();
    const tol = snapToleranceMeters(vb.w, vb.h, rect?.width ?? 0, rect?.height ?? 0, snapSettings.aperturePx, snapSettings.toleranceMeters);
    return computeSnapPoint(raw, { ...snapSettings, toleranceMeters: tol }, {
      anchor,
      nodes: levelNodes,
      geometries: levelGeomsAll,
      flowLines: levelFlowLines,
      draftPoints: tool === 'draw-zone-poly' || tool.startsWith('measure') ? (tool.startsWith('measure') ? measurePts : draftPts) : undefined,
    });
  }, [rectStart, draftPts, measurePts, measureClosed, snapSettings, vb.w, vb.h, levelNodes, levelGeomsAll, levelFlowLines, tool]);

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const rawPt = clientToWcs(e.clientX, e.clientY);
    if (e.button === 1 || tool === 'pan') {
      dragRef.current = { active: true, startX: e.clientX, startY: e.clientY, startVb: vb };
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      return;
    }
    if (e.button === 2) {
      // Clic droit = Terminer pendant un tracé (équivalent Entrée, façon
      // AutoCAD) : polygone/flux avec assez de points, ou rectangle dont
      // le second coin suit le curseur (accroché).
      if ((tool === 'draw-zone-poly' && draftPts.length >= 3) || (tool === 'draw-flow-line' && draftPts.length >= 2)) {
        handleFinishDraft();
      } else if ((tool === 'draw-zone-rect' || tool === 'draw-security-zone') && rectStart && rawPt) {
        const corner = snapWcsPoint(rawPt).point;
        const w = Math.abs(corner.x - rectStart.x);
        const h = Math.abs(corner.y - rectStart.y);
        if (w >= 0.5 && h >= 0.5) {
          const x1 = Math.min(rectStart.x, corner.x);
          const x2 = Math.max(rectStart.x, corner.x);
          const y1 = Math.min(rectStart.y, corner.y);
          const y2 = Math.max(rectStart.y, corner.y);
          commitPolygonZone([
            { x: x1, y: y1 },
            { x: x2, y: y1 },
            { x: x2, y: y2 },
            { x: x1, y: y2 },
          ]);
        }
        rectDraggingRef.current = false;
      }
      return;
    }
    if (!rawPt || e.button !== 0) return;

    const snapped = isDrawingTool || tool === 'add-node' || tool.startsWith('measure')
      ? snapWcsPoint(rawPt).point
      : rawPt;

    if (tool === 'window-select') {
      // Fenêtre de sélection depuis n'importe quel point (les clics objets
      // sont neutralisés par leurs gardes tool==='select').
      startWindowDrag(e, rawPt);
      return;
    }

    if (tool === 'draw-zone-rect' || tool === 'draw-security-zone') {
      if (!rectStart) {
        setRectStart(snapped);
        rectDraggingRef.current = true;
      } else {
        const w = Math.abs(snapped.x - rectStart.x);
        const h = Math.abs(snapped.y - rectStart.y);
        if (w >= 0.5 && h >= 0.5) {
          const x1 = Math.min(rectStart.x, snapped.x);
          const x2 = Math.max(rectStart.x, snapped.x);
          const y1 = Math.min(rectStart.y, snapped.y);
          const y2 = Math.max(rectStart.y, snapped.y);
          commitPolygonZone([
            { x: x1, y: y1 },
            { x: x2, y: y1 },
            { x: x2, y: y2 },
            { x: x1, y: y2 },
          ]);
        }
        rectDraggingRef.current = false;
      }
      return;
    }

    if (tool === 'draw-zone-poly') {
      if (draftPts.length >= 3) {
        const d0 = Math.hypot(snapped.x - draftPts[0].x, snapped.y - draftPts[0].y);
        if (d0 <= Math.max(1.2, snapSettings.toleranceMeters * 0.9)) {
          commitPolygonZone(draftPts);
          return;
        }
      }
      setDraftPts((prev) => [...prev, snapped]);
      return;
    }

    if (tool === 'draw-flow-line') {
      setDraftPts((prev) => [...prev, snapped]);
      return;
    }

    if (tool === 'place-vertical') {
      onCreateVerticalNode({
        pos: snapped,
        verticalCategory: verticalDraft.verticalCategory,
        type: verticalDraft.type,
        code: verticalDraft.code.trim() || `${verticalDraft.verticalCategory}-1`,
        flowDirectionLabel: verticalDraft.flowDirectionLabel,
        targetLevelId: verticalDraft.targetLevelId || undefined,
        functionDesc: verticalDraft.functionDesc,
      });
      return;
    }

    if (tool === 'split-zone') {
      if (!splitZoneId) {
        // Pick the exact zone under the cursor if none was pre-selected
        const hitZone = levelZones.find((z) => {
          const g = geomById.get(z.geometryRefs[0]);
          if (!g) return false;
          if (rawPt.x < g.bbox.minX || rawPt.x > g.bbox.maxX || rawPt.y < g.bbox.minY || rawPt.y > g.bbox.maxY) return false;
          return pointInRawGeometry(rawPt, g.rawGeometry);
        });
        if (hitZone) {
          setSplitZoneId(hitZone.id);
          setSplitPts([]);
          setSplitRedoPts([]);
          onSelect({ kind: 'ZONE', id: hitZone.id });
        }
        return;
      }
      setSplitPts((prev) => {
        const last = prev[prev.length - 1];
        if (last && Math.hypot(snapped.x - last.x, snapped.y - last.y) < 0.05) return prev;
        setSplitRedoPts([]);
        return [...prev, snapped];
      });
      return;
    }

    if (tool === 'add-opening') {
      const snapHit =
        openingHoverPreview ??
        snapOpeningToAnyBoundaryOrContour(rawPt, activeLevelId, project, topoReport ?? undefined, 8.0);
      if (snapHit && onCreateOpening) {
        onCreateOpening({
          levelId: snapHit.levelId,
          zoneAId: snapHit.zoneAId,
          zoneBId: snapHit.zoneBId,
          position: snapHit.position,
          angleRad: snapHit.angleRad,
          kind: openingPlacementPreset.kind,
          widthMeters: openingPlacementPreset.widthMeters,
          direction: openingPlacementPreset.direction,
          state: openingPlacementPreset.state,
          requiredBadgeTier: openingPlacementPreset.requiredBadgeTier,
        });
      }
      return;
    }
    if (tool === 'measure-dist' || tool === 'measure-area') {
      if (measureClosed) {
        setMeasurePts([snapped]);
        setMeasureClosed(false);
        return;
      }
      if (measurePts.length >= 3 && Math.hypot(snapped.x - measurePts[0].x, snapped.y - measurePts[0].y) < 0.05) {
        setMeasureClosed(true);
        return;
      }
      setMeasurePts((prev) => [...prev, snapped]);
    } else if (tool === 'add-node') {
      onPlaceNode(snapped);
      setTool('select');
    } else if (tool === 'place-bhs' && pendingBhsType) {
      onPlaceBhsEquipment(pendingBhsType, rawPt);
    } else if (tool === 'select' && e.target === svgRef.current) {
      // Fond apparent : un simple clic y sélectionne le premier plan de la
      // pile superposée (géométrie CAD en traits seuls, etc.) ou désélectionne
      // — mais un glisser y devient une fenêtre de sélection (AutoCAD) :
      // l'action du clic est donc différée au relâchement (handlePointerUp).
      startWindowDrag(e, rawPt);
      setConnectStartNodeId(null);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rawPt = clientToWcs(e.clientX, e.clientY);
    if (rawPt) {
      if (isDrawingTool || tool === 'add-node' || tool.startsWith('measure')) {
        const res = snapWcsPoint(rawPt);
        setSnapState(res);
        setCursorWcs(res.point);
      } else {
        setSnapState({ point: rawPt, kind: 'NONE' });
        setCursorWcs(rawPt);
      }
      if (tool === 'add-opening') {
        const hit = snapOpeningToAnyBoundaryOrContour(rawPt, activeLevelId, project, topoReport ?? undefined, 8.0);
        setOpeningHoverPreview(hit);
        return;
      }
      if (openingResizeDrag) {
        const op = (project.openings ?? []).find((o) => o.id === openingResizeDrag.id);
        if (op) {
          const angle = op.angleRad ?? 0;
          const handleOutsetM = strokeWorldForPx(12, pxPerMeter);
          const projHalf = Math.max(
            0,
            Math.abs(
              (rawPt.x - op.position.x) * Math.cos(angle) + (rawPt.y - op.position.y) * Math.sin(angle)
            ) - handleOutsetM
          );
          const nextWidth = clampOpeningWidth(projHalf * 2);
          openingResizeMovedRef.current = true;
          setOpeningResizeDrag({ id: op.id, widthM: nextWidth });
        }
        return;
      }
      if (openingDrag) {
        const op = (project.openings ?? []).find((o) => o.id === openingDrag.id);
        if (op) {
          const snapped = snapOpeningToSharedBoundary(op, rawPt, project, topoReport ?? undefined);
          if (Math.hypot(snapped.position.x - op.position.x, snapped.position.y - op.position.y) > 0.05) {
            openingDragMovedRef.current = true;
          }
          setOpeningDrag({ id: op.id, position: snapped.position, angleRad: snapped.angleRad });
        }
        return;
      }
      if (dragEntity) {
        let nx = rawPt.x - dragEntity.startWcs.x;
        let ny = rawPt.y - dragEntity.startWcs.y;
        if (snapSettings.enabled && snapSettings.snapToGrid && snapSettings.gridStep > 0) {
          const step = snapSettings.gridStep;
          nx = Math.round(nx / step) * step;
          ny = Math.round(ny / step) * step;
        }
        if (Math.hypot(nx, ny) > 0.35) dragEntityMovedRef.current = true;
        setDragEntity((prev) => (prev ? { ...prev, dx: nx, dy: ny } : null));
        return;
      }
    }
    if (vertexDragRef.current && rawPt) {
      const vd = vertexDragRef.current;
      let pt = rawPt;
      if (snapSettings.enabled) {
        // Accrochage objet (façon CAD) : sommets des autres zones/dessins DWG,
        // nœuds, milieux de côtés, intersections, lignes de flux — l'objet
        // édité est exclu de ses propres candidats (pas d'auto-attraction).
        // Ouverture en pixels écran (réglage aperturePx, 12 px par défaut).
        const rect = svgRef.current?.getBoundingClientRect();
        const tol = snapToleranceMeters(vb.w, vb.h, rect?.width ?? 0, rect?.height ?? 0, snapSettings.aperturePx, snapSettings.toleranceMeters);
        const res = computeSnapPoint(rawPt, { ...snapSettings, toleranceMeters: tol }, {
          anchor: vd.origin,
          nodes: levelNodes,
          geometries: vd.target === 'ZONE' && vd.excludeGeometryId
            ? levelGeomsAll.filter((g) => g.id !== vd.excludeGeometryId)
            : levelGeomsAll,
          flowLines: vd.target === 'FLOW_LINE'
            ? levelFlowLines.filter((fl) => fl.id !== vd.id)
            : levelFlowLines,
        });
        pt = res.point;
        setSnapState(res);
      } else {
        setSnapState({ point: rawPt, kind: 'NONE' });
      }
      setCursorWcs(pt);
      vd.dx = pt.x - vd.origin.x;
      vd.dy = pt.y - vd.origin.y;
      setVertexDrag({ ...vd });
      return;
    }
    if (windowDragRef.current && rawPt) {
      const drag = windowDragRef.current;
      drag.currentWcs = rawPt;
      if (!drag.activated && Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) > 6) {
        drag.activated = true;
      }
      if (drag.activated) {
        // Gauche→droite : fenêtre « inclus » ; droite→gauche : « croisement ».
        setWindowSelect({
          start: drag.startWcs,
          current: drag.currentWcs,
          mode: drag.currentWcs.x >= drag.startWcs.x ? 'IN' : 'CROSS',
        });
      }
      return;
    }
    if (!dragRef.current?.active) return;
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const scale = Math.min(rect.width / dragRef.current.startVb.w, rect.height / dragRef.current.startVb.h);
    const dx = (e.clientX - dragRef.current.startX) / scale;
    const dy = (e.clientY - dragRef.current.startY) / scale;
    setVb({
      ...dragRef.current.startVb,
      x: dragRef.current.startVb.x - dx,
      y: dragRef.current.startVb.y - dy,
    });
  };

  const handlePointerUp = (e?: React.PointerEvent<SVGSVGElement>) => {
    if (vertexDragRef.current) {
      const vd = vertexDragRef.current;
      vertexDragRef.current = null;
      setVertexDrag(null);
      commitVertexDrag(vd);
      return;
    }
    if (windowDragRef.current) {
      const drag = windowDragRef.current;
      windowDragRef.current = null;
      setWindowSelect(null);
      if (drag.activated) {
        const mode: WindowSelectMode = drag.currentWcs.x >= drag.startWcs.x ? 'IN' : 'CROSS';
        applySelectionTargets(
          collectWindowTargets(drag.startWcs, drag.currentWcs, mode),
          !!e?.shiftKey
        );
      } else {
        // Simple clic sur le fond : premier plan de la pile superposée
        // (atteignable au Tab) ou désélection si rien n'y est accroché.
        // Un clic dans le vide termine aussi l'édition de sommets en cours.
        clearVertexEdit();
        const candidates = computePickStackAt(drag.startWcs);
        if (candidates.length > 0) {
          setPickStack({ point: drag.startWcs, toleranceMeters: pickToleranceMeters(), candidates, index: 0 });
          onSelect({ kind: candidates[0].kind, id: candidates[0].id });
        } else {
          onSelect(null);
          setPickStack(null);
        }
      }
      return;
    }
    if (openingResizeDrag) {
      const done = openingResizeDrag;
      setOpeningResizeDrag(null);
      if (openingResizeMovedRef.current) {
        if (onResizeOpening) {
          onResizeOpening(done.id, done.widthM);
        } else if (onUpdateOpening) {
          onUpdateOpening(done.id, {
            widthMeters: { value: done.widthM, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
          });
        }
        setTimeout(() => { openingResizeMovedRef.current = false; }, 0);
      }
      return;
    }
    if (openingDrag) {
      const done = openingDrag;
      setOpeningDrag(null);
      if (openingDragMovedRef.current && onMoveOpening) {
        onMoveOpening(
          done.id,
          { x: Number(done.position.x.toFixed(3)), y: Number(done.position.y.toFixed(3)) },
          Number(done.angleRad.toFixed(4))
        );
      }
      if (openingDragMovedRef.current) {
        setTimeout(() => { openingDragMovedRef.current = false; }, 0);
      }
      return;
    }
    if (dragEntity) {
      const moved = Math.hypot(dragEntity.dx, dragEntity.dy) > 0.35;
      if (moved) {
        if (dragEntity.kind === 'ZONE' && onMoveZone) {
          onMoveZone(dragEntity.id, Number(dragEntity.dx.toFixed(2)), Number(dragEntity.dy.toFixed(2)));
        } else if (dragEntity.kind === 'NODE' && onMoveNode) {
          onMoveNode(dragEntity.id, {
            x: Number((dragEntity.originWcs.x + dragEntity.dx).toFixed(2)),
            y: Number((dragEntity.originWcs.y + dragEntity.dy).toFixed(2)),
          });
        }
      }
      setDragEntity(null);
      if (moved) {
        setTimeout(() => { dragEntityMovedRef.current = false; }, 0);
      } else {
        dragEntityMovedRef.current = false;
      }
      return;
    }
    dragRef.current = null;
    if ((tool === 'draw-zone-rect' || tool === 'draw-security-zone') && rectDraggingRef.current && rectStart && cursorWcs) {
      const w = Math.abs(cursorWcs.x - rectStart.x);
      const h = Math.abs(cursorWcs.y - rectStart.y);
      if (w >= 2 && h >= 2) {
        const x1 = Math.min(rectStart.x, cursorWcs.x);
        const x2 = Math.max(rectStart.x, cursorWcs.x);
        const y1 = Math.min(rectStart.y, cursorWcs.y);
        const y2 = Math.max(rectStart.y, cursorWcs.y);
        commitPolygonZone([
          { x: x1, y: y1 },
          { x: x2, y: y1 },
          { x: x2, y: y2 },
          { x: x1, y: y2 },
        ]);
      }
      rectDraggingRef.current = false;
    }
  };

  const zoneFill = (z: Zone): { fill: string; stroke: string; opacity: number } => {
    if (effective.disabledZoneIds.has(z.id)) {
      return { fill: '#EF4444', stroke: '#DC2626', opacity: 0.35 };
    }
    if (symbology === 'CONSTRUCTION_STATUS' || visibility.constructionZones && !visibility.functionalZoning) {
      const rec = progByZone.get(z.id);
      const st = statusById.get(rec?.status ?? 'NOT_STARTED');
      const col = st?.colorHex ?? '#94A3B8';
      return { fill: col, stroke: col, opacity: theme === 'dark' ? 0.34 : 0.28 };
    }
    if (symbology === 'CONSTRUCTION_PROGRESS') {
      const rec = progByZone.get(z.id);
      const col = progressColor(rec?.percentComplete ?? 0);
      return { fill: col, stroke: col, opacity: theme === 'dark' ? 0.34 : 0.28 };
    }
    if (symbology === 'HEATMAP' || visibility.heatmap) {
      const zl = zoneLoadById.get(z.id);
      const col = heatColor(zl?.utilizationPct ?? null);
      return { fill: col, stroke: col, opacity: zl ? 0.42 : 0.14 };
    }
    if (symbology === 'TOPO_COVERAGE') {
      const ts = topoStatusByZone.get(z.id);
      if (ts && ts.totalOverlapM2 > 0.01) return { fill: '#DC2626', stroke: '#B91C1C', opacity: 0.4 };
      if (ts && ts.sharedBoundaryLengthM >= 0.05) return { fill: '#0F766E', stroke: '#115E59', opacity: 0.3 };
      return { fill: '#10B981', stroke: '#059669', opacity: 0.2 };
    }
    if (symbology === 'COMPLIANCE' && complianceSummary) {
      const st = complianceSummary.statusByZone.get(z.id) ?? 'OK';
      if (st === 'CRIT') return { fill: '#E11D48', stroke: '#BE123C', opacity: 0.42 };
      if (st === 'WARN') return { fill: '#F59E0B', stroke: '#B45309', opacity: 0.36 };
      return { fill: '#10B981', stroke: '#047857', opacity: 0.26 };
    }
    if (symbology === 'LOT') {
      const lot = lotById.get(z.lotId ?? '');
      const col = lot?.colorHex ?? '#94A3B8';
      return { fill: col, stroke: col, opacity: project.graphicStyle.zoneFillOpacity };
    }
    if (symbology === 'ACCESS') {
      const col = ACCESS_LABELS[z.accessRestriction]?.color ?? '#64748B';
      return { fill: col, stroke: col, opacity: project.graphicStyle.zoneFillOpacity };
    }
    if (symbology === 'DOMAIN') {
      const cat = catById.get(z.categoryId);
      const col = domainColor(cat?.domain ?? 'CUSTOM');
      return { fill: col, stroke: col, opacity: project.graphicStyle.zoneFillOpacity };
    }
    const cat = catById.get(z.categoryId);
    const col = z.colorOverride ?? cat?.colorHex ?? '#94A3B8';
    return { fill: col, stroke: col, opacity: project.graphicStyle.zoneFillOpacity };
  };

  // Compute live measure readout (supports live rubber-band cursor, perimeter & closed polygon area)
  const measureIsClosed = measureClosed || (tool === 'measure-area' && measurePts.length >= 3);
  const measurePreviewCursor = (tool === 'measure-dist' || tool === 'measure-area') && !measureClosed ? cursorWcs : null;
  const measureMetrics = useMemo(() => {
    if (measurePts.length === 0) return null;
    return computeMeasureMetrics(measurePts, measurePreviewCursor, measureIsClosed);
  }, [measurePts, measurePreviewCursor, measureIsClosed]);
  const measureReadout = measureMetrics && (measureMetrics.segmentLengths.length > 0)
    ? {
        dist: measureMetrics.totalLength,
        perimeter: measureMetrics.perimeter,
        lastSeg: measureMetrics.lastSegment,
        area: measureMetrics.areaM2,
      }
    : null;

  const activeLevel = project.levels.find((l) => l.id === activeLevelId);
  const scaleMeters = vb.w > 220 ? 50 : vb.w > 100 ? 20 : vb.w > 40 ? 10 : 5;

  // Mode édition de sommets (double-clic) : cible + géométrie éditable courantes.
  const editingZone = editingZoneId ? (project.zones.find((z) => z.id === editingZoneId) ?? null) : null;
  const editingZoneInfo = editingZone ? getEditableZoneContour(editingZone, geomById) : null;
  const editingFlowLine = editingFlowLineId ? ((project.drawnFlowLines ?? []).find((f) => f.id === editingFlowLineId) ?? null) : null;
  const zoneVertexDrag = vertexDrag?.target === 'ZONE' && editingZone && vertexDrag.id === editingZone.id ? vertexDrag : null;
  const flowVertexDrag = vertexDrag?.target === 'FLOW_LINE' && editingFlowLine && vertexDrag.id === editingFlowLine.id ? vertexDrag : null;
  // Poignées dimensionnées en pixels écran (~16 px) : toujours visibles et
  // saisissables, quel que soient le zoom et l'échelle du plan importé.
  const svgRectForHandles = svgRef.current?.getBoundingClientRect();
  // Pixels écran par mètre au zoom courant (même mesure que clientToWcs) :
  // sert à dimensionner les traits en pixels constants, comme AutoCAD.
  // Rect approx. au premier paint (avant montage du SVG).
  const pxPerMeter = (() => {
    const rw = svgRectForHandles?.width ?? 1400;
    const rh = svgRectForHandles?.height ?? 900;
    if (!(rw > 0) || !(rh > 0) || !(vb.w > 0) || !(vb.h > 0)) return 0;
    return Math.min(rw / vb.w, rh / vb.h);
  })();
  const vertexHandleHalf = vertexHandleHalfSize(vb.w, vb.h, svgRectForHandles?.width ?? 0, svgRectForHandles?.height ?? 0);
  // Glyphe d'accrochage dimensionné en pixels écran (même échelle que les
  // poignées) : toujours visible, au tracé comme en édition de sommets.
  const snapMarkerScale = Math.max(0.08, vertexHandleHalf * 0.95);

  return (
    <div className="relative flex-1 min-w-0 h-full overflow-hidden studio-canvas-bg select-none">
      {useCanvasBg && visibility.dwgGeometry && (
        <canvas ref={bgCanvasRef} className="absolute inset-0 w-full h-full block" style={{ pointerEvents: 'none' }} aria-hidden="true" />
      )}
      {/* Main Native Vector SVG Canvas */}
      <svg
        ref={svgRef}
        viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
        preserveAspectRatio="xMidYMid meet"
        className={`w-full h-full block ${tool === 'pan' ? 'cursor-grab active:cursor-grabbing' : isDrawingTool || tool === 'add-node' || tool === 'place-bhs' || tool === 'window-select' || (tool.startsWith('measure') || tool === 'add-opening') ? 'cursor-crosshair' : 'cursor-default'}`}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => { handlePointerUp(); setCursorWcs(null); }}
        onContextMenu={(e) => e.preventDefault()}
        onDoubleClick={() => {
          if (tool === 'draw-zone-poly' && draftPts.length >= 3) commitPolygonZone(draftPts);
          else if (tool === 'draw-flow-line' && draftPts.length >= 2) commitFlowLine(draftPts);
          else if (tool === 'split-zone' && splitPts.length >= 2) commitSplitPolyline();
        }}
      >
        <defs>
          <filter id="kjl-glow" x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="1.1" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <marker id="kjl-arrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4.2" markerHeight="4.2" orient="auto-start-reverse">
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill={theme === 'dark' ? '#94A3B8' : '#475569'} />
          </marker>
          <marker id="kjl-fl-mid-arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="3.8" markerHeight="3.8" orient="auto">
            <path d="M 1 1.5 L 9 5 L 1 8.5 L 3 5 Z" fill={theme === 'dark' ? '#F8FAFC' : '#0F172A'} />
          </marker>
          <pattern id="kjl-cad-grid" width="20" height="20" patternUnits="userSpaceOnUse">
            <path d="M 20 0 L 0 0 0 20" fill="none" stroke={theme === 'dark' ? 'rgba(148,163,184,0.13)' : 'rgba(100,116,139,0.09)'} strokeWidth="0.25" />
          </pattern>
          <pattern id="kjl-security-hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="4" stroke="#EF4444" strokeWidth={strokeWorldForPx(1.1, pxPerMeter)} strokeOpacity="0.38" />
          </pattern>
        </defs>

        {/* Subtle CAD Drafting Grid */}
        {visibility.grid && (
          <rect x={vb.x - 100} y={vb.y - 100} width={vb.w + 200} height={vb.h + 200} fill="url(#kjl-cad-grid)" pointerEvents="none" />
        )}

        {/* Layer 1: Read-only Architectural / CAD Background Entities */}
        {visibility.dwgGeometry && !useCanvasBg && (
          <g
            opacity={project.graphicStyle.backgroundOpacity}
            pointerEvents="none"
            shapeRendering={levelBgGeoms.length > 400 ? 'optimizeSpeed' : undefined}
          >
            {levelBgGeoms.map((g: EntityGeometry) => {
              const isSelGeom = selectedIds.has(`GEOMETRY:${g.id}`);
              const inPickStack = !isSelGeom && !!pickGeomIds && pickGeomIds.has(g.id);
              if (!isSelGeom && !inPickStack && !bboxVisibleInView(g.bbox, svgVisibleRect)) return null;
              if (g.entityType === 'BlockReference') {
                if (expandedInsertRoots.has(g.dwgHandle)) return null;
                // Définition absente (mode rapide / plafond / DXF filtré) :
                // petit repère orienté borné en mètres et en pixels écran.
                const sz = blockMarkerSizeWorld(pxPerMeter);
                if (sz * pxPerMeter < 1.5 && !isSelGeom && !inPickStack) return null;
                const rotDeg = Number(g.attributes?.BLOCK_ROTATION_DEG ?? 0);
                return (
                  <rect
                    key={g.id}
                    x={-sz / 2}
                    y={-sz / 2}
                    width={sz}
                    height={sz}
                    transform={`translate(${g.centroid.x} ${-g.centroid.y}) rotate(${(-rotDeg).toFixed(1)})`}
                    fill="none"
                    stroke={isSelGeom ? (theme === 'dark' ? '#38BDF8' : '#0284C7') : inPickStack ? '#F59E0B' : readableCadStrokeColor(g.trueColorHex, theme)}
                    strokeWidth={cadStrokeWidthWorld(g.lineWeight, pxPerMeter, isSelGeom ? 1.4 : 0.5, isSelGeom ? 2.8 : 1.4)}
                    opacity={isSelGeom || inPickStack ? 1 : theme === 'dark' ? 0.78 : 0.55}
                    pointerEvents="none"
                  />
                );
              }
              return (
                <path
                  key={g.id}
                  d={g.svgPath}
                  fill="none"
                  stroke={isSelGeom ? (theme === 'dark' ? '#38BDF8' : '#0284C7') : inPickStack ? '#F59E0B' : readableCadStrokeColor(g.trueColorHex, theme)}
                  strokeWidth={isSelGeom ? cadStrokeWidthWorld(g.lineWeight, pxPerMeter, 1.8, 3.4) : inPickStack ? cadStrokeWidthWorld(g.lineWeight, pxPerMeter, 1.4, 2.8) : cadStrokeWidthWorld(g.lineWeight, pxPerMeter, 0.7, 2.2)}
                  strokeDasharray={isSelGeom ? undefined : inPickStack ? `${strokeWorldForPx(5, pxPerMeter)} ${strokeWorldForPx(3, pxPerMeter)}` : g.dashArray}
                  opacity={isSelGeom || inPickStack ? 1 : g.opacity ?? (theme === 'dark' ? 0.98 : 0.92)}
                />
              );
            })}
          </g>
        )}

        {/* Layer 2: Functional / Construction / Heatmap Zones */}
        {(visibility.functionalZoning || visibility.constructionZones || visibility.heatmap) && (
          <g>
            {levelZones.map((z) => {
              const st = zoneFill(z);
              const isSel = selectedIds.has(`ZONE:${z.id}`);
              const isHov = hoverZone?.id === z.id;
              const isClosedInScn = effective.disabledZoneIds.has(z.id);
              const firstG = geomById.get(z.geometryRefs[0]);
              const cx = firstG?.centroid.x ?? 0;
              const cy = -(firstG?.centroid.y ?? 0);
              const rec = progByZone.get(z.id);
              const isAir = isAirsideZone(z, catById);
              const isLand = !isAir;
              const badge = getRequiredSecurityBadgeForZone(z, catById);
              const domainMuted =
                domainFilter === 'AIRSIDE'
                  ? !isAir
                  : domainFilter === 'LANDSIDE'
                    ? !isLand
                    : false;
              const badgeMuted =
                badgeTierFilter !== 'ALL' && badge.tier !== badgeTierFilter;
              const muted = domainMuted || badgeMuted;
              const isDraggingThisZone = dragEntity?.kind === 'ZONE' && dragEntity.id === z.id;
              const zoneTransform = isDraggingThisZone
                ? `translate(${dragEntity.dx}, ${-dragEntity.dy})`
                : undefined;

              return (
                <g
                  key={z.id}
                  opacity={muted ? 0.14 : 1}
                  transform={zoneTransform}
                  onMouseEnter={() => setHoverZone(z)}
                  onMouseLeave={() => setHoverZone(null)}
                  onPointerDown={(e) => {
                    if (tool !== 'select' || !onMoveZone || !mouseMoveEnabled || editingZoneId === z.id || e.button !== 0) return;
                    const pt = clientToWcs(e.clientX, e.clientY);
                    if (!pt) return;
                    e.stopPropagation();
                    dragEntityMovedRef.current = false;
                    setDragEntity({
                      kind: 'ZONE',
                      id: z.id,
                      startWcs: pt,
                      originWcs: firstG?.centroid ?? pt,
                      dx: 0,
                      dy: 0,
                    });
                  }}
                  onClick={(e) => {
                    if (pmrPanelOpen && pmrPickTarget) {
                      e.stopPropagation();
                      if (pmrPickTarget === 'from') {
                        setPmrFromZoneId(z.id);
                        setPmrPickTarget('to');
                      } else {
                        setPmrToZoneId(z.id);
                        setPmrPickTarget(null);
                      }
                      return;
                    }
                    if (tool !== 'select') return;
                    e.stopPropagation();
                    if (dragEntityMovedRef.current) return;
                    onSelect({ kind: 'ZONE', id: z.id }, e.shiftKey);
                    if (e.shiftKey) setPickStack(null); // sélection multiple : pas de cyclage
                    else registerPickSelection({ kind: 'ZONE', id: z.id }, e);
                  }}
                  onDoubleClick={(e) => {
                    if (tool !== 'select') return;
                    e.stopPropagation();
                    enterZoneEdit(z);
                  }}
                  className={`${isDraggingThisZone ? 'cursor-grabbing' : tool === 'select' && onMoveZone && mouseMoveEnabled ? 'cursor-grab' : 'cursor-pointer'} transition-opacity`}
                >
                  {z.geometryRefs.map((ref) => {
                    const g = geomById.get(ref);
                    if (!g) return null;
                    const thisZoneEditInfo = editingZoneId === z.id ? getEditableZoneContour(z, geomById) : null;
                    const thisZoneVertexDrag = vertexDrag?.target === 'ZONE' && vertexDrag.id === z.id ? vertexDrag : null;
                    const thisZonePreviewD = thisZoneEditInfo && thisZoneVertexDrag
                      ? contourToSvgPath({ closed: true, vertices: effectiveZoneVertices(thisZoneEditInfo, thisZoneVertexDrag) })
                      : null;
                    const hideSelRestriction = isSel && !showSelectedZoneRestrictions;
                    const isSecZone =
                      !hideSelRestriction &&
                      visibility.securityZones &&
                      (z.accessRestriction === 'SECURITY_RESTRICTED' || z.accessRestriction === 'FORBIDDEN');
                    return (
                      <React.Fragment key={ref}>
                        <path
                          d={ref === thisZoneEditInfo?.geometry.id && thisZonePreviewD ? thisZonePreviewD : g.svgPath}
                          fill={st.fill}
                          fillOpacity={isSel ? Math.min(0.62, st.opacity + 0.24) : isHov ? st.opacity + 0.12 : st.opacity}
                          fillRule={g.fillRule}
                          stroke={isSel ? (theme === 'dark' ? '#38BDF8' : '#0284C7') : isClosedInScn || isSecZone ? '#EF4444' : badgeTierFilter !== 'ALL' && !badgeMuted ? badge.accentHex : st.stroke}
                          strokeWidth={strokeWorldForPx(isSel ? 2.2 : isDraggingThisZone ? 2.0 : badgeTierFilter !== 'ALL' && !badgeMuted ? 1.6 : isClosedInScn || isSecZone ? 1.4 : 1.1, pxPerMeter)}
                          strokeDasharray={isClosedInScn ? `${strokeWorldForPx(9, pxPerMeter)} ${strokeWorldForPx(5, pxPerMeter)}` : isSecZone ? `${strokeWorldForPx(10, pxPerMeter)} ${strokeWorldForPx(5, pxPerMeter)}` : undefined}
                        />
                        {isSecZone && (
                          <path
                            d={g.svgPath}
                            fill="url(#kjl-security-hatch)"
                            fillRule={g.fillRule}
                            pointerEvents="none"
                            opacity={0.75}
                          />
                        )}
                      </React.Fragment>
                    );
                  })}
                  {visibility.labels && (
                    <text
                      x={cx}
                      y={visibility.areaLabels ? cy - 0.8 : cy + 0.4}
                      textAnchor="middle"
                      fontSize={z.areaMeters2 > 450 ? 2.6 : 2.0}
                      fontWeight={700}
                      fontFamily="var(--font-mono)"
                      fill={theme === 'dark' ? '#F8FAFC' : '#0F172A'}
                      stroke={theme === 'dark' ? 'rgba(5,10,20,0.9)' : 'rgba(255,255,255,0.75)'}
                      strokeWidth={0.45}
                      paintOrder="stroke"
                      pointerEvents="none"
                    >
                      {z.code}
                    </text>
                  )}
                  {visibility.areaLabels && (
                    <text
                      x={cx}
                      y={cy + 2.1}
                      textAnchor="middle"
                      fontSize={1.7}
                      fontFamily="var(--font-mono)"
                      fill={theme === 'dark' ? '#CBD5E1' : '#475569'}
                      stroke={theme === 'dark' ? 'rgba(5,10,20,0.85)' : 'rgba(255,255,255,0.65)'}
                      strokeWidth={0.32}
                      paintOrder="stroke"
                      pointerEvents="none"
                    >
                      {visibility.constructionZones && !visibility.functionalZoning
                        ? `${rec?.percentComplete ?? 0}%`
                        : `${Math.round(z.areaMeters2)} m²`}
                    </text>
                  )}
                  {/* Direct Airside Alpha/Bravo/Charlie Badge Chip on Zone */}
                  {visibility.securityZones && badge.tier !== 'LANDSIDE_PUBLIC' && !(isSel && !showSelectedZoneRestrictions) && !muted && (
                    <g
                      pointerEvents="none"
                      transform={`translate(${cx + (visibility.labels ? (z.areaMeters2 > 450 ? 7.2 : 5.4) : 0)}, ${cy - (visibility.areaLabels ? 1.8 : 0.8)})`}
                    >
                      <rect
                        x={-2.0}
                        y={-1.85}
                        width={4.0}
                        height={3.2}
                        rx={0.75}
                        fill={badge.accentHex}
                        stroke={theme === 'dark' ? '#0F172A' : '#FFFFFF'}
                        strokeWidth={0.45}
                      />
                      <text
                        x={0}
                        y={0.45}
                        textAnchor="middle"
                        fontSize={1.95}
                        fontWeight={900}
                        fontFamily="var(--font-mono)"
                        fill="#FFFFFF"
                      >
                        {badge.code}
                      </text>
                      {z.securityBadgeOverride && (
                        <circle
                          cx={1.8}
                          cy={-1.6}
                          r={0.65}
                          fill="#FACC15"
                          stroke={theme === 'dark' ? '#0F172A' : '#FFFFFF'}
                          strokeWidth={0.25}
                        />
                      )}
                    </g>
                  )}
                  {isSel && showSelectedZoneRestrictions && !muted && (
                    <g pointerEvents="none" transform={`translate(${cx}, ${cy + (visibility.areaLabels ? 4.4 : 2.6)})`}>
                      <rect
                        x={isAir ? -6.8 : -6.6}
                        y={-1.4}
                        width={isAir ? 13.6 : 13.2}
                        height={2.5}
                        rx={0.6}
                        fill={badge.accentHex}
                      />
                      <text
                        x={0}
                        y={0.35}
                        textAnchor="middle"
                        fontSize={1.38}
                        fontWeight={700}
                        fontFamily="var(--font-mono)"
                        fill="#FFFFFF"
                      >
                        {badge.tier === 'LANDSIDE_PUBLIC' ? 'LANDSIDE' : `${badge.code} · ${badge.tier.replace('AIRSIDE_', '')}`}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </g>
        )}

        {/* TopoTwin overlay : empreintes exactes des recouvrements + frontières partagées */}
        {symbology === 'TOPO_COVERAGE' && topoReport && (
          <g pointerEvents="none">
            {topoReport.overlaps.flatMap((o) =>
              o.polygons.map((poly, pi) => (
                <path
                  key={`topo-ovl-${o.zoneAId}-${o.zoneBId}-${pi}`}
                  d={poly.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${(-p.y).toFixed(2)}`).join(' ') + ' Z'}
                  fill="url(#kjl-security-hatch)"
                  fillOpacity={0.9}
                  stroke="#DC2626"
                  strokeWidth={Math.max(0.3, vb.w * 0.004)}
                  strokeDasharray={`${Math.max(0.6, vb.w * 0.012)} ${Math.max(0.4, vb.w * 0.008)}`}
                />
              ))
            )}
            {topoReport.sharedBoundaries
              .filter((s) => s.segments.length > 0)
              .flatMap((s, si) =>
                s.segments.map(([p1, p2], pi) => (
                  <line
                    key={`topo-bnd-${s.zoneAId}-${s.zoneBId}-${si}-${pi}`}
                    x1={p1.x} y1={-p1.y} x2={p2.x} y2={-p2.y}
                    stroke="#0F766E"
                    strokeWidth={Math.max(0.35, vb.w * 0.005)}
                    strokeLinecap="round"
                    opacity={0.95}
                  />
                ))
              )}
            {/* Openings détectées non encore enregistrées : tirets ambre */}
            {(topoOpenings ?? [])
              .filter((cand) => !openingCandidateMatchesStored(cand, project.openings ?? []))
              .map((cand, ci) => {
                const angle = cand.angleRad ?? 0;
                const half = Math.max(0.3, (cand.widthMeters.value ?? 1.2) / 2);
                const dx = Math.cos(angle) * half;
                const dy = Math.sin(angle) * half;
                return (
                  <line
                    key={`topo-opening-cand-${cand.zoneAId}-${cand.zoneBId}-${ci}`}
                    x1={cand.position.x - dx} y1={-(cand.position.y - dy)}
                    x2={cand.position.x + dx} y2={-(cand.position.y + dy)}
                    stroke="#D97706"
                    strokeWidth={Math.max(0.45, vb.w * 0.006)}
                    strokeDasharray={`${Math.max(0.5, vb.w * 0.01)} ${Math.max(0.35, vb.w * 0.007)}`}
                    strokeLinecap="round"
                    pointerEvents="none"
                  />
                );
              })}
          </g>
        )}

        {/* Baies & Ouvertures enregistrées : visibles dans toutes les symbologies (ou via toggle dans la fenêtre Baies) */}
        {(symbology === 'TOPO_COVERAGE' || showOpeningsAllModes || openingsPanelOpen || tool === 'add-opening') && (
          <g>
            {/* Guides de pose interactive (frontières partagées + contours façades) */}
            {tool === 'add-opening' && (
              <g pointerEvents="none">
                {levelZones.map((z) =>
                  z.geometryRefs.map((ref) => {
                    const g = geomById.get(ref);
                    if (!g?.svgPath) return null;
                    return (
                      <path
                        key={`op-contour-guide-${z.id}-${ref}`}
                        d={g.svgPath}
                        fill="none"
                        stroke="#06B6D4"
                        strokeWidth={Math.max(0.22, vb.w * 0.0028)}
                        strokeDasharray={`${Math.max(0.6, vb.w * 0.01)} ${Math.max(0.5, vb.w * 0.007)}`}
                        opacity={0.55}
                      />
                    );
                  })
                )}
                {(topoReport?.sharedBoundaries ?? []).flatMap((s, si) =>
                  s.segments.map(([p1, p2], pi) => (
                    <line
                      key={`op-shared-guide-${si}-${pi}`}
                      x1={p1.x} y1={-p1.y} x2={p2.x} y2={-p2.y}
                      stroke="#14B8A6"
                      strokeWidth={Math.max(0.55, vb.w * 0.0065)}
                      strokeLinecap="round"
                      opacity={0.8}
                    />
                  ))
                )}
                {openingHoverPreview && (() => {
                  const sPx = (n: number) => strokeWorldForPx(n, pxPerMeter);
                  const angle = openingHoverPreview.angleRad;
                  const cosA = Math.cos(angle);
                  const sinA = Math.sin(angle);
                  const half = Math.max(0.35, openingPlacementPreset.widthMeters / 2);
                  const dx = cosA * half;
                  const dy = sinA * half;
                  const tickHalf = sPx(5.5);
                  const nx = -sinA;
                  const ny = -cosA;
                  const p1x = openingHoverPreview.position.x - dx;
                  const p1y = -(openingHoverPreview.position.y - dy);
                  const p2x = openingHoverPreview.position.x + dx;
                  const p2y = -(openingHoverPreview.position.y + dy);
                  const meta = OPENING_KIND_META[openingPlacementPreset.kind];
                  const labelText = `${openingPlacementPreset.widthMeters.toFixed(2)}m · ${openingHoverPreview.isSharedBoundary ? (lang === 'fr' ? 'paroi' : 'wall') : (lang === 'fr' ? 'façade' : 'facade')}`;
                  const labelDist = sPx(18) + Math.abs(sinA) * sPx(18);
                  const lx = openingHoverPreview.position.x - nx * labelDist;
                  const ly = -openingHoverPreview.position.y - ny * labelDist;
                  const pillW = Math.max(sPx(68), sPx(labelText.length * 6.1 + 12));
                  const pillH = sPx(16);
                  return (
                    <g pointerEvents="none">
                      <line
                        x1={p1x}
                        y1={p1y}
                        x2={p2x}
                        y2={p2y}
                        stroke={meta.colorHex}
                        strokeWidth={sPx(2.4)}
                        strokeLinecap="round"
                        opacity={0.95}
                      />
                      <line
                        x1={p1x - nx * tickHalf}
                        y1={p1y - ny * tickHalf}
                        x2={p1x + nx * tickHalf}
                        y2={p1y + ny * tickHalf}
                        stroke={meta.colorHex}
                        strokeWidth={sPx(1.8)}
                        strokeLinecap="round"
                      />
                      <line
                        x1={p2x - nx * tickHalf}
                        y1={p2y - ny * tickHalf}
                        x2={p2x + nx * tickHalf}
                        y2={p2y + ny * tickHalf}
                        stroke={meta.colorHex}
                        strokeWidth={sPx(1.8)}
                        strokeLinecap="round"
                      />
                      <circle
                        cx={openingHoverPreview.position.x}
                        cy={-openingHoverPreview.position.y}
                        r={sPx(3.0)}
                        fill={meta.colorHex}
                        stroke="#FFFFFF"
                        strokeWidth={sPx(1.2)}
                      />
                      <rect
                        x={lx - pillW / 2}
                        y={ly - pillH / 2}
                        width={pillW}
                        height={pillH}
                        rx={sPx(4)}
                        fill={theme === 'dark' ? 'rgba(7, 12, 22, 0.92)' : 'rgba(255, 255, 255, 0.95)'}
                        stroke={meta.colorHex}
                        strokeWidth={sPx(1.1)}
                      />
                      <text
                        x={lx}
                        y={ly}
                        fontSize={sPx(9.5)}
                        fontWeight={700}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill={meta.colorHex}
                        className="font-mono select-none"
                      >
                        {labelText}
                      </text>
                    </g>
                  );
                })()}
              </g>
            )}

            {/* Glyphes architecturaux des baies enregistrées + poignées de redimensionnement */}
            {(project.openings ?? [])
              .filter((op) => op.levelId === activeLevelId)
              .map((op: Opening) => {
                const sPx = (n: number) => strokeWorldForPx(n, pxPerMeter);
                const liveMove = openingDrag && openingDrag.id === op.id ? openingDrag : null;
                const liveResize = openingResizeDrag && openingResizeDrag.id === op.id ? openingResizeDrag : null;
                const pos = liveMove ? liveMove.position : op.position;
                const angle = liveMove ? liveMove.angleRad : (op.angleRad ?? 0);
                const widthM = liveResize ? liveResize.widthM : (op.widthMeters?.value ?? 1.2);
                const hasDeclaredWidth = liveResize !== null || (op.widthMeters?.value !== null && op.widthMeters?.value !== undefined);
                const half = Math.max(0.28, widthM / 2);
                const cosA = Math.cos(angle);
                const sinA = Math.sin(angle);
                const dx = cosA * half;
                const dy = sinA * half;
                // Unit tangent (along bay) and unit normal (toward door swing side) in SVG Y-down space
                const tx = cosA;
                const ty = -sinA;
                const nx = -sinA;
                const ny = -cosA;
                const tickHalf = sPx(5.5);
                const meta = OPENING_KIND_META[op.kind] ?? OPENING_KIND_META.UNKNOWN;
                const isSelOp = selectedIds.has(`OPENING:${op.id}`) || !!liveMove || !!liveResize;
                const baseStroke = isSelOp ? '#0284C7' : meta.colorHex;
                const pmrWarn = hasDeclaredWidth && widthM < PMR_MIN_CLEAR_WIDTH_M;

                const mx = pos.x;
                const my = -pos.y;
                const p1x = mx - dx;
                const p1y = my + dy;
                const p2x = mx + dx;
                const p2y = my - dy;

                // Resize grips sit cleanly OUTSIDE the jambs so they never cover the door/bay symbol
                const handleOutset = sPx(12);
                const h1x = p1x - tx * handleOutset;
                const h1y = p1y - ty * handleOutset;
                const h2x = p2x + tx * handleOutset;
                const h2y = p2y + ty * handleOutset;
                const gripR = sPx(3.6);

                // Label badge sits strictly opposite the door swing arc so it never collides with arc or grips
                const labelText = `${op.code} ${hasDeclaredWidth ? `${widthM.toFixed(2)}m` : '?'}`;
                const labelDist = sPx(17) + Math.abs(sinA) * sPx(18);
                const lx = mx - nx * labelDist;
                const ly = my - ny * labelDist;
                const pillW = Math.max(sPx(54), sPx(labelText.length * 6.0 + 12));
                const pillH = sPx(15.5);

                // Double-leaf door for wide openings (>= 1.60m), single-leaf quarter circle otherwise
                const isDoubleDoor = widthM >= 1.6;
                const leafR = isDoubleDoor ? half : half * 2;
                const sasHalfDepth = sPx(5.5);

                return (
                  <g
                    key={`opening-glyph-${op.id}`}
                    className={onMoveOpening ? (liveMove ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-pointer'}
                    onPointerDown={(e) => {
                      if (e.button !== 0 || tool === 'add-opening') return;
                      e.stopPropagation();
                      if (onMoveOpening) {
                        openingDragMovedRef.current = false;
                        setOpeningDrag({ id: op.id, position: op.position, angleRad: op.angleRad ?? 0 });
                      }
                    }}
                    onClick={(e) => {
                      if (tool === 'add-opening') return;
                      e.stopPropagation();
                      if (openingDragMovedRef.current || openingResizeMovedRef.current) return;
                      onSelect({ kind: 'OPENING', id: op.id });
                      setOpeningsPanelOpen(true);
                    }}
                  >
                    {/* Generous invisible hit strip along the bay */}
                    <line
                      x1={p1x} y1={p1y} x2={p2x} y2={p2y}
                      stroke="transparent"
                      strokeWidth={sPx(18)}
                      pointerEvents="stroke"
                    />
                    {/* Crisp wall break mask sized in screen pixels */}
                    <line
                      x1={p1x} y1={p1y} x2={p2x} y2={p2y}
                      stroke={theme === 'dark' ? '#070C16' : '#F8FAFC'}
                      strokeWidth={sPx(4.5)}
                      strokeLinecap="butt"
                      pointerEvents="none"
                      opacity={0.95}
                    />
                    {/* Kind-specific architectural symbol */}
                    {op.kind === 'DOOR' && (
                      isDoubleDoor ? (
                        <g pointerEvents="none">
                          {/* Soft swing sweep fill */}
                          <path
                            d={`M ${p1x} ${p1y} L ${p1x + nx * leafR} ${p1y + ny * leafR} A ${leafR} ${leafR} 0 0 1 ${mx} ${my} Z`}
                            fill={baseStroke}
                            fillOpacity={isSelOp ? 0.13 : 0.07}
                            stroke="none"
                          />
                          <path
                            d={`M ${p2x} ${p2y} L ${p2x + nx * leafR} ${p2y + ny * leafR} A ${leafR} ${leafR} 0 0 0 ${mx} ${my} Z`}
                            fill={baseStroke}
                            fillOpacity={isSelOp ? 0.13 : 0.07}
                            stroke="none"
                          />
                          {/* Swing arcs */}
                          <path
                            d={`M ${p1x + nx * leafR} ${p1y + ny * leafR} A ${leafR} ${leafR} 0 0 1 ${mx} ${my}`}
                            fill="none"
                            stroke={baseStroke}
                            strokeWidth={sPx(1.1)}
                            strokeDasharray={isSelOp ? `${sPx(4)} ${sPx(2)}` : `${sPx(3)} ${sPx(2.5)}`}
                          />
                          <path
                            d={`M ${p2x + nx * leafR} ${p2y + ny * leafR} A ${leafR} ${leafR} 0 0 0 ${mx} ${my}`}
                            fill="none"
                            stroke={baseStroke}
                            strokeWidth={sPx(1.1)}
                            strokeDasharray={isSelOp ? `${sPx(4)} ${sPx(2)}` : `${sPx(3)} ${sPx(2.5)}`}
                          />
                          {/* Crisp door leaves */}
                          <line
                            x1={p1x} y1={p1y}
                            x2={p1x + nx * leafR} y2={p1y + ny * leafR}
                            stroke={baseStroke}
                            strokeWidth={sPx(1.8)}
                            strokeLinecap="round"
                          />
                          <line
                            x1={p2x} y1={p2y}
                            x2={p2x + nx * leafR} y2={p2y + ny * leafR}
                            stroke={baseStroke}
                            strokeWidth={sPx(1.8)}
                            strokeLinecap="round"
                          />
                        </g>
                      ) : (
                        <g pointerEvents="none">
                          <path
                            d={`M ${p1x} ${p1y} L ${p1x + nx * leafR} ${p1y + ny * leafR} A ${leafR} ${leafR} 0 0 1 ${p2x} ${p2y} Z`}
                            fill={baseStroke}
                            fillOpacity={isSelOp ? 0.13 : 0.07}
                            stroke="none"
                          />
                          <path
                            d={`M ${p1x + nx * leafR} ${p1y + ny * leafR} A ${leafR} ${leafR} 0 0 1 ${p2x} ${p2y}`}
                            fill="none"
                            stroke={baseStroke}
                            strokeWidth={sPx(1.1)}
                            strokeDasharray={isSelOp ? `${sPx(4)} ${sPx(2)}` : `${sPx(3)} ${sPx(2.5)}`}
                          />
                          <line
                            x1={p1x} y1={p1y}
                            x2={p1x + nx * leafR} y2={p1y + ny * leafR}
                            stroke={baseStroke}
                            strokeWidth={sPx(1.8)}
                            strokeLinecap="round"
                          />
                        </g>
                      )
                    )}
                    {op.kind === 'AIRLOCK_SAS' && (
                      <polygon
                        points={`${p1x - nx * sasHalfDepth},${p1y - ny * sasHalfDepth} ${p2x - nx * sasHalfDepth},${p2y - ny * sasHalfDepth} ${p2x + nx * sasHalfDepth},${p2y + ny * sasHalfDepth} ${p1x + nx * sasHalfDepth},${p1y + ny * sasHalfDepth}`}
                        fill={baseStroke}
                        fillOpacity={isSelOp ? 0.22 : 0.16}
                        stroke={baseStroke}
                        strokeWidth={sPx(1.5)}
                        pointerEvents="none"
                      />
                    )}
                    {/* Main bay threshold bar */}
                    <line
                      x1={p1x} y1={p1y} x2={p2x} y2={p2y}
                      stroke={baseStroke}
                      strokeWidth={sPx(isSelOp ? 2.4 : 1.9)}
                      strokeDasharray={
                        op.kind === 'PASSAGE'
                          ? `${sPx(5)} ${sPx(3)}`
                          : op.kind === 'BAGGAGE_PASS'
                            ? `${sPx(3)} ${sPx(2)}`
                            : undefined
                      }
                      strokeLinecap="round"
                      pointerEvents="none"
                    />
                    {/* Crisp jamb ticks */}
                    <line
                      x1={p1x - nx * tickHalf} y1={p1y - ny * tickHalf}
                      x2={p1x + nx * tickHalf} y2={p1y + ny * tickHalf}
                      stroke={baseStroke}
                      strokeWidth={sPx(1.8)}
                      strokeLinecap="round"
                      pointerEvents="none"
                    />
                    <line
                      x1={p2x - nx * tickHalf} y1={p2y - ny * tickHalf}
                      x2={p2x + nx * tickHalf} y2={p2y + ny * tickHalf}
                      stroke={baseStroke}
                      strokeWidth={sPx(1.8)}
                      strokeLinecap="round"
                      pointerEvents="none"
                    />
                    {/* Security checkpoint center marker */}
                    {op.kind === 'SECURITY_CHECKPOINT' && (
                      <circle
                        cx={mx}
                        cy={my}
                        r={sPx(3.6)}
                        fill={theme === 'dark' ? '#070C16' : '#FFFFFF'}
                        stroke={baseStroke}
                        strokeWidth={sPx(1.5)}
                        pointerEvents="none"
                      />
                    )}
                    {/* Compact readable tag offset opposite the swing arc */}
                    {(isSelOp || openingsPanelOpen || !!liveResize) && (
                      <g pointerEvents="none">
                        <rect
                          x={lx - pillW / 2}
                          y={ly - pillH / 2}
                          width={pillW}
                          height={pillH}
                          rx={sPx(4)}
                          fill={theme === 'dark' ? 'rgba(7, 12, 22, 0.90)' : 'rgba(255, 255, 255, 0.94)'}
                          stroke={pmrWarn ? '#E11D48' : baseStroke}
                          strokeWidth={sPx(1.1)}
                          strokeOpacity={isSelOp ? 0.95 : 0.65}
                        />
                        <text
                          x={lx}
                          y={ly}
                          fontSize={sPx(9.5)}
                          fontWeight={700}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fill={pmrWarn ? '#E11D48' : theme === 'dark' ? '#E2E8F0' : '#0F172A'}
                          className="font-mono select-none"
                        >
                          {labelText}
                        </text>
                      </g>
                    )}
                    {/* Precision resize grips offset OUTSIDE the jambs when selected */}
                    {isSelOp && (onResizeOpening || onUpdateOpening) && (
                      <>
                        {/* Subtle leader stems connecting grips to jambs */}
                        <line
                          x1={p1x} y1={p1y} x2={h1x} y2={h1y}
                          stroke="#0284C7"
                          strokeWidth={sPx(1.1)}
                          strokeOpacity={0.75}
                          pointerEvents="none"
                        />
                        <line
                          x1={p2x} y1={p2y} x2={h2x} y2={h2y}
                          stroke="#0284C7"
                          strokeWidth={sPx(1.1)}
                          strokeOpacity={0.75}
                          pointerEvents="none"
                        />
                        {/* Visible slim grips */}
                        <circle
                          cx={h1x} cy={h1y} r={gripR}
                          fill="#FFFFFF"
                          stroke="#0284C7"
                          strokeWidth={sPx(1.6)}
                          pointerEvents="none"
                        />
                        <circle cx={h1x} cy={h1y} r={sPx(1.2)} fill="#0284C7" pointerEvents="none" />
                        <circle
                          cx={h2x} cy={h2y} r={gripR}
                          fill="#FFFFFF"
                          stroke="#0284C7"
                          strokeWidth={sPx(1.6)}
                          pointerEvents="none"
                        />
                        <circle cx={h2x} cy={h2y} r={sPx(1.2)} fill="#0284C7" pointerEvents="none" />
                        {/* Generous invisible hit targets */}
                        <circle
                          cx={h1x} cy={h1y} r={sPx(10)}
                          fill="transparent"
                          className="cursor-ew-resize"
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            openingResizeMovedRef.current = false;
                            setOpeningResizeDrag({ id: op.id, widthM });
                          }}
                        />
                        <circle
                          cx={h2x} cy={h2y} r={sPx(10)}
                          fill="transparent"
                          className="cursor-ew-resize"
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            openingResizeMovedRef.current = false;
                            setOpeningResizeDrag({ id: op.id, widthM });
                          }}
                        />
                      </>
                    )}
                  </g>
                );
              })}
          </g>
        )}

        {/* Parcours PMR / évacuation calculé */}
        {pmrPanelOpen && pmrPathResult && (() => {
          const pts: Point2D[] = [];
          const opById = new Map((project.openings ?? []).map((o) => [o.id, o]));
          const zById = new Map(project.zones.map((z) => [z.id, z]));
          const zCenter = (zid: string): Point2D | null => {
            const z = zById.get(zid);
            if (!z) return null;
            const g = z.geometryRefs.map((r) => geomById.get(r)).find(Boolean);
            return g ? g.centroid : null;
          };
          for (let i = 0; i < pmrPathResult.zonePath.length; i++) {
            const zid = pmrPathResult.zonePath[i];
            if (zid !== PMR_EXTERIOR) {
              const c = zCenter(zid);
              if (c) pts.push(c);
            }
            const opId = pmrPathResult.openingIds[i];
            const op = opId ? opById.get(opId) : undefined;
            if (op) pts.push(op.position);
          }
          if (pts.length < 2) return null;
          return (
            <g pointerEvents="none">
              <polyline
                points={pts.map((p) => `${p.x},${-p.y}`).join(' ')}
                fill="none"
                stroke="#7C3AED"
                strokeWidth={Math.max(0.65, vb.w * 0.008)}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={`${Math.max(1.2, vb.w * 0.014)} ${Math.max(0.7, vb.w * 0.008)}`}
              />
              {pts.map((p, idx) => (
                <circle
                  key={`pmr-wp-${idx}`}
                  cx={p.x}
                  cy={-p.y}
                  r={Math.max(0.85, vb.w * 0.008)}
                  fill={idx === 0 ? '#10B981' : idx === pts.length - 1 ? '#7C3AED' : '#FFFFFF'}
                  stroke="#7C3AED"
                  strokeWidth={Math.max(0.3, vb.w * 0.0035)}
                />
              ))}
            </g>
          );
        })()}

        {/* BHS Conveyor Links */}
        {visibility.bhs && (
          <g>
            {effective.equipment
              .filter((e) => e.levelId === activeLevelId)
              .flatMap((eq) =>
                eq.connectedToEquipmentIds.map((tid) => {
                  const target = effective.equipment.find((x) => x.id === tid && x.levelId === activeLevelId);
                  if (!target) return null;
                  const blocked = eq.status === 'OUT_OF_SERVICE' || target.status === 'OUT_OF_SERVICE';
                  return (
                    <line
                      key={`lnk-${eq.id}-${tid}`}
                      x1={eq.position.x} y1={-eq.position.y}
                      x2={target.position.x} y2={-target.position.y}
                      stroke={blocked ? '#EF4444' : project.graphicStyle.flowColors.baggage}
                      strokeWidth={blocked ? 0.9 : 1.1}
                      strokeDasharray={blocked ? '2 1.2' : isPlaying ? '3 2' : undefined}
                      className={!blocked && isPlaying ? 'kjl-animated-flow' : undefined}
                      style={!blocked && isPlaying ? { animationDuration: `${Math.max(0.25, 1.4 / Math.max(0.1, animSpeed * baggageSpeed))}s` } : undefined}
                      opacity={0.85}
                    />
                  );
                })
              )}
          </g>
        )}

        {/* Circulation Graph Segments */}
        <g>
          {levelSegments.map((seg) => {
            if (!isFlowRelevant(seg.flowDomain)) return null;
            const pts = getSegmentPolyline(seg, nodeById);
            if (pts.length < 2) return null;
            const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${-p.y}`).join(' ');
            const isSel = selectedIds.has(`SEGMENT:${seg.id}`);
            const loadInfo = segLoadById.get(seg.id);
            const isOver = loadInfo?.status === 'OVERLOADED';
            const isDisabled = !seg.active;
            const baseColor =
              isDisabled ? '#EF4444' :
              isOver ? '#EF4444' :
              seg.flowDomain === 'VEHICLE' ? project.graphicStyle.flowColors.vehicle :
              seg.flowDomain === 'AIRSIDE' ? project.graphicStyle.flowColors.departure :
              seg.flowDomain === 'BHS' ? project.graphicStyle.flowColors.baggage :
              project.graphicStyle.flowColors.public;

            return (
              <g key={seg.id} onClick={(e) => { if (tool !== 'select') return; e.stopPropagation(); onSelect({ kind: 'SEGMENT', id: seg.id }); registerPickSelection({ kind: 'SEGMENT', id: seg.id }, e); }} className="cursor-pointer">
                <path d={d} fill="none" stroke="transparent" strokeWidth={3.5} />
                <path
                  d={d}
                  fill="none"
                  stroke={baseColor}
                  strokeWidth={isSel ? 1.5 : isOver ? 1.3 : 0.72}
                  strokeDasharray={isDisabled ? '1.8 1.4' : isPlaying ? '3.5 2.5' : undefined}
                  opacity={isDisabled ? 0.55 : isSel ? 1 : 0.78}
                  markerEnd={seg.direction === 'ONE_WAY' ? 'url(#kjl-arrow)' : undefined}
                  className={!isDisabled && isPlaying ? 'kjl-animated-flow' : isOver ? 'kjl-congestion-pulse' : undefined}
                  style={!isDisabled && isPlaying ? { animationDuration: `${Math.max(0.25, 1.5 / Math.max(0.1, animSpeed * (seg.flowDomain === 'BHS' ? baggageSpeed : seg.flowDomain === 'VEHICLE' ? vehicleSpeed : paxSpeed)))}s` } : undefined}
                />
              </g>
            );
          })}
        </g>

        {/* BHS Equipment Schematic Symbols */}
        {visibility.equipment && (
          <g>
            {levelEquipment.map((eq) => {
              const meta = BHS_EQUIPMENT_CATALOG.find((c) => c.type === eq.type);
              const load = eqLoadById.get(eq.id);
              const isSel = selectedIds.has(`EQUIPMENT:${eq.id}`);
              const statusColor =
                eq.status === 'OUT_OF_SERVICE' ? '#EF4444' :
                load?.health === 'SATURATED' ? '#EF4444' :
                load?.health === 'WARNING' ? '#F59E0B' :
                meta?.colorHex ?? '#06B6D4';

              return (
                <g
                  key={eq.id}
                  transform={`translate(${eq.position.x}, ${-eq.position.y}) rotate(${eq.rotationDeg})`}
                  onClick={(e) => { if (tool !== 'select') return; e.stopPropagation(); onSelect({ kind: 'EQUIPMENT', id: eq.id }); registerPickSelection({ kind: 'EQUIPMENT', id: eq.id }, e); }}
                  className="cursor-pointer"
                >
                  <rect
                    x={-eq.lengthM / 2} y={-eq.widthM / 2}
                    width={eq.lengthM} height={eq.widthM}
                    rx={eq.type === 'RECLAIM_CAROUSEL' ? eq.widthM / 2 : 0.6}
                    fill={theme === 'dark' ? '#0F172A' : '#FFFFFF'}
                    stroke={isSel ? '#38BDF8' : statusColor}
                    strokeWidth={isSel ? 1.15 : 0.65}
                    className={eq.status === 'OUT_OF_SERVICE' || load?.health === 'SATURATED' ? 'kjl-congestion-pulse' : undefined}
                  />
                  <text
                    x={0} y={0.55} textAnchor="middle" fontSize={1.5} fontWeight={700}
                    fontFamily="var(--font-mono)" fill={statusColor} pointerEvents="none"
                  >
                    {eq.code}
                  </text>
                  {load?.utilizationPct != null && load.utilizationPct > 0 && eq.status !== 'OUT_OF_SERVICE' && (
                    <text x={0} y={eq.widthM / 2 + 1.8} textAnchor="middle" fontSize={1.25} fontFamily="var(--font-mono)" fill={statusColor} pointerEvents="none">
                      {load.utilizationPct}%
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        )}

        {/* Drawn Modern Animated Flow Lines (Passenger / Transfer / Goods / Waste / Crew / VVIP / Emergency) */}
        <g>
          {levelFlowLines.map((fl) => {
            const flDrag = vertexDrag?.target === 'FLOW_LINE' && vertexDrag.id === fl.id ? vertexDrag : null;
            const previewLine = flDrag
              ? {
                  ...fl,
                  points: fl.points.map((p, i) => (i === flDrag.index ? draggedPoint(flDrag) : p)),
                  steps: fl.steps.map((s, i) => (i === flDrag.index ? { ...s, position: draggedPoint(flDrag) } : s)),
                }
              : fl;
            return (
              <FlowLineRenderer
                key={fl.id}
                line={previewLine}
                selected={selectedIds.has(`FLOW_LINE:${fl.id}`)}
                isPlaying={isPlaying}
                globalSpeed={animSpeed * (fl.domain === 'GOODS' ? baggageSpeed : fl.domain === 'PASSENGER' || fl.domain === 'TRANSFER' || fl.domain === 'VVIP' || fl.domain === 'CREW_STAFF' ? paxSpeed : 1)}
                dark={theme === 'dark'}
                onSelect={(e) => {
                  if (tool !== 'select') return;
                  e.stopPropagation();
                  onSelect({ kind: 'FLOW_LINE', id: fl.id });
                  registerPickSelection({ kind: 'FLOW_LINE', id: fl.id }, e);
                }}
                onDoubleClick={(e) => {
                  if (tool !== 'select') return;
                  e.stopPropagation();
                  enterFlowLineEdit(fl);
                }}
              />
            );
          })}
        </g>

        {/* Decoupled 60fps Particle Layer (direct DOM updates, zero React churn!) */}
        <g ref={particleLayerRef} pointerEvents="none" />

        {/* Circulation Nodes + Color-Coded Vertical Element Badges (PAX / STAFF / VVIP / EMERGENCY) */}
        <g>
          {levelNodes.map((n: CirculationNode) => {
            const isSel = selectedIds.has(`NODE:${n.id}`) || connectStartNodeId === n.id;
            const isVert = Boolean(
              n.isVerticalConnector ||
              n.type === 'ESCALATOR' ||
              n.type === 'ELEVATOR' ||
              n.type === 'STAIRCASE' ||
              n.type === 'RAMP' ||
              n.type === 'BAGGAGE_CHUTE'
            );
            const hasMultiLv = Boolean(n.connectedLevelIds && n.connectedLevelIds.length > 1);
            const targetLvId = hasMultiLv ? n.connectedLevelIds?.find((id) => id !== activeLevelId) : undefined;
            const targetLv = targetLvId ? project.levels.find((l) => l.id === targetLvId) : undefined;

            const vertCat = n.verticalCategory ?? (
              isVert
                ? (n.code.toUpperCase().startsWith('VVIP') ? 'VVIP'
                  : n.code.toUpperCase().startsWith('STB') || n.code.toUpperCase().includes('EMERG') ? 'EMERGENCY'
                  : n.code.toUpperCase().startsWith('SL') || n.code.toUpperCase().startsWith('DL') || n.code.toUpperCase().startsWith('FL') ? 'STAFF'
                  : 'PAX')
                : undefined
            );
            const vertPreset = vertCat ? VERTICAL_ELEMENT_PRESETS.find((p) => p.category === vertCat) : undefined;

            const col =
              vertPreset?.colorHex ??
              (n.type === 'GATE' ? '#4F46E5' :
               n.type === 'CHECKPOINT' ? '#EF4444' :
               n.type === 'TRANSFER' ? '#8B5CF6' :
               isVert ? '#0EA5E9' :
               n.type === 'BUS_STOP' || n.type === 'TAXI_STAND' || n.type === 'PARKING_NODE' || n.type === 'VEHICLE_ACCESS' ? '#F97316' :
               '#10B981');

            const isDraggingThisNode = dragEntity?.kind === 'NODE' && dragEntity.id === n.id;
            const nodeX = n.position.x + (isDraggingThisNode ? dragEntity.dx : 0);
            const nodeY = n.position.y + (isDraggingThisNode ? dragEntity.dy : 0);

            return (
              <g
                key={n.id}
                transform={`translate(${nodeX}, ${-nodeY})`}
                onPointerDown={(e) => {
                  if (tool !== 'select' || !onMoveNode || !mouseMoveEnabled || e.button !== 0) return;
                  const pt = clientToWcs(e.clientX, e.clientY);
                  if (!pt) return;
                  e.stopPropagation();
                  dragEntityMovedRef.current = false;
                  setDragEntity({
                    kind: 'NODE',
                    id: n.id,
                    startWcs: pt,
                    originWcs: n.position,
                    dx: 0,
                    dy: 0,
                  });
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (dragEntityMovedRef.current) return;
                  if (tool === 'add-segment') {
                    if (!connectStartNodeId) setConnectStartNodeId(n.id);
                    else if (connectStartNodeId !== n.id) {
                      onConnectNodes(connectStartNodeId, n.id);
                      setConnectStartNodeId(null);
                      setTool('select');
                    }
                    return;
                  }
                  if (tool === 'select') {
                    onSelect({ kind: 'NODE', id: n.id });
                    registerPickSelection({ kind: 'NODE', id: n.id }, e);
                  }
                }}
                onDoubleClick={(e) => {
                  if (targetLvId) { e.stopPropagation(); onJumpToLevel(targetLvId); }
                }}
                className={isDraggingThisNode ? 'cursor-grabbing' : tool === 'select' && onMoveNode && mouseMoveEnabled ? 'cursor-grab' : 'cursor-pointer'}
              >
                {vertPreset ? (
                  <>
                    <rect
                      x={-2.4}
                      y={-2.4}
                      width={4.8}
                      height={4.8}
                      rx={0.65}
                      fill={vertPreset.colorHex}
                      stroke={isSel ? '#38BDF8' : '#FFFFFF'}
                      strokeWidth={isSel ? 0.9 : 0.45}
                    />
                    <text
                      y={0.65}
                      textAnchor="middle"
                      fontSize={1.45}
                      fontWeight={800}
                      fontFamily="var(--font-mono)"
                      fill={vertPreset.textColorHex}
                      pointerEvents="none"
                    >
                      {n.type === 'ESCALATOR' ? 'ESC' : n.type === 'ELEVATOR' ? 'LFT' : n.type === 'STAIRCASE' ? 'STB' : n.type === 'BAGGAGE_CHUTE' ? 'CHT' : 'VRT'}
                    </text>
                    {visibility.labels && (
                      <g transform="translate(0, -4.6)" pointerEvents="none">
                        <rect
                          x={-(n.code.length * 0.72 + 2.1) / 2}
                          y={-1.9}
                          width={n.code.length * 0.72 + 2.1}
                          height={2.7}
                          rx={0.45}
                          fill="#0F172A"
                          fillOpacity={0.92}
                        />
                        <text
                          y={0.05}
                          textAnchor="middle"
                          fontSize={1.32}
                          fontWeight={700}
                          fontFamily="var(--font-mono)"
                          fill="#FFFFFF"
                        >
                          {n.code}
                        </text>
                      </g>
                    )}
                  </>
                ) : (
                  <circle
                    r={isSel ? 2.4 : 1.55}
                    fill={theme === 'dark' ? '#0B1120' : '#FFFFFF'}
                    stroke={isSel ? '#38BDF8' : col}
                    strokeWidth={isSel ? 0.9 : 0.6}
                  />
                )}
                {targetLv && (
                  <g transform="translate(2.8, 0.2)" onClick={(e) => { e.stopPropagation(); onJumpToLevel(targetLv.id); }}>
                    <rect width={8.6} height={3.2} rx={0.9} fill="#0284C7" />
                    <text x={4.3} y={2.2} textAnchor="middle" fontSize={1.5} fontWeight={700} fontFamily="var(--font-mono)" fill="#FFFFFF">
                      ↕{targetLv.code}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </g>

        {/* Anomaly / Conflict Overlay Pins */}
        {visibility.anomalies && (
          <g>
            {levelIssues.map((iss) => {
              const pt = iss.locationWcs!;
              const col = iss.severity === 'critical' ? '#EF4444' : '#F59E0B';
              return (
                <g
                  key={iss.id}
                  transform={`translate(${pt.x}, ${-pt.y})`}
                  onClick={(e) => { e.stopPropagation(); onSelect({ kind: 'ISSUE', id: iss.id }); registerPickSelection({ kind: 'ISSUE', id: iss.id }, e); }}
                  className="cursor-pointer"
                >
                  <circle r={3.1} fill={col} fillOpacity={0.2} stroke={col} strokeWidth={0.55} className="kjl-congestion-pulse" />
                  <text y={0.9} textAnchor="middle" fontSize={2.4} fontWeight={800} fill={col}>!</text>
                </g>
              );
            })}
          </g>
        )}

        {/* Live Draft Preview: Rectangle Zone / Restricted Security Zone */}
        {(tool === 'draw-zone-rect' || tool === 'draw-security-zone') && rectStart && cursorWcs && (
          <g pointerEvents="none">
            {(() => {
              const isSec = tool === 'draw-security-zone';
              const x1 = Math.min(rectStart.x, cursorWcs.x);
              const x2 = Math.max(rectStart.x, cursorWcs.x);
              const y1 = Math.min(rectStart.y, cursorWcs.y);
              const y2 = Math.max(rectStart.y, cursorWcs.y);
              const w = x2 - x1;
              const h = y2 - y1;
              const col = isSec ? (zoneDraft.colorOverride || '#EF4444') : zoneDraft.colorOverride;
              return (
                <>
                  <rect
                    x={x1}
                    y={-y2}
                    width={w}
                    height={h}
                    fill={col}
                    fillOpacity={0.2}
                    stroke={col}
                    strokeWidth={isSec ? 0.95 : 0.75}
                    strokeDasharray={isSec ? '3 1.4' : '2.4 1.4'}
                  />
                  {isSec && (
                    <rect
                      x={x1}
                      y={-y2}
                      width={w}
                      height={h}
                      fill="url(#kjl-security-hatch)"
                      opacity={0.9}
                    />
                  )}
                  <g transform={`translate(${(x1 + x2) / 2}, ${-(y1 + y2) / 2})`}>
                    <rect x={isSec ? -16 : -12} y={-2.8} width={isSec ? 32 : 24} height={4.4} rx={0.9} fill="#0F172A" fillOpacity={0.92} />
                    <text textAnchor="middle" y={0.1} fontSize={1.7} fontWeight={700} fill={isSec ? '#F87171' : '#38BDF8'} fontFamily="var(--font-mono)">
                      {isSec ? `SÛRETÉ · ` : ''}{w.toFixed(1)}×{h.toFixed(1)}m · {Math.round(w * h)}m²
                    </text>
                  </g>
                </>
              );
            })()}
          </g>
        )}

        {/* Live Draft Preview: Polygon Zone */}
        {tool === 'draw-zone-poly' && draftPts.length > 0 && (
          <g pointerEvents="none">
            {(() => {
              const previewPts = cursorWcs ? [...draftPts, cursorWcs] : draftPts;
              const { area } = polygonAreaAndPerimeter(previewPts);
              const d = previewPts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${-p.y}`).join(' ') + (previewPts.length >= 3 ? ' Z' : '');
              const last = previewPts[previewPts.length - 1];
              return (
                <>
                  <path
                    d={d}
                    fill={zoneDraft.colorOverride}
                    fillOpacity={0.2}
                    stroke={zoneDraft.colorOverride}
                    strokeWidth={0.75}
                    strokeDasharray="2.4 1.4"
                  />
                  {draftPts.map((p, idx) => (
                    <circle
                      key={idx}
                      cx={p.x}
                      cy={-p.y}
                      r={idx === 0 && draftPts.length >= 3 ? 1.8 : 1.1}
                      fill={idx === 0 ? '#10B981' : '#FFFFFF'}
                      stroke={zoneDraft.colorOverride}
                      strokeWidth={0.5}
                    />
                  ))}
                  {previewPts.length >= 3 && (
                    <text x={last.x} y={-last.y - 3} textAnchor="middle" fontSize={1.8} fontWeight={700} fill={zoneDraft.colorOverride} fontFamily="var(--font-mono)">
                      {Math.round(area)} m²
                    </text>
                  )}
                </>
              );
            })()}
          </g>
        )}

        {/* Live Draft Preview: Animated Flow Line */}
        {tool === 'draw-flow-line' && draftPts.length > 0 && (
          <g pointerEvents="none">
            {(() => {
              const previewPts = cursorWcs ? [...draftPts, cursorWcs] : draftPts;
              const d = buildFlowSvgPath(previewPts, flowDraft.routing, 3.0);
              return (
                <>
                  <path
                    d={d}
                    fill="none"
                    stroke={flowDraft.colorHex}
                    strokeWidth={flowDraft.width}
                    strokeDasharray="3.5 2.2"
                    opacity={0.9}
                    className="kjl-animated-flow"
                  />
                  {draftPts.map((p, idx) => (
                    <g key={idx} transform={`translate(${p.x}, ${-p.y})`}>
                      <circle r={1.8} fill="#0F172A" stroke="#FFFFFF" strokeWidth={0.4} />
                      <text y={0.62} textAnchor="middle" fontSize={1.55} fontWeight={800} fill="#FFFFFF" fontFamily="var(--font-mono)">
                        {idx + 1}
                      </text>
                    </g>
                  ))}
                </>
              );
            })()}
          </g>
        )}

        {/* Live CAD Snap Guides & Marker Glyph (tracé + édition de poignées) */}
        {(isDrawingTool || tool === 'add-node' || tool.startsWith('measure') || !!vertexDrag) && cursorWcs && (
          <g pointerEvents="none">
            {snapState.guideH !== undefined && (
              <line
                x1={vb.x - 50} y1={-snapState.guideH}
                x2={vb.x + vb.w + 50} y2={-snapState.guideH}
                stroke="#06B6D4" strokeWidth={0.35} strokeDasharray="2 2" opacity={0.75}
              />
            )}
            {snapState.guideV !== undefined && (
              <line
                x1={snapState.guideV} y1={vb.y - 50}
                x2={snapState.guideV} y2={vb.y + vb.h + 50}
                stroke="#06B6D4" strokeWidth={0.35} strokeDasharray="2 2" opacity={0.75}
              />
            )}
            {snapState.kind !== 'NONE' && (
              <g transform={`translate(${snapState.point.x}, ${-snapState.point.y}) scale(${snapMarkerScale})`}>
                {snapState.kind === 'VERTEX' && (
                  <rect x={-1.5} y={-1.5} width={3} height={3} fill="none" stroke="#06B6D4" strokeWidth={0.55} />
                )}
                {snapState.kind === 'NODE' && (
                  <circle r={1.9} fill="none" stroke="#10B981" strokeWidth={0.55} />
                )}
                {snapState.kind === 'MIDPOINT' && (
                  <polygon points="0,-1.8 1.8,1.3 -1.8,1.3" fill="none" stroke="#F59E0B" strokeWidth={0.55} />
                )}
                {snapState.kind === 'INTERSECTION' && (
                  <g stroke="#A78BFA" strokeWidth={0.55}>
                    <line x1={-1.6} y1={-1.6} x2={1.6} y2={1.6} />
                    <line x1={-1.6} y1={1.6} x2={1.6} y2={-1.6} />
                  </g>
                )}
                {snapState.kind === 'NEAREST' && (
                  <g stroke="#38BDF8" strokeWidth={0.5}>
                    <line x1={-1.15} y1={-1.15} x2={1.15} y2={1.15} />
                    <line x1={-1.15} y1={1.15} x2={1.15} y2={-1.15} />
                  </g>
                )}
                {snapState.kind === 'ORTHO' && (
                  <polygon points="0,-1.8 1.8,0 0,1.8 -1.8,0" fill="none" stroke="#22C55E" strokeWidth={0.55} />
                )}
                {snapState.kind === 'AXIS' && (
                  <g stroke="#22D3EE" strokeWidth={0.5}>
                    <line x1={-1.8} y1={0} x2={1.8} y2={0} />
                    <line x1={0} y1={-1.8} x2={0} y2={1.8} />
                    <circle r={0.65} fill="none" />
                  </g>
                )}
                {snapState.kind === 'GRID' && (
                  <g stroke="#38BDF8" strokeWidth={0.4}>
                    <line x1={-1.3} y1={0} x2={1.3} y2={0} />
                    <line x1={0} y1={-1.3} x2={0} y2={1.3} />
                  </g>
                )}
                {snapState.label && snapState.kind !== 'GRID' && (
                  <g transform="translate(2.5, -2.5)">
                    <rect x={-0.6} y={-1.9} width={snapState.label.length * 0.95 + 1.8} height={2.5} rx={0.45} fill="#0F172A" fillOpacity={0.9} />
                    <text x={0.2} y={-0.1} fontSize={1.3} fontWeight={700} fill="#38BDF8" fontFamily="var(--font-mono)">
                      {snapState.label}
                    </text>
                  </g>
                )}
              </g>
            )}
          </g>
        )}

        {/* Vertex Edit Handles (double-clic) : coins = sommets, milieux = insertion, Alt+clic = suppression */}
        {editingZone && editingZoneInfo && (
          <g>
            {effectiveZoneVertices(editingZoneInfo, zoneVertexDrag).map((v, i) => {
              const isActiveHandle = !!zoneVertexDrag && zoneVertexDrag.index === i;
              return (
                <g
                  key={`zv-${i}`}
                  transform={`translate(${v.x}, ${-v.y})`}
                  className="cursor-move"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    if (e.altKey) {
                      deleteZoneVertex(editingZone, editingZoneInfo, i);
                      return;
                    }
                    startVertexDrag(e, {
                      target: 'ZONE',
                      id: editingZone.id,
                      index: i,
                      baseVertices: zoneVertexDrag ? zoneVertexDrag.baseVertices : editingZoneInfo.vertices,
                      origin: { x: editingZoneInfo.vertices[i]?.x ?? v.x, y: editingZoneInfo.vertices[i]?.y ?? v.y },
                      excludeGeometryId: editingZoneInfo.geometry.id,
                    });
                  }}
                >
                  <circle r={vertexHandleHalf * 2.1} fill="transparent" />
                  <rect
                    x={-vertexHandleHalf}
                    y={-vertexHandleHalf}
                    width={vertexHandleHalf * 2}
                    height={vertexHandleHalf * 2}
                    fill={isActiveHandle ? '#F59E0B' : theme === 'dark' ? '#0F172A' : '#FFFFFF'}
                    stroke={isActiveHandle ? '#D97706' : '#0284C7'}
                    strokeWidth={Math.max(0.35, vertexHandleHalf * 0.3)}
                  />
                </g>
              );
            })}
            {effectiveZoneVertices(editingZoneInfo, zoneVertexDrag).map((v, i, verts) => {
              const next = verts[(i + 1) % verts.length];
              const mx = (v.x + next.x) / 2;
              const my = (v.y + next.y) / 2;
              return (
                <g
                  key={`zm-${i}`}
                  transform={`translate(${mx}, ${-my})`}
                  className="cursor-move"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    const ins = insertVertexOnEdge(editingZoneInfo.vertices, i);
                    if (ins.index < 0) return;
                    const origin = ins.vertices[ins.index];
                    startVertexDrag(e, {
                      target: 'ZONE',
                      id: editingZone.id,
                      index: ins.index,
                      baseVertices: ins.vertices,
                      origin: { x: origin.x, y: origin.y },
                      excludeGeometryId: editingZoneInfo.geometry.id,
                    });
                  }}
                >
                  <circle r={vertexHandleHalf * 1.7} fill="transparent" />
                  <circle
                    r={vertexHandleHalf * 0.62}
                    fill="#F59E0B"
                    stroke={theme === 'dark' ? '#0F172A' : '#FFFFFF'}
                    strokeWidth={Math.max(0.3, vertexHandleHalf * 0.25)}
                  />
                </g>
              );
            })}
          </g>
        )}

        {editingFlowLine && (
          <g>
            {editingFlowLine.points.map((p, i) => {
              const isActiveHandle = !!flowVertexDrag && flowVertexDrag.index === i;
              const pos = isActiveHandle && flowVertexDrag ? draggedPoint(flowVertexDrag) : p;
              return (
                <g
                  key={`flv-${i}`}
                  transform={`translate(${pos.x}, ${-pos.y})`}
                  className="cursor-move"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    if (e.altKey) {
                      if (editingFlowLine.points.length > 2) onRemoveFlowLinePoint?.(editingFlowLine.id, i);
                      return;
                    }
                    startVertexDrag(e, {
                      target: 'FLOW_LINE',
                      id: editingFlowLine.id,
                      index: i,
                      baseVertices: editingFlowLine.points.map((q) => ({ x: q.x, y: q.y })),
                      origin: { x: p.x, y: p.y },
                    });
                  }}
                >
                  <circle r={vertexHandleHalf * 2} fill="transparent" />
                  <circle
                    r={vertexHandleHalf * 0.95}
                    fill={isActiveHandle ? '#F59E0B' : editingFlowLine.colorHex}
                    stroke={theme === 'dark' ? '#0F172A' : '#FFFFFF'}
                    strokeWidth={Math.max(0.35, vertexHandleHalf * 0.3)}
                  />
                </g>
              );
            })}
          </g>
        )}

        {/* Selection Window Preview (bleu = inclus, vert tireté = croisement) */}
        {windowSelect && (() => {
          const rect = normalizeWindowRect(windowSelect.start, windowSelect.current);
          const cross = windowSelect.mode === 'CROSS';
          const dash = Math.max(1, vb.w * 0.007);
          return (
            <rect
              x={rect.minX}
              y={-rect.maxY}
              width={Math.max(0, rect.maxX - rect.minX)}
              height={Math.max(0, rect.maxY - rect.minY)}
              fill={cross ? 'rgba(34,197,94,0.10)' : 'rgba(14,165,233,0.10)'}
              stroke={cross ? '#22C55E' : '#0EA5E9'}
              strokeWidth={Math.max(0.35, vb.w * 0.0012)}
              strokeDasharray={cross ? `${dash} ${dash * 0.65}` : undefined}
              pointerEvents="none"
            />
          );
        })()}

        {/* Enhanced Free Measurement Overlay (live rubber-band, segment lengths, perimeter & area m²) */}
        {measurePts.length > 0 && (() => {
          const livePts = measurePreviewCursor && Math.hypot(measurePreviewCursor.x - measurePts[measurePts.length - 1].x, measurePreviewCursor.y - measurePts[measurePts.length - 1].y) >= 0.01
            ? [...measurePts, measurePreviewCursor]
            : measurePts;
          const closedRender = measureIsClosed && livePts.length >= 3;
          const sw = Math.max(0.22, vb.w * 0.0022);
          const ptR = Math.max(0.4, vb.w * 0.0038);
          const fs = Math.max(0.95, vb.w * 0.0095);
          const d = livePts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${-p.y}`).join(' ') + (closedRender ? ' Z' : '');
          const centroid = closedRender
            ? {
                x: livePts.reduce((s, p) => s + p.x, 0) / livePts.length,
                y: livePts.reduce((s, p) => s + p.y, 0) / livePts.length,
              }
            : null;
          return (
            <g pointerEvents="none">
              <path
                d={d}
                fill={closedRender ? 'rgba(14,165,233,0.18)' : 'none'}
                stroke="#0EA5E9"
                strokeWidth={sw}
                strokeDasharray={`${sw * 3.2} ${sw * 1.9}`}
              />
              {livePts.map((p, i) => {
                if (i >= livePts.length - 1 && !closedRender) return null;
                const next = livePts[(i + 1) % livePts.length];
                const len = Math.hypot(next.x - p.x, next.y - p.y);
                if (len < 0.05) return null;
                const mx = (p.x + next.x) / 2;
                const my = -(p.y + next.y) / 2;
                return (
                  <text
                    key={`mseg-${i}`}
                    x={mx}
                    y={my - fs * 0.35}
                    textAnchor="middle"
                    fontSize={fs}
                    fontWeight={700}
                    fontFamily="var(--font-mono)"
                    fill={theme === 'dark' ? '#E0F2FE' : '#0C4A6E'}
                    stroke={theme === 'dark' ? '#050A14' : '#FFFFFF'}
                    strokeWidth={fs * 0.34}
                    paintOrder="stroke"
                  >
                    {len.toFixed(2)} m
                  </text>
                );
              })}
              {centroid && measureMetrics?.areaM2 !== null && measureMetrics?.areaM2 !== undefined && (
                <text
                  x={centroid.x}
                  y={-centroid.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={fs * 1.2}
                  fontWeight={800}
                  fontFamily="var(--font-mono)"
                  fill={theme === 'dark' ? '#38BDF8' : '#0369A1'}
                  stroke={theme === 'dark' ? '#050A14' : '#FFFFFF'}
                  strokeWidth={fs * 0.42}
                  paintOrder="stroke"
                >
                  {measureMetrics.areaM2.toFixed(1)} m²
                </text>
              )}
              {measurePts.map((p, idx) => (
                <circle
                  key={idx}
                  cx={p.x}
                  cy={-p.y}
                  r={idx === 0 && measurePts.length >= 3 && !measureClosed ? ptR * 1.35 : ptR}
                  fill={idx === 0 ? '#0EA5E9' : '#FFFFFF'}
                  stroke="#0284C7"
                  strokeWidth={sw * 0.8}
                />
              ))}
            </g>
          );
        })()}

        {/* Interactive Polygonal Zone Split Preview Overlay */}
        {tool === 'split-zone' && splitZoneId && (() => {
          const targetZone = project.zones.find((z) => z.id === splitZoneId);
          const previewPts = cursorWcs
            ? (splitPts.length > 0 && Math.hypot(cursorWcs.x - splitPts[splitPts.length - 1].x, cursorWcs.y - splitPts[splitPts.length - 1].y) >= 0.05
                ? [...splitPts, cursorWcs]
                : splitPts)
            : splitPts;
          const previewSplit = targetZone && previewPts.length >= 2
            ? splitZoneWithPolyline(targetZone, geomById, previewPts)
            : null;
          const previewColors = ['#0EA5E9', '#10B981', '#F59E0B', '#8B5CF6', '#EC4899', '#06B6D4'];
          const strokeW = Math.max(0.32, vb.w * 0.0022);
          const dashA = Math.max(0.7, vb.w * 0.0055);
          const dashB = Math.max(0.45, vb.w * 0.0038);
          const ptR = Math.max(0.55, vb.w * 0.0042);
          const fontSize = Math.max(1.2, vb.w * 0.011);
          const pathD = splitPts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${-p.y}`).join(' ');
          return (
            <g pointerEvents="none">
              {previewSplit && previewSplit.pieces.map((pc, idx) => {
                const col = previewColors[idx % previewColors.length];
                const d = pc.vertices.map((v, i) => `${i === 0 ? 'M' : 'L'} ${v.x} ${-v.y}`).join(' ') + ' Z';
                return (
                  <g key={`spl-pv-${idx}`}>
                    <path
                      d={d}
                      fill={col}
                      fillOpacity={0.22}
                      stroke={col}
                      strokeWidth={strokeW * 0.85}
                      strokeDasharray={`${dashA * 0.8} ${dashB * 0.8}`}
                    />
                    <text
                      x={pc.centroid.x}
                      y={-pc.centroid.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={fontSize}
                      fontWeight={700}
                      fontFamily="var(--font-mono)"
                      fill={theme === 'dark' ? '#FFFFFF' : '#0F172A'}
                      stroke={theme === 'dark' ? 'rgba(15,23,42,0.75)' : 'rgba(255,255,255,0.85)'}
                      strokeWidth={fontSize * 0.22}
                      paintOrder="stroke"
                    >
                      {Math.round(pc.area)} m²
                    </text>
                  </g>
                );
              })}
              {splitPts.length >= 2 && (
                <path
                  d={pathD}
                  fill="none"
                  stroke="#0EA5E9"
                  strokeWidth={strokeW}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              {splitPts.length > 0 && cursorWcs && (
                <line
                  x1={splitPts[splitPts.length - 1].x}
                  y1={-splitPts[splitPts.length - 1].y}
                  x2={cursorWcs.x}
                  y2={-cursorWcs.y}
                  stroke="#F59E0B"
                  strokeWidth={strokeW * 0.9}
                  strokeDasharray={`${dashA} ${dashB}`}
                />
              )}
              {splitPts.map((p, idx) => (
                <circle
                  key={`spl-pt-${idx}`}
                  cx={p.x}
                  cy={-p.y}
                  r={idx === 0 ? ptR * 1.15 : ptR}
                  fill={idx === 0 ? '#10B981' : '#0EA5E9'}
                  stroke="#FFFFFF"
                  strokeWidth={strokeW * 0.45}
                />
              ))}
              {cursorWcs && (
                <circle
                  cx={cursorWcs.x}
                  cy={-cursorWcs.y}
                  r={ptR * 0.85}
                  fill="#F59E0B"
                  fillOpacity={0.9}
                />
              )}
            </g>
          );
        })()}
      </svg>

      {tool === 'split-zone' && (() => {
        const targetZone = splitZoneId ? project.zones.find((z) => z.id === splitZoneId) : null;
        const activeSplit = targetZone && splitPts.length >= 2
          ? splitZoneWithPolyline(targetZone, geomById, splitPts)
          : null;
        const pieceCount = activeSplit?.pieces.length ?? 0;
        return (
          <div className="absolute top-14 left-1/2 -translate-x-1/2 px-3.5 py-2 rounded-xl border border-sky-500/40 studio-glass shadow-xl z-20 flex flex-wrap items-center gap-2 text-xs max-w-[92vw]">
            <Scissors className="w-3.5 h-3.5 text-sky-500 shrink-0" />
            <span className="font-medium studio-ink">
              {!splitZoneId
                ? (lang === 'fr' ? 'Cliquez sur la zone à fractionner' : 'Click the zone to split')
                : splitPts.length === 0
                  ? (lang === 'fr' ? `Découpe polygonale (${targetZone?.code ?? ''}) · cliquez le 1er point` : `Polyline split (${targetZone?.code ?? ''}) · click 1st point`)
                  : pieceCount >= 2
                    ? (lang === 'fr'
                        ? `${splitPts.length} pts → ${pieceCount} entités · Entrée ou double-clic`
                        : `${splitPts.length} pts → ${pieceCount} parts · Enter or double-click`)
                    : (lang === 'fr'
                        ? `${splitPts.length} pt(s) · continuez la ligne à travers la zone`
                        : `${splitPts.length} pt(s) · continue the line across the zone`)}
            </span>
            {(splitPts.length > 0 || splitRedoPts.length > 0) && (
              <div className="inline-flex items-center rounded-md border studio-border overflow-hidden">
                <button
                  type="button"
                  disabled={splitPts.length === 0}
                  onClick={undoSplitPoint}
                  title={lang === 'fr' ? 'Annuler le dernier point (Retour arrière)' : 'Undo last point (Backspace)'}
                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] studio-ink-2 hover:bg-slate-500/10 disabled:opacity-35 cursor-pointer disabled:cursor-default"
                >
                  <Undo2 className="w-3 h-3" />
                  {lang === 'fr' ? 'Annuler pt' : 'Undo'}
                </button>
                <button
                  type="button"
                  disabled={splitRedoPts.length === 0}
                  onClick={redoSplitPoint}
                  title={lang === 'fr' ? 'Rétablir le point (Maj+Retour arrière)' : 'Redo point (Shift+Backspace)'}
                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] border-l studio-border studio-ink-2 hover:bg-slate-500/10 disabled:opacity-35 cursor-pointer disabled:cursor-default"
                >
                  <Redo2 className="w-3 h-3" />
                  {lang === 'fr' ? 'Rétablir pt' : 'Redo'}
                </button>
              </div>
            )}
            {splitPts.length >= 2 && (
              <button
                type="button"
                disabled={pieceCount < 2}
                onClick={commitSplitPolyline}
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-sky-600 hover:bg-sky-700 disabled:opacity-40 text-white text-[10.5px] font-semibold cursor-pointer disabled:cursor-default"
              >
                <Check className="w-3 h-3" />
                {pieceCount >= 2
                  ? (lang === 'fr' ? `Découper (${pieceCount})` : `Split (${pieceCount})`)
                  : (lang === 'fr' ? 'Découper' : 'Split')}
              </button>
            )}
            <button
              type="button"
              onClick={() => { setSplitPts([]); setSplitRedoPts([]); setSplitZoneId(null); setTool('select'); }}
              className="px-2 py-0.5 rounded-md border studio-border text-[10.5px] studio-ink-2 hover:bg-slate-500/10 cursor-pointer"
            >
              {lang === 'fr' ? 'Fermer' : 'Cancel'}
            </button>
          </div>
        );
      })()}

      {/* Top-Left Floating CAD Tool Dock : outils scrollables + « Vues » épinglé à droite (menu jamais clippé) */}
      <div className="absolute top-3 left-3 flex items-stretch gap-1 z-10 max-w-[calc(100%-170px)]">
        <div className="kjl-float-in kjl-bevel flex items-center gap-0.5 p-1 rounded-xl border studio-border studio-glass shadow-lg overflow-x-auto min-w-0">
        {[
          { id: 'select' as CanvasTool, icon: <MousePointer2 className="w-3.5 h-3.5" />, tip: lang === 'fr' ? 'Sélectionner (glisser fond = fenêtre · Tab = superposés · Ctrl+A = tout)' : 'Select (drag bg = window · Tab = stacked · Ctrl+A = all)' },
          { id: 'window-select' as CanvasTool, icon: <SquareDashed className="w-3.5 h-3.5" />, tip: lang === 'fr' ? 'Sélection par fenêtre : gauche→droite = inclus, droite→gauche = croisement' : 'Window selection: left→right = inside, right→left = crossing' },
          { id: 'pan' as CanvasTool, icon: <Hand className="w-3.5 h-3.5" />, tip: lang === 'fr' ? 'Déplacer (Pan)' : 'Pan' },
          { id: 'measure-dist' as CanvasTool, icon: <Ruler className="w-3.5 h-3.5" />, tip: lang === 'fr' ? 'Mesure libre distance / périmètre / surface (D)' : 'Free measure distance / perimeter / area (D)' },
          { id: 'measure-area' as CanvasTool, icon: <Square className="w-3.5 h-3.5" />, tip: lang === 'fr' ? 'Mesurer surface polygone fermé' : 'Measure closed polygon area' },
          { id: 'add-node' as CanvasTool, icon: <PlusCircle className="w-3.5 h-3.5" />, tip: lang === 'fr' ? 'Ajouter nœud de circulation' : 'Add circulation node' },
          { id: 'add-segment' as CanvasTool, icon: <Waypoints className="w-3.5 h-3.5" />, tip: lang === 'fr' ? 'Relier 2 nœuds (segment)' : 'Connect 2 nodes' },
        ].map((bt) => (
          <button
            key={bt.id}
            type="button"
            title={bt.tip}
            onClick={() => {
              setTool(bt.id);
              setDraftPts([]);
              setRectStart(null);
              if (!bt.id.startsWith('measure')) {
                setMeasurePts([]);
                setMeasureClosed(false);
              } else {
                setMeasureClosed(bt.id === 'measure-area');
              }
              if (bt.id !== 'add-segment') setConnectStartNodeId(null);
            }}
            className={`p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
              tool === bt.id ? 'bg-sky-600 text-white shadow-sm' : 'studio-ink-2 hover:bg-slate-500/10'
            }`}
          >
            {bt.icon}
          </button>
        ))}

        <div className="w-px h-5 bg-slate-500/20 mx-0.5 shrink-0" />

        {/* Interactive Zoning, Quick Security Zone, Animated Flow Lines & Vertical Circulation Tools */}
        {[
          { id: 'draw-zone-rect' as CanvasTool, icon: <RectangleHorizontal className="w-3.5 h-3.5" />, tip: lang === 'fr' ? 'Tracer zone (Rectangle)' : 'Draw Zone (Rect)' },
          { id: 'draw-zone-poly' as CanvasTool, icon: <Pentagon className="w-3.5 h-3.5" />, tip: lang === 'fr' ? 'Tracer zone (Polygone)' : 'Draw Zone (Polygon)' },
        ].map((bt) => (
          <button
            key={bt.id}
            type="button"
            title={bt.tip}
            onClick={() => {
              setTool(tool === bt.id ? 'select' : bt.id);
              setDraftPts([]);
              setRectStart(null);
              setProcessPanelOpen(false);
            }}
            className={`p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
              tool === bt.id ? 'bg-emerald-600 text-white shadow-sm' : 'studio-ink-2 hover:bg-emerald-500/10 hover:text-emerald-600'
            }`}
          >
            {bt.icon}
          </button>
        ))}

        <button
          type="button"
          title={lang === 'fr' ? 'Découper une zone par ligne polygonale (multi-parties)' : 'Split zone with polygonal cut line (multi-part)'}
          onClick={() => {
            if (tool === 'split-zone') {
              setSplitPts([]);
              setSplitRedoPts([]);
              setSplitZoneId(null);
              setTool('select');
            } else {
              const selZone = selectedTargets.length === 1 && selectedTargets[0].kind === 'ZONE'
                ? selectedTargets[0].id
                : null;
              setSplitZoneId(selZone);
              setSplitPts([]);
              setSplitRedoPts([]);
              setTool('split-zone');
              setDraftPts([]);
              setRectStart(null);
              setProcessPanelOpen(false);
            }
          }}
          className={`inline-flex items-center gap-1 px-1.5 py-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
            tool === 'split-zone'
              ? 'bg-sky-600 text-white shadow-sm ring-2 ring-sky-400/50'
              : 'studio-ink-2 hover:bg-sky-500/10 hover:text-sky-600'
          }`}
        >
          <Scissors className="w-3.5 h-3.5" />
          <span className="hidden xl:inline text-[10.5px] font-semibold leading-none">
            {lang === 'fr' ? 'Découper' : 'Split'}
          </span>
        </button>

        {(onUndo || onRedo) && (
          <div className="inline-flex items-center border-l border-r studio-border mx-0.5 px-0.5 shrink-0">
            <button
              type="button"
              disabled={!canUndo}
              onClick={onUndo}
              title={lang === 'fr' ? 'Annuler la dernière modification (Ctrl+Z)' : 'Undo last change (Ctrl+Z)'}
              className="p-1.5 rounded-lg studio-ink-2 hover:bg-slate-500/10 disabled:opacity-30 cursor-pointer disabled:cursor-default"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!canRedo}
              onClick={onRedo}
              title={lang === 'fr' ? 'Rétablir (Ctrl+Y)' : 'Redo (Ctrl+Y)'}
              className="p-1.5 rounded-lg studio-ink-2 hover:bg-slate-500/10 disabled:opacity-30 cursor-pointer disabled:cursor-default"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <button
          type="button"
          title={lang === 'fr' ? 'Calculer un parcours PMR / évacuation entre zones' : 'Compute PMR / evacuation path between zones'}
          onClick={() => {
            setPmrPanelOpen((prev) => {
              const next = !prev;
              if (next && symbology !== 'TOPO_COVERAGE') onChangeSymbology('TOPO_COVERAGE');
              setPmrPickTarget(next && !pmrFromZoneId ? 'from' : null);
              return next;
            });
          }}
          className={`inline-flex items-center gap-1 px-1.5 py-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
            pmrPanelOpen
              ? 'bg-violet-600 text-white shadow-sm ring-2 ring-violet-400/50'
              : 'studio-ink-2 hover:bg-violet-500/10 hover:text-violet-600'
          }`}
        >
          <Accessibility className="w-3.5 h-3.5" />
          <span className="hidden xl:inline text-[10.5px] font-semibold leading-none">PMR</span>
        </button>

        <button
          type="button"
          title={lang === 'fr' ? 'Zone de sécurité restreinte (vérif. auto accès Airside)' : 'Restricted Security Zone (auto Airside check)'}
          onClick={() => {
            if (tool === 'draw-security-zone') {
              setTool('select');
            } else {
              const secIdx = project.zones.filter((z) => z.code.toUpperCase().startsWith('SEC-')).length + 1;
              setZoneDraft({
                code: `SEC-${String(secIdx).padStart(2, '0')}`,
                name: lang === 'fr' ? 'Zone sûreté restreinte' : 'Restricted Security Zone',
                categoryId: project.categories.some((c) => c.id === 'cat-security')
                  ? 'cat-security'
                  : (project.categories[0]?.id ?? 'cat-unclassified'),
                accessRestriction: 'SECURITY_RESTRICTED',
                colorOverride: '#EF4444',
              });
              setTool('draw-security-zone');
            }
            setDraftPts([]);
            setRectStart(null);
            setProcessPanelOpen(false);
          }}
          className={`inline-flex items-center gap-1 px-1.5 py-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
            tool === 'draw-security-zone'
              ? 'bg-red-600 text-white shadow-sm ring-2 ring-red-400/50'
              : 'text-red-500 hover:bg-red-500/10'
          }`}
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          <span className="hidden xl:inline text-[10.5px] font-semibold leading-none">
            {lang === 'fr' ? 'Sûreté' : 'Security'}
          </span>
        </button>

        <button
          type="button"
          title={lang === 'fr' ? 'Ouvrir le gestionnaire des Baies & Ouvertures (ajouter, déplacer, agrandir/diminuer, supprimer)' : 'Open Bays & Openings manager (add, move, resize, delete)'}
          onClick={() => {
            const next = !openingsPanelOpen;
            setOpeningsPanelOpen(next);
            if (next) {
              setPmrPanelOpen(false);
              setPmrPickTarget(null);
              setSpeedPanelOpen(false);
            } else if (tool === 'add-opening') {
              setTool('select');
            }
          }}
          className={`inline-flex items-center gap-1 px-1.5 py-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
            openingsPanelOpen || tool === 'add-opening'
              ? 'bg-teal-600 text-white shadow-sm ring-2 ring-teal-400/50'
              : 'text-teal-600 dark:text-teal-400 hover:bg-teal-500/10'
          }`}
        >
          <DoorOpen className="w-3.5 h-3.5" />
          <span className="hidden xl:inline text-[10.5px] font-semibold leading-none">
            {lang === 'fr' ? 'Ouvertures' : 'Openings'}
          </span>
          {(() => {
            const count = (project.openings ?? []).filter((o) => o.levelId === activeLevelId).length;
            if (count === 0) return null;
            return (
              <span className={`font-mono text-[9px] font-bold px-1 rounded ${
                openingsPanelOpen || tool === 'add-opening'
                  ? 'bg-white/25 text-white'
                  : 'bg-teal-500/15 text-teal-700 dark:text-teal-300'
              }`}>
                {count}
              </span>
            );
          })()}
        </button>

        {[
          { id: 'draw-flow-line' as CanvasTool, icon: <PenTool className="w-3.5 h-3.5" />, tip: lang === 'fr' ? 'Dessiner flux animé (8 styles)' : 'Draw animated flow line' },
          { id: 'place-vertical' as CanvasTool, icon: <ArrowUpDown className="w-3.5 h-3.5" />, tip: lang === 'fr' ? 'Marquer circulation verticale (PAX/STAFF/VVIP/URG)' : 'Mark vertical circulation' },
        ].map((bt) => (
          <button
            key={bt.id}
            type="button"
            title={bt.tip}
            onClick={() => {
              setTool(tool === bt.id ? 'select' : bt.id);
              setDraftPts([]);
              setRectStart(null);
              setProcessPanelOpen(false);
            }}
            className={`p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
              tool === bt.id ? 'bg-emerald-600 text-white shadow-sm' : 'studio-ink-2 hover:bg-emerald-500/10 hover:text-emerald-600'
            }`}
          >
            {bt.icon}
          </button>
        ))}

        <button
          type="button"
          title={lang === 'fr' ? 'Processus Passenger/Transfer/Goods/Waste/Crew' : 'Flow Process Templates'}
          onClick={() => {
            setProcessPanelOpen((v) => !v);
            if (!processPanelOpen && isDrawingTool) setTool('select');
          }}
          className={`p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
            processPanelOpen ? 'bg-indigo-600 text-white shadow-sm' : 'studio-ink-2 hover:bg-indigo-500/10 hover:text-indigo-500'
          }`}
        >
          <GitCommitHorizontal className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          title={lang === 'fr' ? 'Table de circulation verticale (TYPE | CONNECTION | FLOW | FUNCTION)' : 'Vertical Circulation Matrix'}
          onClick={() => setVerticalTableOpen((v) => !v)}
          className={`p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
            verticalTableOpen ? 'bg-amber-500 text-slate-950 shadow-sm' : 'studio-ink-2 hover:bg-amber-500/10 hover:text-amber-500'
          }`}
        >
          <Table2 className="w-3.5 h-3.5" />
        </button>

        <div className="w-px h-5 bg-slate-500/20 mx-0.5 shrink-0" />

        <button type="button" title={lang === 'fr' ? 'Grille' : 'Grid'} onClick={() => onToggleVisibility('grid')} className={`p-1.5 rounded-lg cursor-pointer ${visibility.grid ? 'text-sky-600 dark:text-sky-400 bg-sky-500/10' : 'studio-ink-muted hover:bg-slate-500/10'}`}>
          <Grid className="w-3.5 h-3.5" />
        </button>
        <button type="button" title={lang === 'fr' ? 'Étiquettes' : 'Labels'} onClick={() => onToggleVisibility('labels')} className={`p-1.5 rounded-lg cursor-pointer ${visibility.labels ? 'text-sky-600 dark:text-sky-400 bg-sky-500/10' : 'studio-ink-muted hover:bg-slate-500/10'}`}>
          <Tag className="w-3.5 h-3.5" />
        </button>
        <button type="button" title="Zoom +" onClick={() => zoomBy(0.8)} className="p-1.5 rounded-lg studio-ink-2 hover:bg-slate-500/10 cursor-pointer">
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button type="button" title="Zoom -" onClick={() => zoomBy(1.25)} className="p-1.5 rounded-lg studio-ink-2 hover:bg-slate-500/10 cursor-pointer">
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <button type="button" title={lang === 'fr' ? 'Cadrer le plan' : 'Fit to plan'} onClick={() => setVb(baseViewBox)} className="p-1.5 rounded-lg studio-ink-2 hover:bg-slate-500/10 cursor-pointer">
          <Maximize2 className="w-3.5 h-3.5" />
        </button>

        </div>

        {/* Presets dropdown : épinglé hors zone scrollable, aligné à droite (s'ouvre vers la gauche, jamais hors écran) */}
        <div className="kjl-float-in kjl-bevel relative shrink-0 p-1 rounded-xl border studio-border studio-glass shadow-lg flex items-center" ref={presetsRef}>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={presetsOpen}
            onClick={() => setPresetsOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium cursor-pointer ${presetsOpen ? 'bg-sky-600 text-white' : 'studio-ink-2 hover:bg-slate-500/10'}`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>{lang === 'fr' ? 'Vues' : 'Views'}</span>
            <ChevronDown className={`w-3 h-3 transition-transform ${presetsOpen ? 'rotate-180' : ''}`} />
          </button>
          {presetsOpen && (
              <div className="kjl-popover-in absolute right-0 top-[calc(100%+6px)] w-56 max-w-[calc(100vw-24px)] rounded-xl border studio-border studio-surface shadow-xl p-1.5 z-40">
                <div className="px-2 py-1 text-[10px] font-semibold tracking-wider studio-ink-muted">
                  {lang === 'fr' ? 'VUES PRÉDÉFINIES' : 'VIEW PRESETS'}
                </div>
                {project.layerPresets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => { onApplyPreset(p.id); setPresetsOpen(false); }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs studio-ink hover:bg-sky-500/10 hover:text-sky-600 cursor-pointer"
                  >
                    {lang === 'fr' ? p.name : (p.nameEn ?? p.name)}
                  </button>
                ))}
                <div className="border-t studio-border my-1 pt-1 px-2">
                  <div className="text-[10px] studio-ink-muted mb-1">{lang === 'fr' ? 'Symbologie' : 'Symbology'}</div>
                  <select value={symbology} onChange={(e) => onChangeSymbology(e.target.value as SymbologyMode)} className="studio-input w-full px-2 py-1 text-[11px]">
                    <option value="CATEGORY">{lang === 'fr' ? 'Catégorie fonctionnelle' : 'Functional Category'}</option>
                    <option value="DOMAIN">{lang === 'fr' ? 'Domaine' : 'Domain'}</option>
                    <option value="ACCESS">{lang === 'fr' ? 'Accès / Sûreté' : 'Access Restriction'}</option>
                    <option value="LOT">{lang === 'fr' ? 'Lot travaux' : 'Work Lot'}</option>
                    <option value="HEATMAP">{lang === 'fr' ? 'Carte de chaleur' : 'Heatmap'}</option>
                    <option value="CONSTRUCTION_STATUS">{lang === 'fr' ? 'Statut chantier' : 'Construction Status'}</option>
                    <option value="CONSTRUCTION_PROGRESS">{lang === 'fr' ? 'Avancement %' : 'Progress %'}</option>
                    <option value="TOPO_COVERAGE">{lang === 'fr' ? 'Couverture TopoTwin (exact)' : 'TopoTwin Coverage (exact)'}</option>
                    <option value="COMPLIANCE">{lang === 'fr' ? 'Conformité PMR & Sûreté' : 'PMR & Security Compliance'}</option>
                  </select>
                </div>
              </div>
          )}
        </div>
      </div>

      {/* Live Drag Delta Pill */}
      {dragEntity && (
        <div className="absolute top-14 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-full bg-slate-900/90 text-white border border-sky-400/50 shadow-lg text-[11px] font-mono font-semibold flex items-center gap-2 z-20 pointer-events-none">
          <span className="w-2 h-2 rounded-full bg-sky-400 animate-pulse" />
          <span>{dragEntity.kind === 'ZONE' ? (lang === 'fr' ? 'Déplacement zone' : 'Moving zone') : (lang === 'fr' ? 'Déplacement nœud' : 'Moving node')}</span>
          <span className="text-sky-300">ΔX {dragEntity.dx >= 0 ? '+' : ''}{dragEntity.dx.toFixed(1)}m · ΔY {dragEntity.dy >= 0 ? '+' : ''}{dragEntity.dy.toFixed(1)}m</span>
        </div>
      )}

      {/* Selection Window Pill : mode + compteur en direct pendant le glisser */}
      {windowSelect && (
        <div className={`absolute top-14 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-full text-white border shadow-lg text-[11px] font-semibold flex items-center gap-2 z-20 pointer-events-none max-w-[92%] ${windowSelect.mode === 'CROSS' ? 'bg-emerald-600 border-emerald-300' : 'bg-sky-600 border-sky-300'}`}>
          <SquareDashed className="w-3.5 h-3.5 shrink-0" />
          <span className="whitespace-nowrap">
            {windowSelect.mode === 'CROSS'
              ? (lang === 'fr' ? 'Croisement' : 'Crossing')
              : (lang === 'fr' ? 'Fenêtre (inclus)' : 'Window (inside)')}
            {' · '}{windowPreviewCount} {lang === 'fr' ? 'objet(s)' : 'object(s)'}
          </span>
          <span className="opacity-75 whitespace-nowrap hidden sm:inline">
            {lang === 'fr' ? 'Relâchez pour sélectionner · Maj = ajouter' : 'Release to select · Shift = add'}
          </span>
        </div>
      )}

      {/* Vertex Edit Banner (double-clic) + message zone non éditable */}
      {editUnsupportedMsg && (
        <div className="absolute top-14 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-full bg-amber-600 text-white border border-amber-300 shadow-lg text-[11px] font-semibold z-20 pointer-events-none max-w-[92%]">
          {editUnsupportedMsg}
        </div>
      )}
      {(editingZoneInfo || editingFlowLine) && !editUnsupportedMsg && (
        <div className="absolute top-14 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-full bg-violet-700 text-white border border-violet-300 shadow-lg text-[11px] font-semibold flex items-center gap-2 z-20 pointer-events-none max-w-[94%]">
          <Pencil className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            {editingZone && editingZoneInfo
              ? (lang === 'fr'
                  ? `Modification ${editingZone.code} — coin : glisser · milieu de côté orange : ajouter un sommet · Alt+clic coin : supprimer · Échap : terminer`
                  : `Editing ${editingZone.code} — corner: drag · orange edge midpoint: add vertex · Alt+click corner: delete · Esc: done`)
              : editingFlowLine
                ? (lang === 'fr'
                    ? `Modification du flux ${editingFlowLine.code} — point : glisser · Alt+clic : supprimer le point · Échap : terminer`
                    : `Editing flow ${editingFlowLine.code} — point: drag · Alt+click: delete point · Esc: done`)
                : ''}
          </span>
          <button
            type="button"
            onClick={() => setSnapSettings({ ...snapSettings, enabled: !snapSettings.enabled })}
            title={lang === 'fr'
              ? 'Accrochage aux éléments du dessin (sommets, nœuds, milieux, grille) pendant le glisser des poignées — touche S'
              : 'Snap to drawing elements (vertices, nodes, midpoints, grid) while dragging handles — press S'}
            className={`pointer-events-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold cursor-pointer shrink-0 border ${snapSettings.enabled ? 'bg-sky-400/40 hover:bg-sky-400/60 border-sky-200/70' : 'bg-black/25 hover:bg-black/40 border-white/25 opacity-80'}`}
          >
            <Magnet className="w-3 h-3" />
            {lang === 'fr' ? 'Accrochage' : 'Snap'} {snapSettings.enabled ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            onClick={clearVertexEdit}
            className="pointer-events-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/20 hover:bg-white/35 text-[10px] font-bold cursor-pointer shrink-0"
          >
            <Check className="w-3 h-3" />
            {lang === 'fr' ? 'Terminer' : 'Done'}
          </button>
        </div>
      )}

      {/* Selection Cycling Pill (Tab) : objets superposés au point */}
      {!dragEntity && !windowSelect && !editingZoneId && !editingFlowLineId && pickStack && pickStack.candidates.length > 1 && tool === 'select' && (
        <div className="absolute top-14 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-full bg-amber-500 text-slate-950 border border-amber-300 shadow-lg text-[11px] font-semibold flex items-center gap-2 z-20 pointer-events-none max-w-[92%]">
          <Layers className="w-3.5 h-3.5 shrink-0" />
          <span className="whitespace-nowrap">
            {lang === 'fr' ? 'Objets superposés' : 'Stacked objects'} {pickStack.index + 1}/{pickStack.candidates.length}
          </span>
          <span className="font-mono font-bold truncate">
            {describePickTarget(pickStack.candidates[pickStack.index] ?? pickStack.candidates[0])}
          </span>
          <span className="opacity-70 whitespace-nowrap">Tab · ⇧Tab</span>
        </div>
      )}

      {/* Active Tool Helper Banner (non-drawing tools + rich free measure readout) */}
      {(tool === 'add-node' || tool === 'add-segment' || tool === 'place-bhs' || tool === 'window-select' || tool === 'measure-dist' || tool === 'measure-area' || measureReadout) && (
        <div className="absolute top-14 left-3 px-3 py-1.5 rounded-lg bg-sky-700 dark:bg-sky-600 text-white text-[11px] font-medium shadow-md flex items-center gap-2.5 z-10 flex-wrap max-w-[90vw]">
          {tool === 'window-select' && (lang === 'fr' ? 'Glissez : gauche→droite = fenêtre (inclus), droite→gauche = croisement. Maj = ajouter à la sélection.' : 'Drag: left→right = window (inside), right→left = crossing. Shift = add to selection.')}
          {tool === 'add-node' && (lang === 'fr' ? 'Cliquez sur le plan pour placer un nœud.' : 'Click plan to place a node.')}
          {tool === 'add-segment' && (connectStartNodeId ? (lang === 'fr' ? 'Cliquez le nœud de destination.' : 'Click destination node.') : (lang === 'fr' ? 'Cliquez le nœud de départ.' : 'Click start node.'))}
          {tool === 'place-bhs' && pendingBhsType && (lang === 'fr' ? `Placement BHS (${pendingBhsType}) : cliquez sur le plan.` : `Place BHS (${pendingBhsType}): click plan.`)}
          {(tool === 'measure-dist' || tool === 'measure-area') && !measureReadout && (
            <span>
              {lang === 'fr'
                ? 'Mesure libre (D) : cliquez des points sur le plan (Entrée ou clic sur le 1er point pour fermer en surface).'
                : 'Free measure (D): click points on plan (Enter or click first point to close area).'}
            </span>
          )}
          {measureReadout && (
            <span className="font-mono font-semibold flex items-center gap-2">
              {measureReadout.lastSeg !== null && (
                <span>Seg {measureReadout.lastSeg.toFixed(2)} m</span>
              )}
              <span>· {measureIsClosed ? (lang === 'fr' ? 'Pér.' : 'Perim.') : 'L'} {measureReadout.perimeter.toFixed(2)} m</span>
              {measureReadout.area !== null && (
                <span className="px-1.5 py-0.5 rounded bg-white/20">S {measureReadout.area.toFixed(2)} m²</span>
              )}
            </span>
          )}
          {measurePts.length >= 3 && !measureClosed && tool === 'measure-dist' && (
            <button
              type="button"
              onClick={() => setMeasureClosed(true)}
              className="px-1.5 py-0.5 rounded bg-white/20 hover:bg-white/30 text-[10px] font-semibold cursor-pointer"
            >
              {lang === 'fr' ? 'Fermer (surface)' : 'Close (area)'}
            </button>
          )}
          {measurePts.length > 0 && (
            <button
              type="button"
              onClick={() => { setMeasurePts([]); setMeasureClosed(false); }}
              className="underline text-[10px] cursor-pointer"
            >
              {lang === 'fr' ? 'Réinitialiser' : 'Reset'}
            </button>
          )}
          {(tool === 'measure-dist' || tool === 'measure-area') && (
            <button
              type="button"
              onClick={() => { setMeasurePts([]); setMeasureClosed(false); setTool('select'); }}
              className="underline text-[10px] opacity-85 hover:opacity-100 cursor-pointer"
            >
              {lang === 'fr' ? 'Quitter' : 'Exit'}
            </button>
          )}
        </div>
      )}

      {/* Contextual Drawing Studio Panel (Zone Rect/Poly, Animated Flow Line, Vertical Circulation) */}
      {isDrawingTool && tool !== 'split-zone' && (
        <DrawingStudioBar
          tool={tool}
          project={project}
          activeLevelId={activeLevelId}
          snap={snapSettings}
          onChangeSnap={setSnapSettings}
          zoneDraft={zoneDraft}
          onChangeZoneDraft={setZoneDraft}
          verticalDraft={verticalDraft}
          onChangeVerticalDraft={setVerticalDraft}
          flowDraft={flowDraft}
          onChangeFlowDraft={setFlowDraft}
          draftPointCount={draftPts.length}
          onFinishDraft={handleFinishDraft}
          onUndoDraftPoint={() => setDraftPts((prev) => prev.slice(0, -1))}
          onCancelDraft={handleCancelDraft}
          lang={lang}
        />
      )}

      {/* Interactive Passenger / Transfer / Goods / Waste / Crew Process Sidebar */}
      {processPanelOpen && !isDrawingTool && (
        <FlowProcessSidebar
          onClose={() => setProcessPanelOpen(false)}
          onDeployTemplate={(tpl) => {
            const center = { x: vb.x + vb.w / 2, y: -(vb.y + vb.h / 2) };
            onDeployFlowTemplate(tpl, center);
            setProcessPanelOpen(false);
          }}
          lang={lang}
        />
      )}

      {/* Slide-out Vertical Circulation Reference Table */}
      {verticalTableOpen && (
        <VerticalCirculationTable
          project={project}
          activeLevelId={activeLevelId}
          onFocusNode={(node) => {
            setVb((prev) => ({
              ...prev,
              x: node.position.x - prev.w / 2,
              y: -node.position.y - prev.h / 2,
            }));
            onSelect({ kind: 'NODE', id: node.id });
          }}
          onClose={() => setVerticalTableOpen(false)}
          lang={lang}
        />
      )}

      {/* Top-Right Active Level Indicator Pill */}
      {activeLevel && (
        <div className="kjl-bevel absolute top-3 right-3 px-3 py-1.5 rounded-xl border studio-border studio-glass shadow-sm flex items-center gap-2 z-10 text-xs">
          <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: activeLevel.colorHex }} />
          <div>
            <div className="font-mono text-[11px] font-bold studio-ink leading-tight">
              {activeLevel.code} · {activeLevel.elevationMeters >= 0 ? '+' : ''}{activeLevel.elevationMeters.toFixed(1)} m
            </div>
            <div className="text-[10px] studio-ink-muted leading-tight">{lang === 'fr' ? activeLevel.name : (activeLevel.nameEn ?? activeLevel.name)}</div>
          </div>
        </div>
      )}

      {/* Hover Tooltip */}
      {hoverZone && (
        <div className="kjl-bevel absolute top-16 right-3 w-56 rounded-xl border studio-border studio-glass shadow-lg p-3 z-10 pointer-events-none">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] font-bold studio-ink">{hoverZone.code}</span>
            <span className="font-mono text-[10px] studio-ink-muted">{hoverZone.areaMeters2.toFixed(1)} m²</span>
          </div>
          <div className="text-xs font-medium studio-ink mt-0.5 truncate">{hoverZone.name}</div>
          <div className="text-[10px] studio-ink-muted mt-1 flex items-center justify-between">
            <span>{catById.get(hoverZone.categoryId)?.name ?? ''}</span>
            <span>{Math.round(hoverZone.identificationConfidence * 100)}% conf.</span>
          </div>
        </div>
      )}

      {/* Floating PMR / Evacuation Path Panel */}
      {pmrPanelOpen && (
        <PmrPathPanel
          lang={lang}
          project={project}
          activeLevelId={activeLevelId}
          fromZoneId={pmrFromZoneId}
          toZoneId={pmrToZoneId}
          minWidthM={pmrMinWidthM}
          result={pmrPathResult}
          nominalResult={pmrNominalResult}
          blockedZoneIds={pmrBlockedZoneIds}
          blockedOpeningIds={pmrBlockedOpeningIds}
          pickTarget={pmrPickTarget}
          onChangeFrom={setPmrFromZoneId}
          onChangeTo={setPmrToZoneId}
          onChangeMinWidth={setPmrMinWidthM}
          onToggleBlockedZone={(id) => setPmrBlockedZoneIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])}
          onToggleBlockedOpening={(id) => setPmrBlockedOpeningIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])}
          onClearBlocked={() => { setPmrBlockedZoneIds([]); setPmrBlockedOpeningIds([]); }}
          onSetPickTarget={setPmrPickTarget}
          onClear={() => {
            setPmrFromZoneId('');
            setPmrToZoneId(PMR_EXTERIOR);
            setPmrMinWidthM(0.9);
            setPmrBlockedZoneIds([]);
            setPmrBlockedOpeningIds([]);
            setPmrPickTarget('from');
          }}
          onClose={() => {
            setPmrPanelOpen(false);
            setPmrPickTarget(null);
          }}
        />
      )}

      {/* Floating Dedicated Bays & Openings Manager Window */}
      {openingsPanelOpen && (
        <OpeningsManagerPanel
          lang={lang}
          project={project}
          activeLevelId={activeLevelId}
          selectedOpeningId={selectedTargets.find((t) => t.kind === 'OPENING')?.id ?? null}
          topoReport={topoReport}
          detectedCandidates={topoOpenings ?? []}
          placementActive={tool === 'add-opening'}
          placementPreset={openingPlacementPreset}
          showAllModes={showOpeningsAllModes}
          onToggleShowAllModes={setShowOpeningsAllModes}
          onChangePlacementPreset={setOpeningPlacementPreset}
          onTogglePlacementMode={(active) => {
            setTool(active ? 'add-opening' : 'select');
            if (active) setShowOpeningsAllModes(true);
          }}
          onSelectOpening={(id) => onSelect(id ? { kind: 'OPENING', id } : null)}
          onFocusPoint={(pt) => {
            setVb((prev) => ({ ...prev, x: pt.x - prev.w / 2, y: -pt.y - prev.h / 2 }));
          }}
          onCreateOpening={(input) => onCreateOpening?.(input)}
          onUpdateOpening={(id, patch) => onUpdateOpening?.(id, patch)}
          onResizeOpening={(id, w) => {
            if (onResizeOpening) onResizeOpening(id, w);
            else onUpdateOpening?.(id, { widthMeters: { value: w, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false } });
          }}
          onMoveOpening={(id, pos, ang) => onMoveOpening?.(id, pos, ang)}
          onDuplicateOpening={(id) => onDuplicateOpening?.(id)}
          onDeleteOpening={(id) => onDeleteOpening?.(id)}
          onRegisterDetected={onRegisterDetectedOpenings}
          onClose={() => {
            setOpeningsPanelOpen(false);
            if (tool === 'add-opening') setTool('select');
          }}
        />
      )}

      {/* Floating Real-Time Flow Speed Panel (Passagers / Bagages / Véhicules / PMR + Pulse 24h) */}
      {showTimelineBar && speedPanelOpen && (
        <FlowSpeedPanel
          lang={lang}
          isPlaying={isPlaying}
          onTogglePlay={onTogglePlay}
          globalSpeed={animSpeed}
          onChangeGlobalSpeed={onChangeAnimSpeed}
          paxSpeed={paxSpeed}
          onChangePaxSpeed={(v) => onChangePaxSpeed?.(v)}
          baggageSpeed={baggageSpeed}
          onChangeBaggageSpeed={(v) => onChangeBaggageSpeed?.(v)}
          vehicleSpeed={vehicleSpeed}
          onChangeVehicleSpeed={(v) => onChangeVehicleSpeed?.(v)}
          pmrSpeed={pmrSpeed}
          onChangePmrSpeed={(v) => onChangePmrSpeed?.(v)}
          pulseEnabled={pulseEnabled}
          onTogglePulse={setPulseEnabled}
          pulseHour={pulseHour}
          onChangePulseHour={setPulseHour}
          onResetAll={() => {
            onChangeAnimSpeed(1);
            onChangePaxSpeed?.(1);
            onChangeBaggageSpeed?.(1);
            onChangeVehicleSpeed?.(1);
            onChangePmrSpeed?.(1);
            setPulseEnabled(false);
          }}
          onClose={() => setSpeedPanelOpen(false)}
        />
      )}

      {/* Floating Bottom-Center Animation Timeline */}
      {showTimelineBar && (
        <div className="kjl-float-in kjl-bevel-card kjl-bevel absolute bottom-11 left-1/2 -translate-x-1/2 flex items-center gap-2 px-3 py-2 rounded-2xl border studio-border studio-glass shadow-xl z-10 max-w-[92%]">
          <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 text-[9.5px] font-bold tracking-wide whitespace-nowrap">
            {lang === 'fr' ? 'ANIMATION VISUELLE' : 'VISUAL ANIMATION'}
          </span>
          <button type="button" onClick={onTogglePlay} title={isPlaying ? 'Pause' : 'Play'} className="w-7 h-7 rounded-full bg-sky-600 text-white flex items-center justify-center hover:bg-sky-700 cursor-pointer shrink-0">
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
          </button>
          <button
            type="button"
            onClick={() => {
              animTimeRef.current = 0;
              phaseByKindRef.current = { PASSENGER: 0, BAGGAGE: 0, VEHICLE: 0, PMR: 0 };
              setTimelineSec(0);
              renderParticlesToDom(0);
              onStopAnim();
            }}
            title="Stop / Reset"
            className="p-1.5 rounded-lg studio-ink-2 hover:bg-slate-500/10 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            min={0}
            max={timelineMaxSec}
            step={0.2}
            value={timelineSec}
            onChange={(e) => {
              const v = Number(e.target.value);
              animTimeRef.current = v;
              phaseByKindRef.current = {
                PASSENGER: v * paxSpeed,
                BAGGAGE: v * baggageSpeed,
                VEHICLE: v * vehicleSpeed,
                PMR: v * pmrSpeed,
              };
              setTimelineSec(v);
              renderParticlesToDom(v);
            }}
            className="w-28 sm:w-44 accent-sky-600 cursor-pointer"
          />
          <span className="font-mono text-[10px] studio-ink-muted w-9 text-right tabular-nums">{timelineSec.toFixed(0)}s</span>
          {pulseEnabled && (
            <span
              className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-semibold border whitespace-nowrap ${
                pulseState.level === 'CRITIQUE'
                  ? 'bg-rose-500/15 border-rose-500/35 text-rose-600 dark:text-rose-300'
                  : pulseState.level === 'SOUTENU'
                    ? 'bg-amber-500/15 border-amber-500/35 text-amber-700 dark:text-amber-300'
                    : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              {pulseState.label} · {pulseState.loadPct}%
            </span>
          )}
          <div className="inline-flex items-center gap-1 text-[10px] font-mono studio-ink-2 border-l studio-border pl-2">
            <FastForward className="w-3 h-3 studio-ink-muted" />
            <select value={animSpeed} onChange={(e) => onChangeAnimSpeed(Number(e.target.value))} className="bg-transparent focus:outline-none cursor-pointer">
              <option value={0.25}>0.25×</option>
              <option value={0.5}>0.5×</option>
              <option value={1}>1×</option>
              <option value={2}>2×</option>
              <option value={4}>4×</option>
            </select>
          </div>
          {onChangePaxSpeed && onChangeBaggageSpeed && (() => {
            const anyCustom = paxSpeed !== 1 || baggageSpeed !== 1 || vehicleSpeed !== 1 || pmrSpeed !== 1;
            const customCount = [paxSpeed, baggageSpeed, vehicleSpeed, pmrSpeed].filter((v) => v !== 1).length;
            return (
              <button
                type="button"
                onClick={() => setSpeedPanelOpen((v) => !v)}
                title={lang === 'fr' ? 'Ajuster la vitesse des flux (passagers, bagages, véhicules, PMR)' : 'Adjust flow speeds (pax, baggage, vehicles, PMR)'}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  speedPanelOpen || anyCustom
                    ? 'bg-sky-500/15 border-sky-500/40 text-sky-700 dark:text-sky-300'
                    : 'studio-border studio-ink-2 hover:bg-slate-500/10'
                }`}
              >
                <SlidersHorizontal className="w-3 h-3 shrink-0" />
                <span className="hidden sm:inline">{lang === 'fr' ? 'Vitesses' : 'Speeds'}</span>
                {anyCustom && (
                  <span className="font-mono text-[9.5px] tabular-nums opacity-85">
                    {customCount > 2
                      ? `${customCount}×`
                      : `P${paxSpeed.toFixed(1)}·B${baggageSpeed.toFixed(1)}${vehicleSpeed !== 1 ? `·V${vehicleSpeed.toFixed(1)}` : ''}${pmrSpeed !== 1 ? `·M${pmrSpeed.toFixed(1)}` : ''}`}
                  </span>
                )}
              </button>
            );
          })()}
          <label className="hidden lg:inline-flex items-center gap-1 text-[10px] studio-ink-muted border-l studio-border pl-2 cursor-pointer" title="Densité de particules">
            <span>ρ</span>
            <input type="range" min={0.4} max={2} step={0.2} value={densityFactor} onChange={(e) => onChangeDensity(Number(e.target.value))} className="w-14 accent-sky-600" />
          </label>
          <button
            type="button"
            onClick={onToggleProgressiveReveal}
            title={lang === 'fr' ? 'Apparition progressive' : 'Progressive reveal'}
            className={`hidden sm:inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium cursor-pointer ${progressiveReveal ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300' : 'studio-ink-muted hover:bg-slate-500/10'}`}
          >
            {lang === 'fr' ? 'Prog.' : 'Reveal'}
          </button>
        </div>
      )}

      {/* Bottom-Right Compact Dynamic Legend */}
      {visibility.legend && (
        <div className="kjl-float-in kjl-bevel-card kjl-bevel hidden lg:flex absolute bottom-11 right-3 flex-col gap-1 p-2.5 rounded-xl border studio-border studio-glass shadow-sm z-10 text-[10px] max-w-[215px]">
          <div className="font-semibold tracking-wider studio-ink-muted flex items-center justify-between gap-2">
            <span>{lang === 'fr' ? 'LÉGENDE FLUX & CIRC.' : 'FLOW & CIRC. LEGEND'}</span>
            <ArrowUpDown className="w-3 h-3" />
          </div>
          {[
            { c: project.graphicStyle.flowColors.departure, label: lang === 'fr' ? 'Passagers Départ' : 'Departures' },
            { c: project.graphicStyle.flowColors.arrival, label: lang === 'fr' ? 'Passagers Arrivée' : 'Arrivals' },
            { c: '#8B5CF6', label: 'Transfer Passengers' },
            { c: '#16A34A', label: 'Goods Flow' },
            { c: '#9F1239', label: 'Waste Flow' },
            { c: '#22C55E', label: 'Crew & Staff' },
          ].map((it) => (
            <div key={it.label} className="flex items-center gap-1.5 studio-ink-2">
              <span className="w-2.5 h-1 rounded-full shrink-0" style={{ backgroundColor: it.c }} />
              <span className="truncate">{it.label}</span>
            </div>
          ))}
          <div className="border-t studio-border mt-0.5 pt-1 grid grid-cols-2 gap-x-2 gap-y-0.5">
            {VERTICAL_ELEMENT_PRESETS.map((v) => (
              <div key={v.category} className="flex items-center gap-1 studio-ink-2">
                <span className="w-2 h-2 rounded-[2px] shrink-0" style={{ backgroundColor: v.colorHex }} />
                <span className="font-mono text-[9px] truncate">{v.category}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TopoTwin legend (exact coverage symbology) */}
      {symbology === 'TOPO_COVERAGE' && topoReport && (
        <div className="kjl-bevel absolute left-3 bottom-10 z-20 rounded-xl border studio-border studio-glass shadow-lg px-3 py-2 text-[10.5px] studio-ink max-w-[86vw]">
          <div className="font-display font-bold text-[11px] mb-1">
            {lang === 'fr' ? 'Couverture TopoTwin — calcul exact des polygones' : 'TopoTwin Coverage — exact polygon math'}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5">
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-[3px] bg-red-600/70 border border-red-700" />{lang === 'fr' ? 'Recouvrement exact' : 'Exact overlap'} ({topoReport.overlaps.length})</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-[3px] bg-teal-700/70 border border-teal-800" />{lang === 'fr' ? 'Frontière partagée' : 'Shared boundary'} ({topoReport.sharedBoundaries.filter((s) => s.sharedLengthM >= 0.05).length})</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-[3px] bg-emerald-500/50 border border-emerald-600" />{lang === 'fr' ? 'Couverture saine / isolée' : 'Clean / isolated'}</span>
          </div>
          <div className="font-mono text-[10px] studio-ink-muted mt-1">
            {(project.openings ?? []).filter((op) => op.levelId === activeLevelId).length} {lang === 'fr' ? 'ouverture(s) enregistrée(s)' : 'registered opening(s)'} · {(topoOpenings ?? []).filter((cand) => !openingCandidateMatchesStored(cand, project.openings ?? [])).length} {lang === 'fr' ? 'détectée(s) (tirets ambre)' : 'detected (amber dashes)'} · {lang === 'fr' ? 'cliquer une ouverture pour l’éditer' : 'click an opening to edit it'}
          </div>
          <div className="font-mono text-[10px] studio-ink-muted mt-1">
            {topoReport.levels.map((l) => `${Math.round(l.unionEstimateM2)} m² · ${l.overlapPairSumM2.toFixed(1)} m² overlap · ${l.sliverPairCount} sliver(s)`).join('  |  ')}
          </div>
        </div>
      )}

      {/* PMR & Security Compliance Cartography Legend */}
      {symbology === 'COMPLIANCE' && complianceSummary && (
        <div className="kjl-bevel absolute left-3 bottom-10 z-20 rounded-xl border studio-border studio-glass shadow-lg px-3 py-2 text-[10.5px] studio-ink max-w-[86vw]">
          <div className="font-display font-bold text-[11px] mb-1">
            {lang === 'fr' ? 'Cartographie Conformité PMR & Sûreté Airside' : 'PMR & Airside Security Compliance Map'}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5">
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-[3px] bg-emerald-500/70 border border-emerald-700" />{lang === 'fr' ? 'Conforme' : 'Compliant'} ({complianceSummary.ok})</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-[3px] bg-amber-500/75 border border-amber-700" />{lang === 'fr' ? 'Vigilance / inaccessible PMR' : 'Warning / PMR unreachable'} ({complianceSummary.warn})</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-[3px] bg-rose-600/80 border border-rose-800" />{lang === 'fr' ? 'Critique (sûreté / sans issue PMR)' : 'Critical (security / no PMR egress)'} ({complianceSummary.crit})</span>
          </div>
          <div className="font-mono text-[10px] studio-ink-muted mt-1">
            {lang === 'fr'
              ? `Seuil PMR ${pmrMinWidthM.toFixed(2)} m · ${complianceSummary.narrowCount} baie(s) trop étroite(s)`
              : `PMR min ${pmrMinWidthM.toFixed(2)} m · ${complianceSummary.narrowCount} narrow bay(s)`}
          </div>
        </div>
      )}

      {/* Bottom Status Strip (Coordinates, Scale, Object Counts) */}
      <div className="kjl-bevel absolute bottom-0 inset-x-0 h-7 px-3 border-t studio-border studio-glass flex items-center justify-between text-[10px] font-mono studio-ink-muted z-10">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <Crosshair className="w-3 h-3" />
            {cursorWcs ? `X ${cursorWcs.x.toFixed(1)} · Y ${cursorWcs.y.toFixed(1)} m` : 'WCS (m)'}
          </span>
          <div className="relative" ref={snapPopoverRef}>
            <button
              type="button"
              onClick={() => setSnapPopoverOpen((v) => !v)}
              title={lang === 'fr' ? 'Accrochage magnétique (M) : sommets, milieux, axes, ortho, grille' : 'Magnetic snap (M): vertices, midpoints, axes, ortho, grid'}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-semibold cursor-pointer transition-colors ${
                snapSettings.enabled
                  ? 'bg-sky-500/18 text-sky-700 dark:text-sky-300 border border-sky-500/35'
                  : 'studio-ink-muted hover:bg-slate-500/15 border border-transparent'
              }`}
            >
              <Magnet className="w-3 h-3" />
              <span>{snapSettings.enabled ? `SNAP:${snapState.kind === 'NONE' ? 'ON' : snapState.kind}` : 'SNAP:OFF'}</span>
              {snapSettings.ortho && snapSettings.enabled ? <span>·ORTHO</span> : null}
            </button>
            {snapPopoverOpen && (
              <div className="kjl-popover-in absolute left-0 bottom-[calc(100%+6px)] w-52 rounded-xl border studio-border studio-surface shadow-xl p-2 z-40 space-y-1 text-[10.5px] font-sans">
                <div className="flex items-center justify-between pb-1 border-b studio-border">
                  <span className="font-bold uppercase tracking-wider studio-ink-muted">
                    {lang === 'fr' ? 'Accrochage (M)' : 'Snapping (M)'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSnapSettings({ ...snapSettings, enabled: !snapSettings.enabled })}
                    className={`px-1.5 py-0.5 rounded font-mono text-[9.5px] font-bold cursor-pointer ${
                      snapSettings.enabled ? 'bg-sky-600 text-white' : 'bg-slate-500/20 studio-ink-2'
                    }`}
                  >
                    {snapSettings.enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
                {([
                  { key: 'snapToVertices', fr: 'Sommets & extrémités', en: 'Vertices & endpoints' },
                  { key: 'snapToMidpoints', fr: 'Milieux de segments', en: 'Midpoints' },
                  { key: 'snapToNodes', fr: 'Nœuds de circulation', en: 'Nodes' },
                  { key: 'snapToIntersections', fr: 'Intersections', en: 'Intersections' },
                  { key: 'snapToAxes', fr: 'Guides d’axes H / V', en: 'Axis guides H / V' },
                  { key: 'ortho', fr: 'Mode Ortho 90° (O)', en: 'Ortho 90° (O)' },
                  { key: 'snapToGrid', fr: `Grille (${snapSettings.gridStep} m)`, en: `Grid (${snapSettings.gridStep} m)` },
                ] as const).map((item) => {
                  const checked = item.key === 'snapToAxes'
                    ? snapSettings.snapToAxes !== false
                    : Boolean(snapSettings[item.key]);
                  return (
                    <label key={item.key} className="flex items-center justify-between gap-2 px-1 py-0.5 rounded hover:bg-slate-500/10 cursor-pointer studio-ink">
                      <span>{lang === 'fr' ? item.fr : item.en}</span>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => setSnapSettings({ ...snapSettings, [item.key]: !checked })}
                        className="accent-sky-600 rounded"
                      />
                    </label>
                  );
                })}
              </div>
            )}
          </div>
          <span className="hidden md:inline">
            {levelZones.length} zones · {levelNodes.length} nœuds · {levelFlowLines.length} flux · {levelEquipment.length} BHS
          </span>
          {(tool === 'select' || tool === 'window-select') && (
            <span className="hidden xl:inline text-sky-500 dark:text-sky-300 font-semibold">
              {lang === 'fr' ? 'L=Calques · D=Mesure · M=Snap · I=Isoler' : 'L=Layers · D=Measure · M=Snap · I=Isolate'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden md:inline-flex items-center gap-1.5">
            <span className="inline-block w-10 h-0.5 bg-current" />
            {scaleMeters} m
          </span>
          <span className="uppercase">{activeModule}</span>
        </div>
      </div>
    </div>
  );
}

