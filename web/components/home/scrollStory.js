'use client';

import { useEffect, useRef, useState } from 'react';

// Shared by the home page's scroll stories (assembly, delivery, the call): a section several screens tall whose stage
// stays pinned while the visitor scrolls through it. p runs from 0 to 1 over the section; each story moves its own
// picture from p, and the step list on the left follows. With reduced motion p is 1 and nothing listens to the scroll.
export const clamp = (n) => Math.min(1, Math.max(0, n));
export const ease = (t) => 1 - (1 - t) ** 3;
// How far a piece that moves between from and to has come at p, eased.
export const span = (p, from, to) => ease(clamp((p - from) / (to - from)));

export function useScrollStory(steps, paint) {
  const trackRef = useRef(null);
  const barRef = useRef(null);
  const paintRef = useRef(paint);
  paintRef.current = paint;
  const [step, setStep] = useState(0);

  useEffect(() => {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    let shown = -1;
    const draw = () => {
      frame = 0;
      const track = trackRef.current;
      if (!track) return;
      const box = track.getBoundingClientRect();
      const p = still ? 1 : clamp(-box.top / Math.max(1, box.height - innerHeight));
      paintRef.current(p);
      if (barRef.current) barRef.current.style.transform = `scaleX(${p})`;
      const index = steps.reduce((n, s, i) => (p >= s.at ? i : n), 0);
      if (index !== shown) {
        shown = index;
        setStep(index);
      }
    };
    const request = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    draw();
    if (still) return undefined;
    window.addEventListener('scroll', request, { passive: true });
    window.addEventListener('resize', request);
    return () => {
      window.removeEventListener('scroll', request);
      window.removeEventListener('resize', request);
      cancelAnimationFrame(frame);
    };
  }, [steps]);

  return { trackRef, barRef, step };
}

// The left column: label, heading, numbered steps (the current one open), what to do at the end, and the progress line.
export function StoryCopy({ eyebrow, title, titleId, steps, step, barRef, cta }) {
  return (
    <div className="story-copy">
      <div className="eyebrow">{eyebrow}</div>
      <h2 id={titleId}>{title}</h2>
      <ol className="story-steps">
        {steps.map((s, i) => (
          <li key={s.title} className={i === step ? 'active' : i < step ? 'done' : ''}>
            <span className="story-num">{String(i + 1).padStart(2, '0')}</span>
            <span>
              <strong>{s.title}</strong>
              <span>{s.text}</span>
            </span>
          </li>
        ))}
      </ol>
      {cta && <div className={`story-cta${step === steps.length - 1 ? ' show' : ''}`}>{cta}</div>}
      <div className="story-bar" aria-hidden="true"><span ref={barRef} /></div>
    </div>
  );
}
