'use client';

import { useRef } from 'react';
import StartCallButton from '@/components/StartCallButton.js';
import { StoryCopy, span, useScrollStory } from './scrollStory.js';

// The order's way home as the page scrolls: the box is loaded into the van, the van drives to the house, the box hops to
// the door, the check call rings, and the furniture is installed.
const STEPS = [
  { at: 0, title: 'Order placed', text: 'On Amazon, Flipkart or FirstCry, in our showrooms, or by phone with our sales team.' },
  { at: 0.08, title: 'Packed and numbered', text: 'Flat packed, with every part carrying its sticker number, then loaded at our warehouse.' },
  { at: 0.26, title: 'On its way', text: 'Your boxes travel to your door. Ask our assistant any time where your order is.' },
  { at: 0.62, title: 'Delivered, then a call', text: 'After delivery we call to check that every part arrived in good condition.' },
  { at: 0.84, title: 'Installed', text: 'Our technicians in Delhi NCR, and trusted partners everywhere else, set it up for you.' },
];

const DRIVE = 170;
const ROUTE = 280;

export default function DeliveryScroll() {
  const r = useRef({});
  const { trackRef, barRef, step } = useScrollStory(STEPS, (p) => {
    const { box, van, wheels, route, call, callBubble, done, doneBubble, glow, clouds } = r.current;
    const load = span(p, 0.08, 0.24);
    const drive = span(p, 0.26, 0.6);
    const hop = span(p, 0.62, 0.74);
    const ring = span(p, 0.72, 0.84);
    const fit = span(p, 0.84, 0.95);

    if (van) van.style.transform = `translateX(${drive * DRIVE}px)`;
    for (const wheel of wheels || []) {
      if (wheel) wheel.style.transform = `rotate(${(drive * DRIVE) / 10}rad)`;
    }
    if (route) route.style.strokeDashoffset = String(ROUTE * (1 - drive));
    if (box) {
      // Door of the warehouse → inside the van → along with it → over to the house's door.
      const x = 92 * load + DRIVE * drive + 178 * hop;
      const y = -8 * load + 18 * hop - Math.sin(Math.PI * hop) * 70;
      box.style.transform = `translate(${x}px, ${y}px)`;
      // Once installed, the box is gone and the house's windows light up.
      box.style.opacity = String(1 - fit);
    }
    if (glow) glow.style.opacity = String(fit);
    if (clouds) clouds.style.transform = `translateX(${-60 * p}px)`;
    if (call) {
      call.style.opacity = String(ring * (1 - fit));
      call.style.transform = `scale(${0.6 + 0.4 * ring})`;
    }
    if (callBubble) callBubble.style.opacity = String(ring * (1 - fit));
    if (done) {
      done.style.opacity = String(fit);
      done.style.transform = `scale(${0.6 + 0.4 * fit})`;
    }
    if (doneBubble) doneBubble.style.opacity = String(fit);
  });

  const set = (key) => (node) => { r.current[key] = node; };
  const wheel = (i) => (node) => {
    r.current.wheels = r.current.wheels || [];
    r.current.wheels[i] = node;
  };

  return (
    <section className="story story-light" id="delivery" ref={trackRef} aria-labelledby="delivery-title">
      <div className="story-stage">
        <StoryCopy
          eyebrow="From our warehouse to your home"
          title="Every order, looked after all the way"
          titleId="delivery-title"
          steps={STEPS}
          step={step}
          barRef={barRef}
          cta={<StartCallButton>Where is my order?</StartCallButton>}
        />

        <div className="story-art" aria-hidden="true">
          <svg viewBox="0 0 680 480" role="presentation" className="delivery-art">
            {/* Sky */}
            <circle cx="600" cy="96" r="30" fill="#f3d9a6" opacity="0.7" />
            <g ref={set('clouds')}>
              <path d="M90 120a22 22 0 0 1 42-8 18 18 0 0 1 30 14h-84a16 16 0 0 1 12-6Z" fill="#efe8df" />
              <path d="M330 84a26 26 0 0 1 50-10 20 20 0 0 1 34 16h-98a18 18 0 0 1 14-6Z" fill="#f3ede6" />
              <path d="M470 150a18 18 0 0 1 34-6 14 14 0 0 1 24 10h-68a12 12 0 0 1 10-4Z" fill="#efe8df" />
            </g>

            {/* Road */}
            <rect x="20" y="392" width="640" height="30" rx="4" fill="#e6ddd2" />
            <path d="M40 407h600" stroke="#fff" strokeWidth="3" strokeDasharray="16 14" />
            <path d="M200 380h280" stroke="#d9cfc4" strokeWidth="3" strokeDasharray="4 8" strokeLinecap="round" />
            <path ref={set('route')} d="M200 380h280" stroke="#6e2a24" strokeWidth="3" strokeLinecap="round" strokeDasharray={ROUTE} strokeDashoffset={ROUTE} />

            {/* Warehouse */}
            <path d="M30 246 120 198l90 48Z" fill="#cfc4b6" />
            <rect x="40" y="244" width="160" height="148" fill="#efe8df" stroke="#d9cfc4" />
            <rect x="58" y="220" width="124" height="22" rx="3" fill="#1b1b1b" />
            <text x="120" y="236" textAnchor="middle" className="delivery-sign">TIFFANY DESIGNS</text>
            <rect x="88" y="300" width="64" height="92" fill="#ddd3c6" />
            <path d="M88 314h64M88 328h64M88 342h64M88 356h64M88 370h64" stroke="#cfc4b6" />

            {/* House */}
            <path d="M474 270 563 206l89 64Z" fill="#6e2a24" />
            <rect x="488" y="266" width="150" height="126" fill="#fff" stroke="#e0d6ca" />
            <rect x="500" y="288" width="30" height="26" rx="2" fill="#e4f0f1" stroke="#cfe0e2" />
            <rect x="598" y="288" width="30" height="26" rx="2" fill="#e4f0f1" stroke="#cfe0e2" />
            <g ref={set('glow')} style={{ opacity: 0 }}>
              <rect x="500" y="288" width="30" height="26" rx="2" fill="#f6d38f" />
              <rect x="598" y="288" width="30" height="26" rx="2" fill="#f6d38f" />
            </g>
            <rect x="542" y="322" width="40" height="70" rx="2" fill="#c59b6d" />
            <circle cx="574" cy="358" r="2.5" fill="#6e2a24" />

            {/* The box rides inside the van, so it is drawn under it. */}
            <g ref={set('box')} className="part">
              <path d="M104 352h32l10-7h-32Z" fill="#e7c9a2" />
              <rect x="104" y="352" width="32" height="28" fill="#d9b48a" />
              <path d="M136 352l10-7v28l-10 7Z" fill="#c49a6c" />
              <path d="M112 352v28M128 352v28" stroke="#c89f72" strokeWidth="2" />
              <rect x="111" y="359" width="18" height="11" rx="1.5" fill="#fff" />
            </g>

            {/* Van */}
            <g ref={set('van')} className="part">
              <rect x="180" y="322" width="86" height="58" rx="4" fill="#fff" stroke="#d9cfc4" />
              <path d="M266 334h22l16 20v26h-38Z" fill="#1d6a72" />
              <path d="M272 340h14l11 14h-25Z" fill="#cfe7ea" />
              <rect x="190" y="340" width="60" height="16" rx="2" fill="#f6f0e9" />
              <text x="220" y="352" textAnchor="middle" className="delivery-van-text">TD</text>
              <g ref={wheel(0)} className="part delivery-wheel"><circle cx="204" cy="384" r="10" /><path d="M204 376v16M196 384h16" /></g>
              <g ref={wheel(1)} className="part delivery-wheel"><circle cx="282" cy="384" r="10" /><path d="M282 376v16M274 384h16" /></g>
            </g>

            {/* The check call after delivery */}
            <g ref={set('call')} className="part" style={{ opacity: 0 }}>
              <circle cx="452" cy="236" r="24" fill="#6e2a24" />
              <circle cx="452" cy="236" r="32" fill="none" stroke="#6e2a24" strokeOpacity="0.25" strokeWidth="6" />
              <path d="M444 226c2 0 4 4 4 6s-3 2-3 4 4 7 6 7 2-3 4-3 6 2 6 4-3 5-5 5c-8 0-17-9-17-17 0-2 3-6 5-6Z" fill="#fff" />
            </g>
            <g ref={set('callBubble')} style={{ opacity: 0 }}>
              <rect x="286" y="150" width="200" height="44" rx="10" fill="#fff" stroke="#e0d6ca" />
              <path d="M440 194l10 14 4-14Z" fill="#fff" />
              <text x="386" y="177" textAnchor="middle" className="delivery-bubble">Did every part arrive?</text>
            </g>

            {/* Installed */}
            <g ref={set('done')} className="part" style={{ opacity: 0 }}>
              <circle cx="612" cy="232" r="24" fill="#2f7a4f" />
              <path d="M601 232l8 8 15-16" stroke="#fff" strokeWidth="4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </g>
            <g ref={set('doneBubble')} style={{ opacity: 0 }}>
              <rect x="430" y="140" width="190" height="44" rx="10" fill="#fff" stroke="#e0d6ca" />
              <path d="M590 184l10 14 4-14Z" fill="#fff" />
              <text x="525" y="167" textAnchor="middle" className="delivery-bubble">Installed. Enjoy!</text>
            </g>
          </svg>
        </div>
      </div>
    </section>
  );
}
