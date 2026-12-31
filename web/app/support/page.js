import Link from 'next/link';
import { connection } from 'next/server';
import {
  ArrowUpRight, CalendarCheck, ClipboardList, Hash, Mail, MapPin, Mic, PackageSearch, Phone, PhoneCall, Replace, ShieldCheck,
  ShoppingBag, Smartphone, Sofa, TriangleAlert, Wrench,
} from 'lucide-react';
import BrandMark from '@/components/BrandMark.js';
import ChatAgent from '@/components/ChatAgent.js';
import AssemblyScroll from '@/components/home/AssemblyScroll.js';
import CallScroll from '@/components/home/CallScroll.js';
import DeliveryScroll from '@/components/home/DeliveryScroll.js';
import Reveal from '@/components/home/Reveal.js';
import SiteHeader from '@/components/home/SiteHeader.js';
import { AGENT_NAME } from '@/lib/agent.js';
import StartCallButton from '@/components/StartCallButton.js';
import StartChatButton from '@/components/StartChatButton.js';
import VoiceAgent from '@/components/VoiceAgent.js';
import { loadSupportHours } from '@/lib/api.js';
import { supportChatOn } from '@/lib/chat.js';
import { SUPPORT_EMAIL, SUPPORT_PHONE, telLink } from '@/lib/contact.js';
import { dateTime, minutesOfDay, time } from '@/lib/format.js';
import { AMAZON_STORE, PRODUCTS, amazonLink } from '@/lib/homeProducts.js';

export const metadata = {
  title: 'Home furniture and customer care',
  description: 'Rocco and AlexDaisy furniture from Tiffany Designs, and an AI service assistant in your browser: order status, installation, damaged or missing parts, replacements and new orders.',
};

const help = (chat) => [
  [PackageSearch, 'Track your order', 'Delivery status and dates, from your order id, order number or invoice number.'],
  [CalendarCheck, 'Book installation', 'Get a technician visit booked for your new furniture.'],
  [TriangleAlert, 'Report a problem', 'Damaged, defective, missing or wrong parts, registered for our service team.'],
  [Replace, 'Replacements and returns', 'Ask for a replacement part or a return.'],
  [ClipboardList, 'Check a request', 'The status of a request you already made, and any technician visit.'],
  [Sofa, 'Find furniture', 'Ask about our study tables, wardrobes, beds, bookcases and cabinets, and their prices.'],
  [ShoppingBag, 'Place an order', `Order by voice${chat ? ' or chat' : ''}; our sales team confirms the details with you.`],
  [PhoneCall, 'Ask for a call back', 'Someone from our service team calls you back.'],
];

const HANDY = [
  [Hash, 'Your order id or invoice number', 'From your invoice, or your Amazon, Flipkart or FirstCry order.'],
  [Smartphone, 'Your registered mobile number', 'The number you gave when you ordered. No mobile? Your full name works too.'],
  [MapPin, 'Your delivery PIN code', 'So the right team visits you.'],
];

const WALKY = ['Solid rubberwood top', 'Fluted acrylic doors', 'Automatic LED lights', 'Built-in power sockets', 'Lockable casters'];

// Public: no sign-in. The home page for customers: the collection, assembly, and the AI voice agent (and the chat when
// SUPPORT_CHAT is on). It reads nothing but the service hours.
export default async function SupportPage() {
  await connection();
  const hours = await loadSupportHours();
  const openDays = hours?.weekly?.filter((d) => d.window) || [];
  const chat = supportChatOn(process.env);

  return (
    <div className="site home">
      <SiteHeader />

      <main>
        <section className="home-hero">
          <img src="/home/walky-1.jpg" alt="" className="home-hero-img" fetchPriority="high" />
          <div className="home-hero-shade" />
          <div className="home-hero-text">
            <div className="eyebrow">Rocco · AlexDaisy · Tiffany Designs</div>
            <h1>Made for your home. Looked after for years.</h1>
            <p>
              Study tables, wardrobes, bookcases and cabinets, with an AI service assistant that answers any time: track an order,
              book installation or report a problem, by voice{chat ? ' or chat' : ''}, right here.
            </p>
            <div className="hero-actions">
              <StartCallButton className="btn btn-light" />
              <a className="btn btn-ghost-light" href="#collection">See the collection</a>
            </div>
          </div>
          <a className="home-scroll-hint" href="#collection" aria-label="Scroll to the collection"><span /></a>
        </section>

        <section className="home-intro" data-reveal>
          <p>
            Tiffany Designs makes home furniture under the <strong>Rocco</strong> and <strong>AlexDaisy</strong> names, sold in our
            showrooms and on Amazon, Flipkart and FirstCry, and installed by our own technicians in Delhi NCR and trusted partners
            across India.
          </p>
        </section>

        <section className="home-section" id="collection">
          <div className="home-head" data-reveal>
            <div className="eyebrow">The collection</div>
            <h2>Pieces that work as hard as you do</h2>
            <a className="home-link" href={AMAZON_STORE} target="_blank" rel="noopener noreferrer">
              Our full store on Amazon <ArrowUpRight aria-hidden="true" />
            </a>
          </div>
          <div className="product-grid">
            {PRODUCTS.map((p) => (
              <a className="product-card" key={p.asin} href={amazonLink(p.asin)} target="_blank" rel="noopener noreferrer" data-reveal>
                <span className="product-img"><img src={p.image} alt={`${p.brand} ${p.name}`} loading="lazy" decoding="async" /></span>
                <span className="product-meta">
                  <span className="product-brand">{p.brand} · {p.room}</span>
                  <strong>{p.name}</strong>
                  <span>{p.detail}</span>
                  <span className="product-go">View on Amazon <ArrowUpRight aria-hidden="true" /></span>
                </span>
              </a>
            ))}
          </div>
        </section>

        <DeliveryScroll />

        <AssemblyScroll />

        <section className="home-spotlight">
          <div className="spotlight-images" data-reveal>
            <img src="/home/walky-8.jpg" alt="Rocco Walky Bar Cabinet in grey with a rubberwood top" loading="lazy" decoding="async" />
            <img src="/home/walky-4.jpg" alt="The solid rubberwood top of the Walky Bar Cabinet" loading="lazy" decoding="async" />
          </div>
          <div className="spotlight-text" data-reveal>
            <div className="eyebrow">In focus</div>
            <h2>Rocco Walky Bar Cabinet</h2>
            <p>A bar and kitchen island on wheels, with room for bottles, glasses and everything in between.</p>
            <ul>
              {WALKY.map((f) => <li key={f}>{f}</li>)}
            </ul>
            <a className="btn" href={amazonLink('B0HBHWVSZP')} target="_blank" rel="noopener noreferrer">View on Amazon <ArrowUpRight aria-hidden="true" /></a>
          </div>
        </section>

        <CallScroll />

        <section className="home-section home-talk" id="talk">
          <div className="talk-grid">
            <div data-reveal>
              <div className="eyebrow">Customer care</div>
              <h2>Talk to the {AGENT_NAME}</h2>
              <p>
                Track an order, book installation, report a damaged or missing part, or order furniture, by voice{chat ? ' or chat' : ''},
                right here in your browser. No app to install and no waiting on hold.
              </p>
              <div className="hero-actions">
                <StartCallButton />
                {chat && <StartChatButton />}
              </div>
              <p className="small muted" style={{ marginTop: 14 }}>
                The {AGENT_NAME} answers any time. Requests registered on the call{chat ? ' or in the chat' : ''} go straight to our service team.
              </p>
            </div>
            <div className="call-art" aria-hidden="true" data-reveal>
              <div className="call-card">
                <div className="call-ring"><Mic /></div>
                <strong>AI service assistant</strong>
                <span>Tiffany Designs customer care</span>
                <div className="wave">{Array.from({ length: 13 }, (_, i) => <span key={i} style={{ animationDelay: `${(i % 7) * 0.12}s` }} />)}</div>
                <span className="call-live"><span className="dot on" /> Ready to talk</span>
              </div>
            </div>
          </div>

          <div className="help-grid" id="help">
            {help(chat).map(([Icon, title, text]) => (
              <div className="help-card" key={title} data-reveal>
                <Icon aria-hidden="true" />
                <strong>{title}</strong>
                <span>{text}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="site-band" id="before">
          <div className="site-band-inner" data-reveal>
            <h2 className="site-title">Before you call{chat ? ' or chat' : ''}, keep these handy</h2>
            <div className="handy-grid">
              {HANDY.map(([Icon, title, text]) => (
                <div className="promise" key={title}>
                  <Icon aria-hidden="true" />
                  <span><strong>{title}</strong><span>{text}</span></span>
                </div>
              ))}
            </div>
            <div className="safety">
              <ShieldCheck aria-hidden="true" />
              <span>We never ask for card, UPI, bank or OTP details on a call{chat ? ' or in a chat' : ''}. Do not share them with anyone who asks.</span>
            </div>
          </div>
        </section>

        <section className="site-section">
          <h2 className="site-title" data-reveal>How it works</h2>
          <ol className="steps" data-reveal>
            <li><strong>Start the call</strong><span>Press Start a voice call, or the button at the bottom right. Enter your mobile number so the assistant finds your orders, then press Start call.</span></li>
            <li><strong>Allow the microphone</strong><span>Your browser asks once. Use a quiet place and your phone or computer&apos;s microphone.</span></li>
            <li><strong>Speak naturally</strong><span>Tell the assistant what you need. You get a request or order number before the call ends.</span></li>
          </ol>
          {chat && (
            <p className="muted" style={{ textAlign: 'center', marginTop: 20 }}>
              Prefer typing? Press Chat with us, enter your mobile number and type what you need: the same assistant answers in the chat.
            </p>
          )}
        </section>

        <section className="site-section" id="hours">
          <h2 className="site-title" data-reveal>Service team hours</h2>
          <div className="hours-card card" data-reveal>
            {hours ? (
              <>
                <p style={{ marginTop: 0, textAlign: 'center' }}>
                  {hours.open
                    ? <span className="open-pill"><span className="dot on" /> Our team is working now · until {time(hours.closesAt)}</span>
                    : <span className="open-pill"><span className="dot" /> Our team is away{hours.holidayName ? ` for ${hours.holidayName}` : ''} · back {dateTime(hours.opensAt)}</span>}
                </p>
                <div className="week">
                  {hours.weekly.map((d) => (
                    <div className="week-row" key={d.day}>
                      <span>{d.day}</span>
                      <span className={d.window ? '' : 'muted'}>{d.window ? `${minutesOfDay(d.window.start)} – ${minutesOfDay(d.window.end)}` : 'Closed'}</span>
                    </div>
                  ))}
                </div>
                <p className="small muted" style={{ marginBottom: 0 }}>
                  {openDays.length ? 'Times are India time. ' : ''}The AI service assistant takes your request at any hour; our team picks it up when they are back.
                </p>
              </>
            ) : (
              <p className="muted" style={{ margin: 0, textAlign: 'center' }}>
                The AI service assistant takes your request at any hour; our service team picks it up on working days.
              </p>
            )}
          </div>
          <p className="small muted" style={{ textAlign: 'center', marginTop: 16 }}>
            <Wrench size={14} aria-hidden="true" /> Service across India: our own technicians in Delhi NCR, and trusted service partners everywhere else.
          </p>
        </section>
      </main>

      <footer className="home-footer">
        <div className="home-footer-inner">
          <div>
            <Link className="home-brand" href="/">
              <BrandMark />
              <span>
                <span className="brand-name">Tiffany Designs</span>
                <span className="brand-sub">Home furniture</span>
              </span>
            </Link>
            <p>Rocco and AlexDaisy furniture, made for Indian homes and looked after by our own service team.</p>
          </div>
          <div>
            <strong>Explore</strong>
            <a href="#collection">The collection</a>
            <a href="#assembly">Assembly</a>
            <a href={AMAZON_STORE} target="_blank" rel="noopener noreferrer">Store on Amazon</a>
          </div>
          <div>
            <strong>Customer care</strong>
            <a href={telLink(SUPPORT_PHONE)}><Phone aria-hidden="true" /> {SUPPORT_PHONE}</a>
            <a href={`mailto:${SUPPORT_EMAIL}`}><Mail aria-hidden="true" /> {SUPPORT_EMAIL}</a>
            <a href="#hours">Service hours</a>
          </div>
        </div>
        <div className="home-footer-base">
          <span>© {new Date().getFullYear()} Tiffany Designs Private Limited</span>
          <Link href="/login">Staff sign in</Link>
        </div>
      </footer>

      <Reveal />
      <VoiceAgent chat={chat} />
      {chat && <ChatAgent />}
    </div>
  );
}
