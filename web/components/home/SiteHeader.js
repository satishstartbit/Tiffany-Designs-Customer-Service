'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Menu, X } from 'lucide-react';
import BrandMark from '@/components/BrandMark.js';

const LINKS = [
  ['#collection', 'Collection'],
  ['#delivery', 'Delivery'],
  ['#assembly', 'Assembly'],
  ['#talk', 'Customer care'],
  ['#hours', 'Hours'],
];

// Sits over the hero picture, then turns solid once the page scrolls.
export default function SiteHeader() {
  const [solid, setSolid] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const update = () => setSolid(window.scrollY > 30);
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, []);

  return (
    <header className={`home-header${solid || open ? ' solid' : ''}${open ? ' open' : ''}`}>
      <div className="home-header-inner">
        <Link className="home-brand" href="/">
          <BrandMark />
          <span>
            <span className="brand-name">Tiffany Designs</span>
            <span className="brand-sub">Home furniture</span>
          </span>
        </Link>
        <nav className="home-nav" aria-label="Home page">
          {LINKS.map(([href, label]) => <a key={href} href={href} onClick={() => setOpen(false)}>{label}</a>)}
        </nav>
        <a className="btn home-header-cta" href="#talk">Talk to us</a>
        <button className="home-menu" type="button" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
        </button>
      </div>
    </header>
  );
}
