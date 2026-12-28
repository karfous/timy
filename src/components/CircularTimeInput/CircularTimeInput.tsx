import React, { useRef, useState } from 'react';
import { Card } from '../Card';
import styles from './CircularTimeInput.module.css';

export interface CircularTimeInputProps {
  label: string;
  valueSec: number;
  onChange: (newTotalSec: number) => void;
  minSec?: number;
  maxMinutes?: number;
  accentColorVar?: string;
}

type ActiveRing = 'minutes' | 'seconds' | null;

export const CircularTimeInput: React.FC<CircularTimeInputProps> = ({
  label,
  valueSec,
  onChange,
  minSec = 0,
  maxMinutes = 60,
  accentColorVar = 'var(--accent-primary)',
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [draggingRing, setDraggingRing] = useState<ActiveRing>(null);

  const minutes = Math.min(maxMinutes, Math.floor(valueSec / 60));
  const seconds = valueSec % 60;

  const size = 300;
  const center = size / 2;
  const outerRadius = 130; // Minutes ring
  const innerRadius = 95; // Seconds ring
  const splitRadius = (outerRadius + innerRadius) / 2; // 72

  const outerCircumference = 2 * Math.PI * outerRadius;
  const innerCircumference = 2 * Math.PI * innerRadius;

  const minFraction = Math.min(1, Math.max(0, minutes / maxMinutes));
  const secFraction = Math.min(1, Math.max(0, seconds / 60));

  const outerDashOffset = outerCircumference * (1 - minFraction);
  const innerDashOffset = innerCircumference * (1 - secFraction);

  const angleFromFraction = (fraction: number) => fraction * 2 * Math.PI - Math.PI / 2;

  const outerThumbAngle = angleFromFraction(minFraction);
  const outerThumbX = center + outerRadius * Math.cos(outerThumbAngle);
  const outerThumbY = center + outerRadius * Math.sin(outerThumbAngle);

  const innerThumbAngle = angleFromFraction(secFraction);
  const innerThumbX = center + innerRadius * Math.cos(innerThumbAngle);
  const innerThumbY = center + innerRadius * Math.sin(innerThumbAngle);

  const commitChange = (nextMin: number, nextSec: number) => {
    const clampedMin = Math.max(0, Math.min(maxMinutes, Math.round(nextMin)));
    const clampedSec = Math.max(0, Math.min(59, Math.round(nextSec)));
    const total = Math.max(minSec, clampedMin * 60 + clampedSec);
    onChange(total);
  };

  const updateFromPointer = (clientX: number, clientY: number, ring: ActiveRing) => {
    if (!svgRef.current || !ring) return;
    const rect = svgRef.current.getBoundingClientRect();
    const scaleX = size / rect.width;
    const scaleY = size / rect.height;
    const x = (clientX - rect.left) * scaleX - center;
    const y = (clientY - rect.top) * scaleY - center;

    // Angle from top (12 o'clock = 0, clockwise = 0..1)
    let angle = Math.atan2(y, x) + Math.PI / 2;
    if (angle < 0) angle += 2 * Math.PI;
    const fraction = angle / (2 * Math.PI);

    if (ring === 'minutes') {
      const nextMin = Math.round(fraction * maxMinutes) % (maxMinutes + 1);
      commitChange(nextMin, seconds);
    } else if (ring === 'seconds') {
      const nextSec = Math.round(fraction * 60) % 60;
      commitChange(minutes, nextSec);
    }
  };

  const detectRingFromPointer = (clientX: number, clientY: number): ActiveRing => {
    if (!svgRef.current) return null;
    const rect = svgRef.current.getBoundingClientRect();
    const scaleX = size / rect.width;
    const scaleY = size / rect.height;
    const x = (clientX - rect.left) * scaleX - center;
    const y = (clientY - rect.top) * scaleY - center;
    const dist = Math.hypot(x, y);

    // Ignore clicks right inside the center numeric input zone
    if (dist < 36) return null;
    return dist >= splitRadius ? 'minutes' : 'seconds';
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const ring = detectRingFromPointer(e.clientX, e.clientY);
    if (!ring) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingRing(ring);
    updateFromPointer(e.clientX, e.clientY, ring);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingRing) return;
    updateFromPointer(e.clientX, e.clientY, draggingRing);
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (draggingRing) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      setDraggingRing(null);
    }
  };

  const handleMinutesInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseInt(e.target.value || '0', 10);
    if (Number.isNaN(val)) return;
    commitChange(val, seconds);
  };

  const handleSecondsInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseInt(e.target.value || '0', 10);
    if (Number.isNaN(val)) return;
    if (val >= 60) {
      const extraMin = Math.floor(val / 60);
      commitChange(minutes + extraMin, val % 60);
    } else {
      commitChange(minutes, val);
    }
  };

  const accentStyle = {
    '--cti-accent': accentColorVar,
  } as React.CSSProperties;

  return (
    <Card variant="control" className={styles.card} style={accentStyle}>
      <div className={styles.header}>
        <span className={styles.label}>{label}</span>
        <div className={styles.legend}>
          <span className={styles.legendItem}>
            <span className={`${styles.legendDot} ${styles.legendDotOuter}`} />
            Minutes
          </span>
          <span className={styles.legendItem}>
            <span className={`${styles.legendDot} ${styles.legendDotInner}`} />
            Seconds
          </span>
        </div>
      </div>

      <div className={styles.dialWrapper}>
        <svg
          ref={svgRef}
          viewBox={`0 0 ${size} ${size}`}
          className={styles.dialSvg}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          role="slider"
          aria-label={`${label} circular time picker`}
          aria-valuemin={minSec}
          aria-valuemax={maxMinutes * 60 + 59}
          aria-valuenow={valueSec}
        >
          {/* Subtle tick marks on outer ring (every 5 minutes) */}
          {Array.from({ length: 12 }).map((_, idx) => {
            const angle = (idx / 12) * 2 * Math.PI - Math.PI / 2;
            const r1 = outerRadius + 7;
            const r2 = outerRadius + 10;
            return (
              <line
                key={idx}
                x1={center + r1 * Math.cos(angle)}
                y1={center + r1 * Math.sin(angle)}
                x2={center + r2 * Math.cos(angle)}
                y2={center + r2 * Math.sin(angle)}
                className={styles.tickMark}
              />
            );
          })}

          {/* OUTER RING: MINUTES */}
          <circle
            cx={center}
            cy={center}
            r={outerRadius}
            className={styles.ringTrack}
          />
          <circle
            cx={center}
            cy={center}
            r={outerRadius}
            strokeDasharray={outerCircumference}
            strokeDashoffset={outerDashOffset}
            transform={`rotate(-90 ${center} ${center})`}
            className={`${styles.progressRing} ${styles.progressRingOuter}`}
          />
          <circle
            cx={outerThumbX}
            cy={outerThumbY}
            className={`${styles.thumb} ${styles.thumbOuter} ${draggingRing === 'minutes' ? styles.thumbDragging : ''}`}
          />

          {/* INNER RING: SECONDS */}
          <circle
            cx={center}
            cy={center}
            r={innerRadius}
            className={styles.ringTrack}
          />
          <circle
            cx={center}
            cy={center}
            r={innerRadius}
            strokeDasharray={innerCircumference}
            strokeDashoffset={innerDashOffset}
            transform={`rotate(-90 ${center} ${center})`}
            className={`${styles.progressRing} ${styles.progressRingInner}`}
          />
          <circle
            cx={innerThumbX}
            cy={innerThumbY}
            className={`${styles.thumb} ${styles.thumbInner} ${draggingRing === 'seconds' ? styles.thumbDragging : ''}`}
          />
        </svg>

        {/* Center Direct Numeric Inputs (MM:SS) */}
        <div className={styles.centerInputs}>
          <div className={styles.mmSsInputs}>
            <label className={styles.timeSegmentLabel} title="Minutes">
              <input
                type="number"
                min={0}
                max={maxMinutes}
                value={String(minutes).padStart(2, '0')}
                onChange={handleMinutesInput}
                aria-label={`${label} minutes`}
                className={styles.numberInput}
              />
            </label>
            <span className={styles.timeColon}>:</span>
            <label className={styles.timeSegmentLabel} title="Seconds">
              <input
                type="number"
                min={0}
                max={59}
                value={String(seconds).padStart(2, '0')}
                onChange={handleSecondsInput}
                aria-label={`${label} seconds`}
                className={styles.numberInput}
              />
            </label>
          </div>
        </div>
      </div>
    </Card>
  );
};
