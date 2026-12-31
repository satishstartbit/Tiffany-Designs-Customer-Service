'use client';

import { useEffect } from 'react';

// Fades in every [data-reveal] block that starts below the fold as it scrolls into view. Blocks already on screen, and
// everything when the visitor prefers less motion, simply show.
export default function Reveal() {
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    const blocks = [...document.querySelectorAll('[data-reveal]')];
    const observer = new IntersectionObserver((entries) => entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('in');
      observer.unobserve(entry.target);
    }), { rootMargin: '0px 0px -8% 0px' });
    for (const block of blocks) {
      if (block.getBoundingClientRect().top > innerHeight * 0.9) {
        block.classList.add('wait');
        observer.observe(block);
      }
    }
    return () => observer.disconnect();
  }, []);
  return null;
}
