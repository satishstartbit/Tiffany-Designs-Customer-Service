'use client';

import { useState } from 'react';
import { Mic, PhoneOff } from 'lucide-react';
import StartCallButton from '@/components/StartCallButton.js';
import { StoryCopy, useScrollStory } from './scrollStory.js';

// A call with the AI assistant that plays out as the page scrolls: each line appears at its point of the scroll, with
// the assistant "typing" just before it speaks. The lines show how the assistant really works: it finds the order,
// takes a day and time, reads back the last four digits once, and gives the request number; the team confirms the visit.
const STEPS = [
  { at: 0, title: 'Start the call', text: 'Press the button and type your mobile number, so the assistant finds your orders.' },
  { at: 0.16, title: 'Say what you need', text: 'In Hindi or English, in your own words.' },
  { at: 0.34, title: 'Your order, found', text: 'From your number, order id or invoice number.' },
  { at: 0.5, title: 'A time that suits you', text: 'Installation visits are Monday to Saturday, 10 am to 6 pm.' },
  { at: 0.7, title: 'Read back once', text: 'The details and the last four digits of your mobile, so nothing is noted wrong.' },
  { at: 0.88, title: 'Request registered', text: 'You get a request number before the call ends, and our team confirms the visit.' },
];

const LINES = [
  { at: 0.03, from: 'agent', text: 'Namaste! Tiffany Designs mein aapka swagat hai. Bataiye, main aapki kya madad karun?' },
  { at: 0.18, from: 'you', text: 'Study table ki installation book karni hai.' },
  { at: 0.36, from: 'agent', text: 'Ji, aapka study table ka order mil gaya. Kaunsa din theek rahega?' },
  { at: 0.52, from: 'you', text: 'Saturday, subah 11 baje.' },
  { at: 0.66, from: 'agent', text: 'Saturday, 11 am. Team aapke mobile ending 3 2 1 0 par call karegi, sahi?' },
  { at: 0.78, from: 'you', text: 'Haan, sahi hai.' },
  { at: 0.9, from: 'agent', text: 'Request number 0 0 0 1 2 2 5 register ho gaya. Team appointment confirm karegi.' },
];

const CALL_SECONDS = 96;
const clock = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export default function CallScroll() {
  const [view, setView] = useState({ shown: 0, typing: false, seconds: 0 });
  const { trackRef, barRef, step } = useScrollStory(STEPS, (p) => {
    const shown = LINES.filter((l) => p >= l.at).length;
    const next = LINES[shown];
    const typing = Boolean(next && next.from === 'agent' && p >= next.at - 0.06);
    const seconds = Math.round(p * CALL_SECONDS);
    setView((v) => (v.shown === shown && v.typing === typing && v.seconds === seconds ? v : { shown, typing, seconds }));
  });

  return (
    <section className="story story-dark" id="call" ref={trackRef} aria-labelledby="call-title">
      <div className="story-stage">
        <StoryCopy
          eyebrow="Customer care, by voice"
          title="One call, and it is taken care of"
          titleId="call-title"
          steps={STEPS}
          step={step}
          barRef={barRef}
          cta={<StartCallButton className="btn btn-light">Start a voice call</StartCallButton>}
        />

        <div className="story-art" aria-hidden="true">
          <div className="phone">
            <div className="phone-top">
              <span className="phone-avatar"><Mic /></span>
              <span>
                <strong>AI service assistant</strong>
                <span><span className="dot on" /> On call · {clock(view.seconds)}</span>
              </span>
            </div>
            <div className="phone-lines">
              {LINES.slice(0, view.shown).map((l) => (
                <p key={l.at} className={`phone-line ${l.from}`}>{l.text}</p>
              ))}
              {view.typing && <p className="phone-line agent typing"><span /><span /><span /></p>}
            </div>
            <div className="phone-foot">
              <div className="wave">{Array.from({ length: 11 }, (_, i) => <span key={i} style={{ animationDelay: `${(i % 6) * 0.12}s` }} />)}</div>
              <span className="phone-end"><PhoneOff /></span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
