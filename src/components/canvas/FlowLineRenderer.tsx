import React from 'react';
import type { DrawnFlowLine, FlowArrowHead, Point2D } from '../../schema/types';
import { buildFlowSvgPath } from '../../engines/cadDrawingEngine';

interface FlowLineRendererProps {
  line: DrawnFlowLine;
  selected: boolean;
  isPlaying: boolean;
  globalSpeed: number;
  dark: boolean;
  onSelect: (e: React.MouseEvent) => void;
  /** Double-clic : passer la ligne en édition de sommets (canvas). */
  onDoubleClick?: (e: React.MouseEvent) => void;
}

function markerUrlFor(head: FlowArrowHead, idPrefix: string): string | undefined {
  if (head === 'none') return undefined;
  return `url(#${idPrefix}-${head})`;
}

function computeEndpointAngleDeg(points: Point2D[], atEnd: boolean): number {
  if (points.length < 2) return 0;
  const a = atEnd ? points[points.length - 2] : points[1];
  const b = atEnd ? points[points.length - 1] : points[0];
  return (Math.atan2(-(b.y - a.y), b.x - a.x) * 180) / Math.PI;
}

function renderCustomHead(head: FlowArrowHead, pt: Point2D, angleDeg: number, color: string, width: number, key: string) {
  if (head === 'none') return null;
  const sx = pt.x;
  const sy = -pt.y;
  const s = Math.max(1.2, width * 1.15);
  if (head === 'dot') {
    return <circle key={key} cx={sx} cy={sy} r={s * 0.9} fill={color} stroke="#FFFFFF" strokeWidth={0.28} />;
  }
  if (head === 'bar') {
    return (
      <g key={key} transform={`translate(${sx}, ${sy}) rotate(${angleDeg})`}>
        <line x1={0} y1={-s * 1.4} x2={0} y2={s * 1.4} stroke={color} strokeWidth={Math.max(0.45, width * 0.45)} strokeLinecap="round" />
      </g>
    );
  }
  if (head === 'triangle') {
    return (
      <g key={key} transform={`translate(${sx}, ${sy}) rotate(${angleDeg})`}>
        <path d={`M ${-s * 2.1} ${-s * 1.1} L ${s * 0.4} 0 L ${-s * 2.1} ${s * 1.1} Z`} fill={color} stroke="#FFFFFF" strokeWidth={0.2} />
      </g>
    );
  }
  // Classic aviation chevron arrow
  return (
    <g key={key} transform={`translate(${sx}, ${sy}) rotate(${angleDeg})`}>
      <path d={`M ${-s * 2.0} ${-s * 1.15} L ${s * 0.4} 0 L ${-s * 2.0} ${s * 1.15} L ${-s * 1.25} 0 Z`} fill={color} />
    </g>
  );
}

/**
 * Renders a DrawnFlowLine with any of the 8 modern animated styles:
 * solid | dashed | dotted | double | chevron | neon | beads | arrows
 */
export function FlowLineRenderer({
  line, selected, isPlaying, globalSpeed, dark, onSelect, onDoubleClick,
}: FlowLineRendererProps) {
  if (!line.visible || line.points.length < 2) return null;

  const d = buildFlowSvgPath(line.points, line.routing, 3.0);
  const effectiveAnim = line.animated && line.animationDir !== 'none' && isPlaying;
  const speed = Math.max(0.25, line.animationSpeed * globalSpeed);
  const rev = line.animationDir === 'reverse';
  const durShort = `${Math.max(0.32, 1.4 / speed).toFixed(2)}s`;
  const durLong = `${Math.max(0.45, 2.2 / speed).toFixed(2)}s`;
  const baseW = Math.max(0.55, line.width);
  const col = line.colorHex;
  const animCls = effectiveAnim ? (rev ? 'kjl-animated-flow-rev' : 'kjl-animated-flow') : undefined;
  const animLongCls = effectiveAnim ? (rev ? 'kjl-animated-flow-long-rev' : 'kjl-animated-flow-long') : undefined;

  const firstPt = line.points[0];
  const lastPt = line.points[line.points.length - 1];
  const endAngle = computeEndpointAngleDeg(line.points, true);
  const startAngle = computeEndpointAngleDeg(line.points, false);

  return (
    <g onClick={onSelect} onDoubleClick={onDoubleClick} className="cursor-pointer" opacity={line.opacity}>
      {/* Wide invisible hit target for easy selection */}
      <path d={d} fill="none" stroke="transparent" strokeWidth={Math.max(4.5, baseW * 3)} />

      {/* Selection halo */}
      {selected && (
        <path
          d={d}
          fill="none"
          stroke={dark ? '#38BDF8' : '#0284C7'}
          strokeWidth={baseW + 2.4}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={0.38}
        />
      )}

      {/* Optional neon / halo under-glow */}
      {(line.glow || line.lineStyle === 'neon') && (
        <path
          d={d}
          fill="none"
          stroke={col}
          strokeWidth={baseW * (line.lineStyle === 'neon' ? 3.2 : 2.3)}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={dark ? 0.34 : 0.2}
          filter="url(#kjl-glow)"
          className={effectiveAnim && line.lineStyle === 'neon' ? 'kjl-neon-flow' : undefined}
        />
      )}

      {/* Style-specific stroke layers */}
      {line.lineStyle === 'solid' && (
        <>
          <path d={d} fill="none" stroke={col} strokeWidth={baseW} strokeLinecap="round" strokeLinejoin="round" />
          {effectiveAnim && (
            <path
              d={d}
              fill="none"
              stroke="#FFFFFF"
              strokeWidth={Math.max(0.32, baseW * 0.36)}
              strokeDasharray="4 14"
              strokeLinecap="round"
              opacity={0.85}
              className={animCls}
              style={{ animationDuration: durShort }}
            />
          )}
        </>
      )}

      {line.lineStyle === 'dashed' && (
        <path
          d={d}
          fill="none"
          stroke={col}
          strokeWidth={baseW}
          strokeDasharray="4.5 2.8"
          strokeLinecap="butt"
          strokeLinejoin="round"
          className={animCls}
          style={effectiveAnim ? { animationDuration: durShort } : undefined}
        />
      )}

      {line.lineStyle === 'dotted' && (
        <path
          d={d}
          fill="none"
          stroke={col}
          strokeWidth={baseW * 1.15}
          strokeDasharray="0.2 3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={animCls}
          style={effectiveAnim ? { animationDuration: durShort } : undefined}
        />
      )}

      {line.lineStyle === 'double' && (
        <>
          <path d={d} fill="none" stroke={col} strokeWidth={baseW * 1.9} strokeLinecap="round" strokeLinejoin="round" />
          <path
            d={d}
            fill="none"
            stroke={dark ? '#0D1423' : '#FFFFFF'}
            strokeWidth={baseW * 0.72}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {effectiveAnim && (
            <path
              d={d}
              fill="none"
              stroke={col}
              strokeWidth={baseW * 0.42}
              strokeDasharray="2.8 6.2"
              strokeLinecap="round"
              className={animCls}
              style={{ animationDuration: durShort }}
            />
          )}
        </>
      )}

      {line.lineStyle === 'chevron' && (
        <>
          <path d={d} fill="none" stroke={col} strokeWidth={baseW * 1.45} opacity={0.28} strokeLinecap="round" strokeLinejoin="round" />
          <path
            d={d}
            fill="none"
            stroke={col}
            strokeWidth={baseW}
            strokeDasharray="2.2 2.4 0.8 2.4"
            strokeLinecap="square"
            strokeLinejoin="round"
            className={animLongCls}
            style={effectiveAnim ? { animationDuration: durLong } : undefined}
          />
        </>
      )}

      {line.lineStyle === 'neon' && (
        <>
          <path d={d} fill="none" stroke={col} strokeWidth={baseW * 1.2} strokeLinecap="round" strokeLinejoin="round" />
          <path
            d={d}
            fill="none"
            stroke="#FFFFFF"
            strokeWidth={Math.max(0.32, baseW * 0.42)}
            strokeDasharray={effectiveAnim ? '8 10' : 'none'}
            strokeLinecap="round"
            opacity={0.92}
            className={animLongCls}
            style={effectiveAnim ? { animationDuration: durLong } : undefined}
          />
        </>
      )}

      {line.lineStyle === 'beads' && (
        <>
          <path d={d} fill="none" stroke={col} strokeWidth={baseW * 0.48} opacity={0.5} strokeLinecap="round" strokeLinejoin="round" />
          <path
            d={d}
            fill="none"
            stroke={col}
            strokeWidth={baseW * 1.75}
            strokeDasharray="0.15 7.2"
            strokeLinecap="round"
            className={animLongCls}
            style={effectiveAnim ? { animationDuration: durLong } : undefined}
          />
          <path
            d={d}
            fill="none"
            stroke="#FFFFFF"
            strokeWidth={baseW * 0.65}
            strokeDasharray="0.15 7.2"
            strokeLinecap="round"
            className={animLongCls}
            style={effectiveAnim ? { animationDuration: durLong } : undefined}
          />
        </>
      )}

      {line.lineStyle === 'arrows' && (
        <>
          <path d={d} fill="none" stroke={col} strokeWidth={baseW * 0.9} opacity={0.45} strokeLinecap="round" strokeLinejoin="round" />
          <path
            d={d}
            fill="none"
            stroke={col}
            strokeWidth={baseW * 1.05}
            strokeDasharray="5 4"
            strokeLinecap="round"
            strokeLinejoin="round"
            markerMid={markerUrlFor('arrow', 'kjl-fl-mid')}
            className={animCls}
            style={effectiveAnim ? { animationDuration: durShort } : undefined}
          />
        </>
      )}

      {/* Custom crisp start/end arrowheads */}
      {renderCustomHead(line.startHead, firstPt, startAngle, col, baseW, 'start')}
      {renderCustomHead(line.endHead, lastPt, endAngle, col, baseW, 'end')}

      {/* Callout Tags ("From Level 2" / "To Level 1 Remote gates") */}
      {line.calloutFrom && (
        <g transform={`translate(${firstPt.x}, ${-firstPt.y - 4.2})`} pointerEvents="none">
          <rect
            x={-(line.calloutFrom.length * 0.62 + 2.2) / 2}
            y={-2.4}
            width={line.calloutFrom.length * 0.62 + 2.2}
            height={3.2}
            rx={0.7}
            fill={col}
          />
          <text x={0} y={-0.3} textAnchor="middle" fontSize={1.45} fontWeight={700} fill="#FFFFFF" fontFamily="var(--font-sans)">
            {line.calloutFrom}
          </text>
        </g>
      )}
      {line.calloutTo && (
        <g transform={`translate(${lastPt.x}, ${-lastPt.y + 4.8})`} pointerEvents="none">
          <rect
            x={-(line.calloutTo.length * 0.62 + 2.2) / 2}
            y={-2.0}
            width={line.calloutTo.length * 0.62 + 2.2}
            height={3.2}
            rx={0.7}
            fill={col}
          />
          <text x={0} y={0.1} textAnchor="middle" fontSize={1.45} fontWeight={700} fill="#FFFFFF" fontFamily="var(--font-sans)">
            {line.calloutTo}
          </text>
        </g>
      )}

      {/* Numbered Process Step Badges ① ② ③ ... */}
      {line.showStepNumbers && line.steps.map((st) => (
        <g key={st.id} transform={`translate(${st.position.x}, ${-st.position.y})`}>
          <circle
            r={2.15}
            fill={dark ? '#0F172A' : '#1E293B'}
            stroke="#FFFFFF"
            strokeWidth={0.42}
          />
          <text
            y={0.72}
            textAnchor="middle"
            fontSize={1.85}
            fontWeight={800}
            fill="#FFFFFF"
            fontFamily="var(--font-mono)"
            pointerEvents="none"
          >
            {st.stepNumber}
          </text>
        </g>
      ))}
    </g>
  );
}
