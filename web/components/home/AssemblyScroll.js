'use client';

import { useRef } from 'react';
import StartCallButton from '@/components/StartCallButton.js';
import { StoryCopy, clamp, span, useScrollStory } from './scrollStory.js';

// A study table that assembles itself as the page scrolls: the flat-pack parts, each with its sticker number, move from
// where they lie into place. Each part moves during its own stretch of the scroll (from, to); start is where it lies:
// x, y, rotation and scale.
const PARTS = {
  back: { from: 0.06, to: 0.22, start: [-150, -112, -8, 0.55] },
  left: { from: 0.16, to: 0.34, start: [-28, 0, -74, 0.62] },
  right: { from: 0.28, to: 0.46, start: [28, 0, 74, 0.62] },
  shelf: { from: 0.42, to: 0.58, start: [-10, 92, 0, 0.6] },
  top: { from: 0.56, to: 0.74, start: [10, -112, 5, 0.6] },
  drawer: { from: 0.7, to: 0.86, start: [150, 170, 12, 0.7] },
  hardware: { from: 0.84, to: 0.93, start: [0, 0, 0, 0.2], fade: true },
};

const STEPS = [
  { at: 0, title: 'Every part is numbered', text: 'Each panel carries a sticker number and each bag of hardware a letter, just as the product guide shows.' },
  { at: 0.16, title: 'Back and side panels', text: 'The side panels fix to the back panel with cam bolts, one corner at a time.' },
  { at: 0.42, title: 'The shelf', text: 'The lower shelf goes in between the sides and keeps the frame square.' },
  { at: 0.56, title: 'The top', text: 'The table top goes on, and the frame is complete.' },
  { at: 0.7, title: 'Drawer and hardware', text: 'Slide the drawer in, then give every cam bolt its last quarter turn.' },
  { at: 0.92, title: 'Ready to use', text: 'Stuck on a step? Our assistant walks you through it, step by step, or books a technician visit.' },
];

function Tag({ x, y, label }) {
  return (
    <g className="part-tag">
      <rect x={x - 13} y={y - 10} width="26" height="20" rx="3" />
      <text x={x} y={y + 4.5} textAnchor="middle">{label}</text>
    </g>
  );
}

export default function AssemblyScroll() {
  const parts = useRef({});
  const shadowRef = useRef(null);
  const { trackRef, barRef, step } = useScrollStory(STEPS, (p) => {
    for (const [key, part] of Object.entries(PARTS)) {
      const node = parts.current[key];
      if (!node) continue;
      const t = span(p, part.from, part.to);
      const [x, y, r, s] = part.start;
      const k = 1 - t;
      node.style.transform = `translate(${x * k}px, ${y * k}px) rotate(${r * k}deg) scale(${s + (1 - s) * t})`;
      if (part.fade) node.style.opacity = String(t);
      const tag = node.querySelector('.part-tag');
      if (tag) tag.style.opacity = String(clamp(1 - t * 1.4));
    }
    if (shadowRef.current) shadowRef.current.style.opacity = String(0.2 + 0.8 * p);
  });

  const part = (key) => (node) => { parts.current[key] = node; };

  return (
    <section className="story" id="assembly" ref={trackRef} aria-labelledby="assembly-title">
      <div className="story-stage">
        <StoryCopy
          eyebrow="Assembly, made simple"
          title="From flat pack to finished, one part at a time"
          titleId="assembly-title"
          steps={STEPS}
          step={step}
          barRef={barRef}
          cta={(
            <>
              <StartCallButton>Get help assembling</StartCallButton>
              <a className="btn btn-outline" href="#talk">Book a technician</a>
            </>
          )}
        />

        <div className="story-art" aria-hidden="true">
          <svg viewBox="0 0 680 480" role="presentation">
            <ellipse ref={shadowRef} className="part-shadow" cx="335" cy="420" rx="275" ry="16" />

            <g ref={part('back')} className="part">
              <rect x="172" y="148" width="396" height="152" fill="#e4ddd3" stroke="#d2c8bc" />
              <path d="M172 186h396M172 224h396M172 262h396" stroke="#d9d0c5" />
              <Tag x={370} y={224} label="1" />
            </g>

            <g ref={part('left')} className="part">
              <path d="M102 188 172 148v222l-70 40Z" fill="#d6cec4" />
              <rect x="84" y="188" width="18" height="222" fill="#f1ebe4" stroke="#d2c8bc" />
              <Tag x={137} y={280} label="2" />
            </g>

            <g ref={part('shelf')} className="part">
              <path d="M102 352h396l70-40H172Z" fill="#e8e1d8" stroke="#d2c8bc" />
              <rect x="102" y="352" width="396" height="14" fill="#f6f1eb" stroke="#d2c8bc" />
              <Tag x={335} y={334} label="4" />
            </g>

            <g ref={part('right')} className="part">
              <path d="M516 188 586 148v222l-70 40Z" fill="#dcd4ca" stroke="#d2c8bc" />
              <rect x="498" y="188" width="18" height="222" fill="#f4efe9" stroke="#d2c8bc" />
              <Tag x={551} y={280} label="3" />
            </g>

            <g ref={part('drawer')} className="part">
              <rect x="300" y="194" width="192" height="48" rx="3" fill="#f8f4ef" stroke="#d2c8bc" />
              <rect x="368" y="214" width="56" height="8" rx="4" fill="#6e2a24" />
              <Tag x={326} y={218} label="6" />
            </g>

            <g ref={part('top')} className="part">
              <path d="M70 170h460l70-40H140Z" fill="#dcb68b" />
              <path d="M150 158h330M200 146h340M120 164h250" stroke="#c99f71" strokeWidth="1.5" strokeLinecap="round" opacity="0.6" />
              <rect x="70" y="170" width="460" height="18" fill="#c59b6d" />
              <path d="M530 170 600 130v18l-70 40Z" fill="#ad8357" />
              <Tag x={335} y={150} label="5" />
            </g>

            <g ref={part('hardware')} className="part part-hardware">
              {[[93, 202], [93, 396], [507, 202], [507, 396], [116, 359], [484, 359]].map(([cx, cy]) => (
                <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="5" />
              ))}
            </g>
          </svg>
        </div>
      </div>
    </section>
  );
}
