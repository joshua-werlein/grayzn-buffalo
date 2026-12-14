// Evidence contract 2: pure normalization and planning, with no database or AI access.
// Original extracted_json remains immutable; candidate_json can store this richer shape.
import {scan as scanSectionPrices} from '../../prototype/prices.mjs';
import {standaloneSoup} from '../../src/lib/daily-soup.js';
import {validateWingNight,isWingOffer,WING_HEADING} from './wing-night.js';

export const EVIDENCE_VERSION=2;
export const IMAGE_VERIFICATION_CONFLICT='Conflicting image verification; nothing published';
export const isGiftCard=text=>/\bgift[\s-]+(?:cards?|certificates?)\b/i.test(text);
const clock=String.raw`(?:1[0-2]|[1-9])(?::[0-5]\d)?\s*(?:[ap]\.?m\.?)?`;
const windowPattern=String.raw`${clock}\s*[-–—]\s*${clock}`;
const windows=()=>new RegExp(windowPattern,'gi');
const pricePattern=()=>/(?<![\w$.,−+])\$\s*(?:\d+(?:\.\d{2})?|\.\d{2})(?![\w.,])/g;
const prices=s=>[...s.matchAll(pricePattern())].map(m=>({text:m[0],cents:Math.round(Number(m[0].replace(/[$\s]/g,''))*100)}));
export const hasPrintedPrice=s=>prices(s).length>0;
const clean=s=>s.normalize('NFKC').replace(/\r\n?/g,'\n').replace(/[\t ]+/g,' ').trim();
const soupLabel=s=>/^\s*soups?\s*(?::|[–—-]|\r?\n)/i.test(s);
function readSoup(o) {
  const label=s=>s.replace(/^\s*soups?\s*(?::|[–—-]|\r?\n)\s*/i,'Soup: ').replace(/\s*\n\s*/g,', ');
  return standaloneSoup({...o,content:label(o.content),evidence:label(o.evidence)});
}
export const factKey=s=>clean(s).toLowerCase().replace(/\bw\s*\//g,' with ')
  .replace(/(\d)\s*(?:''|’’|″|”)/g,'$1"').replace(/[&+]/g,' and ')
  .replace(pricePattern(),m=>` price${Math.round(Number(m.replace(/[$\s]/g,''))*100)}c `)
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
export function serviceFromEvidence(s) {
  const t=String(s??'').toLowerCase().replace(/[–—]/g,'-').replace(/\./g,'');
  const found=[];
  if (/\blunch\b|\b11\s*(?::00)?\s*(?:am)?\s*-\s*1:30\s*(?:pm)?\b/.test(t)) found.push('lunch');
  if (/\bnight(?:ly)?\b|\b5\s*(?::00)?\s*(?:pm)?\s*-\s*10\s*(?::00)?\s*(?:pm)?\b/.test(t)) found.push('nightly');
  if (/\ball[ -]+day\b/.test(t)) found.push('all-day');
  return found.length===1?found[0]:found.length?'conflict':'unknown';
}
// Posters also print the house lunch window without its colon ("(11–130)", November 3).
// Only that exact window: windows() would match "11–1" and leave a false "30" fact.
// It is presentation, not service evidence: the house layout still places the meal.
const COMPACT_LUNCH_WINDOW=/\b11(?::00)?\s*(?:a\.?m\.?)?\s*[-–—]\s*130\s*(?:p\.?m\.?)?(?!\w)/gi;
// Consume an introducer only with the complete following time window. Word
// boundaries prevent partial matches inside quantities, prices or dish names.
const serviceWindows=()=>new RegExp(String.raw`(?<![\w$.:])(?:from\s*:?\s*|served\s+(?:from\s+)?|available\s+(?:from\s+)?)?(?:${COMPACT_LUNCH_WINDOW.source}|${windowPattern})(?![\w:])(?!(?:\s+)(?:pieces?|pcs?|oz|ounces?|pounds?|lb|people|persons?|inch(?:es)?)\b)`,'gi');
const stripWindows=s=>s.replace(serviceWindows(),(match,index,original)=>{
  const before=original.slice(0,index),after=original.slice(index+match.length);
  // A bare numeric range inside a meal may be a quantity. A clock notation,
  // service introducer/label, or a separated terminal window establishes time.
  const explicit=/\b(?:from|served|available)\b|:|\b[ap]\.?m\.?/i.test(match)
    || /\b(?:lunch|night(?:ly)?|all[ -]day)(?: specials?)?\s*[:(]?\s*$/i.test(before);
  return explicit || /^\s*$|^\s*[)\],;.!:–—-]|^\s*\n/.test(after)?' ':match;
});
function withoutService(s) {
  return stripWindows(s).replace(/\b(?:all[ -]+day|lunch|nightly)\s*(?:specials?)?\s*:?/gi,' ')
    .replace(/[()]/g,' ').replace(/\s+/g,' ').trim();
}
// The model also reports that printed window as a possible typo (November 4:
// "Time '11-130' is likely a typo for 11-1:30"). Such a note questions only the
// notation accepted above, so it cannot hold the meal. The vocabulary is closed,
// never a list of banned words: a price, dish, side, other time, negation or any
// unrecognized word keeps the offer uncertain.
const WINDOW_NOTE_WORDS=new Set(('time times window hours hour service lunch printed print notation format formatted '
  +'written shown listed reads read is are it this that as a an the of for in to be likely probably possibly perhaps '
  +'appears seems looks like may might could should typo typographical error misprint missing colon shorthand '
  +'abbreviated abbreviation compact nonstandard unusual unclear ambiguous intended meant means mean interpreted assumed').split(' '));
const COLON_LUNCH_WINDOW=/\b11(?::00)?\s*(?:a\.?m\.?)?\s*(?:-|\bto\b)\s*1:30\s*(?:p\.?m\.?)?(?!\w)/gi;
const stripLunchWindows=s=>s.replace(serviceWindows(),window=>serviceFromEvidence(window)==='lunch'
  ||new RegExp(COMPACT_LUNCH_WINDOW.source,'i').test(window)?' ':window);
const dashes=s=>s.normalize('NFKC').replace(/[–—]/g,'-');
function compactWindowNote(note) {
  const text=dashes(String(note));
  if(text.includes('$') || text.replace(COMPACT_LUNCH_WINDOW,'')===text) return false;
  const rest=stripLunchWindows(text).replace(COLON_LUNCH_WINDOW,' ').replace(/\b(?:1:30|130)\b/g,' ');
  return [...rest.toLowerCase().matchAll(/[\p{L}\p{N}:]+/gu)].every(([word])=>WINDOW_NOTE_WORDS.has(word));
}
// The window must be printed in this meal's own evidence, with no other time or
// service label beside it there or in its service fields.
function compactWindowEvidence(offer) {
  const evidence=dashes(String(offer.evidence??'')),rest=evidence.replace(COMPACT_LUNCH_WINDOW,' ');
  if(rest===evidence || new RegExp(windowPattern,'i').test(rest) || !['unknown','lunch'].includes(serviceFromEvidence(rest))) return false;
  return [offer.service_time,offer.service_evidence].every(field=>
    !stripLunchWindows(dashes(String(field??''))).replace(COLON_LUNCH_WINDOW,' ').replace(/\blunch\b/gi,' ').replace(/[()\s]/g,''));
}
// December 7: a weekly row printed without a price is complete as printed. A
// note that ONLY says so (closed vocabulary) is not an uncertainty, provided
// neither the row's evidence nor its content carries any price or digit-amount.
// Any other wording, or a price anywhere in the row, keeps the note.
const ABSENT_PRICE_NOTE=/^\s*(?:(?:no|missing)\s+(?:printed\s+)?price(?:s)?(?:\s+(?:is|was|are))?(?:\s+(?:printed|listed|shown|given|visible))?|price(?:s)?\s+(?:is|are|was)?\s*(?:not|n['’]t)\s+(?:printed|listed|shown|given|visible)(?:\s+(?:for\s+(?:(?:this|the|each|an?)\s+)?(?:individual\s+)?(?:row|day|meal|entry|item|weekday)s?|on\s+(?:the\s+)?poster))?)\s*\.?\s*$/i;
export function withoutAbsentPriceNotes(entry) {
  const notes=entry?.uncertainties;
  if(!Array.isArray(notes) || !notes.length) return entry;
  const text=`${entry.evidence ?? ''} ${entry.content ?? ''}`;
  if(text.includes('$') || prices(text).length || /\d+\.\d{2}\b/.test(text)) return entry;
  return {...entry,uncertainties:notes.filter(note=>!(typeof note==='string' && ABSENT_PRICE_NOTE.test(note)))};
}
export function hasUnresolvedUncertainty(offer) {
  const notes=offer?.uncertainties;
  if(!notes?.length) return false;
  return !Array.isArray(notes) || !notes.every(compactWindowNote) || !compactWindowEvidence(offer);
}
// Only a leading punctuated list marker is presentation. Bare quantities,
// including "1 or 2 Piece Fish", remain part of the exact fact comparison.
// Posters may decorate that marker ("*1) CRISPY ... DRINK-* $9.75", November 12):
// only this fixed set of marks may precede it, never letters, digits or "$".
const withoutListMarker=s=>s.replace(/^\s*(?:[*•·~#_]+\s*)?\d+[).]\s+(?=\S)/u,'');
function priceFacts(s) {
  const p=prices(s);
  // A minus attached to the amount (-$9.75), or a leading one with nothing
  // before it, is a negative price. A spaced hyphen after text ("Drink - $9.75")
  // is a separator, like the printed dash it transcribes.
  if (s.replace(pricePattern(),'').includes('$') || /[−+]\s*\$|[-–—]\$|^\s*-\s*\$/.test(s)
    || /\$\s*(?:\d+(?:\.\d{2})?|\.\d{2})\s*[-–—/]\s*\d/.test(s)) throw Error('Ambiguous price evidence');
  return p;
}
function normalizedTime(s) {
  if (!s.trim()) return '';
  const found=[...s.matchAll(windows())].map(m=>m[0]);
  // Collapse duplicate windows only after checking the entire residual text.
  const residual=s.replace(windows(),'').replace(/[()]/g,'').trim();
  if (found.length>1 && new Set(found.map(f=>factKey(f))).size===1 && !residual) return found[0].trim();
  return s.trim();
}
// POSTER_FORMATTING_RULES instruct the model to join a visually established
// bundle printed over separate lines with "&" (e.g. a pizza and wings box for one
// price). That added "&" is presentation. Every other word, price and printed
// connector (including "or") must match the evidence in order; an "&" may only
// be ADDED, never substituted for or dropped from printed text.
function sameTokensAllowingBundleConnectors(content,evidence) {
  const c=factKey(content).split(' ').filter(Boolean),e=factKey(evidence).split(' ').filter(Boolean);
  let added=(content.match(/&/g)??[]).length-(evidence.match(/&/g)??[]).length,i=0,j=0;
  while(i<c.length||j<e.length) {
    if(i<c.length&&j<e.length&&c[i]===e[j]) {i++;j++;continue;}
    if(i<c.length&&c[i]==='and'&&added>0) {i++;added--;continue;}
    return false;
  }
  return true;
}
export function normalizeEvidenceOffer(input) {
  if (!input || typeof input.content!=='string' || !input.content.trim() || input.content.length>1200
    || typeof input.evidence!=='string' || input.evidence.length>2400
    || typeof input.service_time!=='string' || input.service_time.length>240
    || (input.service_evidence!=null && (typeof input.service_evidence!=='string' || input.service_evidence.length>600))
    || (input.date_evidence!=null && (typeof input.date_evidence!=='string' || input.date_evidence.length>600))
    || (input.uncertainties!=null && (!Array.isArray(input.uncertainties) || input.uncertainties.length>8
      || input.uncertainties.some(s=>typeof s!=='string'||s.length>300)))) throw Error('Invalid offer evidence');
  const evidence=input.evidence;
  let content=clean(input.content), time=clean(input.service_time);
  const cp=priceFacts(content), ep=priceFacts(evidence), tp=priceFacts(time);
  if(cp.length && !ep.length) throw Error('Missing price in original meal evidence');
  if (tp.length) {
    if (tp.length!==1) throw Error('Ambiguous service_time price');
    const price=tp[0];
    // A price separator after a complete time is presentation; a leading minus is not.
    time=time.replace(/\s+[–—]\s+(?=\$)/g,' ').replace(pricePattern(),'').trim();
    time=normalizedTime(time);
    const residual=stripWindows(time).replace(/\b(?:lunch|night(?:ly)?|all[ -]day)(?: specials?)?\b/gi,'').replace(/[()]/g,'').trim();
    if (residual || (time && ['unknown','conflict'].includes(serviceFromEvidence(time)))) throw Error('Ambiguous service_time price');
    if (cp.length && (cp.length!==1 || cp[0].cents!==price.cents)) throw Error('Conflicting offer price');
    if (!cp.length && (ep.length!==1 || ep[0].cents!==price.cents)) throw Error('Missing corroborating price evidence');
  } else time=normalizedTime(time);
  const cCore=withoutService(withoutListMarker(content)).replace(pricePattern(),'');
  const eCore=withoutService(withoutListMarker(evidence)).replace(pricePattern(),'');
  // Full meal evidence, unlike a bare service label, must preserve every token.
  if (ep.length && !sameTokensAllowingBundleConnectors(cCore,eCore)) throw Error('Meal facts differ from original evidence');
  if (cp.length && ep.length && JSON.stringify(cp.map(p=>p.cents))!==JSON.stringify(ep.map(p=>p.cents))) throw Error('Conflicting offer price');
  if (!cp.length && ep.length) {
    if (ep.length!==1 || /\b(?:add|extra|upcharge|substitute|discount|upgrade|optional|modifier)\b/i.test(evidence)) throw Error('Ambiguous offer price evidence');
    content=`${content} ${ep[0].text.replace(/\s/g,'')}`;
  }
  // Missing connectors cannot be silently repaired using a remembered menu.
  if (/\bsoup\s+coleslaw\b/i.test(content)) throw Error('Ambiguous side alternatives');
  if (content.length>150) throw Error('Offer exceeds 150 characters without lossless representation');
  return {content,service_time:time,evidence,...(input.service_evidence!=null?{service_evidence:input.service_evidence}:{})};
}

// A meal may genuinely print no price: it still publishes, without an invented or
// inherited price, and staff are notified. Price-like text in its own words or the
// poster heading means a price exists that was not reliably read, so the meal holds.
const PRICE_LIKE=/\$|\b\d+\.\d{2}\b|\bdollars?\b/i;
const verifiedPricelessMeal=o=>!!o.evidence.trim() && !PRICE_LIKE.test(`${o.content} ${o.evidence}`)
  && sameTokensAllowingBundleConnectors(withoutService(withoutListMarker(o.content)),withoutService(withoutListMarker(o.evidence)));

// Keep invalid offers in their original positions. They participate in conflict
// scope and never disappear to manufacture agreement or shift another slot.
// Special events pass no options: an event offer always requires its price.
export function analyzeDailyEvidence(value,{allowUnpriced=false,allowRetail=false}={}) {
  if (!value || !Number.isInteger(value.day_of_week) || value.day_of_week < -1 || value.day_of_week>6
    || typeof value.day_evidence!=='string' || value.day_evidence.length>600
    || typeof value.poster_evidence!=='string' || value.poster_evidence.length>2400
    || !Array.isArray(value.offers) || value.offers.length>48) throw Error('Invalid poster evidence');
  const issues=[];
  const noPrices=allowUnpriced && !PRICE_LIKE.test(`${value.day_evidence} ${value.poster_evidence}`);
  const offers=value.offers.map((raw,index)=>{
    try {
      const o=normalizeEvidenceOffer(raw);
      if (!allowRetail && isGiftCard(`${o.content} ${o.evidence}`)) throw Error('Gift card offer requires Special Events');
      const soup=soupLabel(o.content)||soupLabel(o.evidence);
      if (soup && !readSoup(o)) throw Error('Ambiguous standalone Soup evidence');
      if (!soup && !prices(o.content).length && !(noPrices && verifiedPricelessMeal(o))) throw Error('Missing meal price');
      const service=serviceFromEvidence(`${o.service_time} ${o.service_evidence??''}`);
      if (service==='conflict') throw Error('Conflicting offer service evidence');
      if (hasUnresolvedUncertainty(raw)) throw Error('Uncertain extracted offer');
      if(!soup && service==='unknown') issues.push({index,reason:'Service not established by evidence',service});
      return {...o,...(raw.date_evidence?{date_evidence:raw.date_evidence}:{}),...(raw.uncertainties?{uncertainties:raw.uncertainties}:{} )};
    } catch(error) {
      issues.push({index,reason:error.message,service:serviceFromEvidence(`${raw?.service_time??''} ${raw?.service_evidence??''}`)});
      return raw;
    }
  });
  return {evidence_version:EVIDENCE_VERSION,day_of_week:value.day_of_week,day_evidence:value.day_evidence,
    poster_evidence:value.poster_evidence,offers,issues};
}

// Tuesday's Nightly position belongs to the separate Mexican Night workflow.
export const capacityOf=(service,weekday)=>service==='lunch'||service==='soup'?1:service==='all-day'?2
  :[0,2,6].includes(weekday)?0:[1,5].includes(weekday)?2:1;
// Printed evidence positively placing a whole poster on another day. Such a
// post cannot conflict with today's offers, so it is excluded rather than
// blocking them. Unreadable or self-contradictory day evidence still blocks.
export const OTHER_DAY_REASONS=new Set(['Printed weekday does not match current Chicago day',
  'Printed calendar date does not match current Chicago date','Poster references another or future date; review required']);

// Existing content anchors identity only, never price or service. An offer
// already displayed in a slot (including a protected staff slot) keeps that
// slot; every other offer keeps its printed position unless an anchor occupies
// it, then takes the lowest free position not reserved by an unresolved offer.
function assignPositions(items,service,capacity,slotLayout,reserved) {
  const identity=s=>factKey(s.replace(pricePattern(),'').replace(/\b\d+\s*(?:¢|cents?\b|c\b)/gi,''));
  const anchors=items.map(item=>{
    const matches=slotLayout.filter(s=>s.service===service&&s.content&&s.position<=capacity&&identity(s.content)===identity(item.content));
    return matches.length===1?matches[0].position:null;
  });
  const anchored=anchors.filter(p=>p!==null);
  if(new Set(anchored).size!==anchored.length) return null;
  const taken=new Set(anchored);
  const placed=items.map((item,i)=>anchors[i]!==null?{...item,position:anchors[i]}:null);
  for(let i=0;i<items.length;i++) {
    if(placed[i]) continue;
    let position=items[i].position;
    if(taken.has(position)) {
      position=null;
      for(let p=1;p<=capacity;p++) if(!taken.has(p)&&!reserved.has(p)&&!items.some((o,j)=>j!==i&&!anchors[j]&&o.position===p)) {position=p;break;}
      if(position===null) return null;
    }
    taken.add(position);placed[i]={...items[i],position};
  }
  // Invariant: one offer per slot. Never write two offers to the same position.
  return new Set(placed.map(i=>i.position)).size===placed.length?placed:null;
}

// ── Service resolution ──
// Order of authority for each offer: (1) offer-level evidence (its own printed
// time/label); (2) a narrowly defined, established house layout that fills ONLY
// offers still lacking service evidence; (3) otherwise unresolved. A
// service_evidence that merely repeats the poster heading is heading scope, not
// offer evidence: copying "MONDAY NIGHT SPECIALS" onto All Day repeats must not
// make them night offers.
const isMeal=o=>!soupLabel(o?.content??'')&&!soupLabel(o?.evidence??'');
function offerService(o,p) {
  const heading=` ${factKey(`${p.day_evidence} ${p.poster_evidence}`)} `;
  const labels=[o?.service_time??'',o?.service_evidence??''].filter(s=>s.trim());
  const own=labels.filter(s=>serviceFromEvidence(o.evidence??'')!=='unknown' || !heading.includes(` ${factKey(s)} `));
  // A repeated bare lunch window, absent from every meal's verbatim text,
  // under a Lunch Specials heading is copied scope in the three-meal layout.
  // Explicit labels, distinct windows and any corroborating meal text survive.
  const meals=p.offers.filter(isMeal);
  const bare=s=>!!s.trim() && !stripWindows(s).replace(/[()]/g,'').trim();
  const copied=meals.length===3 && headingService(p)==='lunch'
    && meals.every(m=>pricedMeal(m) && serviceFromEvidence(m.evidence??'')==='unknown'
      && bare(m.service_time??'') && factKey(m.service_time)===factKey(meals[0].service_time)
      && (!(m.service_evidence??'').trim() || (bare(m.service_evidence) && factKey(m.service_evidence)===factKey(m.service_time))))
    && serviceFromEvidence(meals[0].service_time)==='lunch';
  if(copied) return 'unknown';
  return serviceFromEvidence(`${own.join(' ')} ${o.evidence??''}`);
}
// A meal is identifiable by layout when it carries unambiguous printed price(s),
// even if its wording is held for another reason (e.g. a missing printed "or").
function pricedMeal(o) {
  try { return priceFacts(o?.evidence||o?.content||'').length>0; }
  catch { return false; }
}
// The same offer, allowing only the dish-name words to be read in another order
// (October 26: "Grilled Honey Mustard Chicken Sandwich" in the morning,
// "Grilled Chicken Honey Mustard Sandwich" at night). The dish name keeps its
// first and last word; everything from the first "with" on (sides,
// alternatives, connectors and every price) must match exactly and in order.
export function sameOffer(a,b) {
  const x=factKey(a),y=factKey(b);
  if(x===y) return true;
  const parts=s=>{const m=/^(.+?) with (.+)$/.exec(s);return m?[m[1].split(' '),m[2]]:null;};
  const p=parts(x),q=parts(y);
  if(!p || !q || p[1]!==q[1] || p[0].length<3 || p[0].length!==q[0].length
    || p[0][0]!==q[0][0] || p[0].at(-1)!==q[0].at(-1) || !/\bprice\d+c\b/.test(p[1])) return false;
  return [...p[0]].sort().join(' ')===[...q[0]].sort().join(' ');
}
// Cross-poster identity is NOT source fidelity. Only closed grammatical forms
// are equivalent; every price, ingredient, size, quantity and choice survives.
// Never use this comparator to validate a reading against its original image.
export function sameMealIdentity(a,b) {
  if(sameOffer(a,b)) return true;
  if(!hasPrintedPrice(a)||!hasPrintedPrice(b)) return false;
  const identity=s=>factKey(s).replace(/\bon (rye|wheat|white|sourdough) bread\b/g,'on $1')
    .replace(/\b(with|and|or) (?:a|an) (?=cup\b|side salad\b|drink\b)/g,'$1 ');
  return sameOffer(identity(a),identity(b));
}
const headingService=p=>{
  const printed=serviceFromEvidence(`${p.day_evidence} ${p.poster_evidence}`);
  return printed==='unknown' ? p.verifiedCaptionService??printed : printed;
};
const headingNames=(p,pattern)=>pattern.test(`${p.day_evidence} ${p.poster_evidence} ${p.verifiedCaptionHeading??''}`);

// Established house layouts, each applied only when ALL of its identifying
// conditions hold and every explicit label agrees with its assignment.
// Returns Map(offerIndex → service) or null. Never used to repair facts.
function houseLayout(p,isExplicitToday,weekday,known,explicit,verifiedSameDay=false) {
  if(headingNames(p,/\bweekly\b/i)) return null;
  const meals=p.offers.flatMap((o,i)=>isMeal(o)?[i]:[]);
  if(!meals.length) return null;
  const agree=assignment=>meals.every((i,k)=>['unknown',assignment[k]].includes(explicit[i]))?new Map(meals.map((i,k)=>[i,assignment[k]])):null;
  const nightText=i=>['nightly','conflict'].includes(serviceFromEvidence(p.offers[i].content));
  const heading=headingService(p);
  // Timestamp trust comes from the guarded publisher, never extracted JSON.
  // Only the weekday DAILY SPECIALS three-priced-meal format gets this fallback.
  // Allow its known bar branding, including typographic apostrophes, wrapped
  // whitespace and &/and. The whole heading must match; unrelated text cannot
  // acquire service meaning merely by containing "Daily Specials".
  const sameDayLayout=verifiedSameDay && weekday>=1 && weekday<=5
    && /^\s*(?:grayz['’]n\s+buffalo\s+bar\s*(?:&|and)\s+grill\s+)?daily\s+specials\s*$/i.test(p.poster_evidence)
    && !p.day_evidence.trim() && p.day_of_week===-1 && meals.length===3
    && meals.every(i=>prices(p.offers[i].evidence??'').length<=1);
  // The same trusted timestamp also dates an undated "TONIGHT" night poster
  // (October 22: "TONIGHT IS PIZZA NIGHT / SPECIAL IS 5-10PM"). It reaches only
  // the night-heading layouts below, never Tuesday (Mexican Night owns that
  // night) or weekends. planDailyEvidence has already checked every printed
  // field of a trusted source for another weekday, date or future reference.
  const sameDayNight=verifiedSameDay && [1,3,4,5].includes(weekday) && heading==='nightly'
    && !p.day_evidence.trim() && p.day_of_week===-1 && /\btonight\b/i.test(p.poster_evidence);
  if(isExplicitToday!==true && !sameDayLayout && !sameDayNight) return null;
  // Day poster: one Lunch/Day Special meal, then two All Day meals.
  if(meals.length===3 && headingNames(p,/\bspecials?\b/i) && ['unknown','lunch'].includes(heading) && !meals.some(nightText))
    return agree(['lunch','all-day','all-day']);
  if(isExplicitToday!==true && !sameDayNight) return null;
  // Wednesday night poster: one Nightly offer, named Wing Night or Wing Wednesday or
  // printed with its own night time, plus two daytime meals.
  if(isExplicitToday===true && weekday===3 && meals.length===3 && ['unknown','nightly'].includes(heading)) {
    const named=meals.filter(i=>WING_HEADING.test(`${p.offers[i].content} ${p.offers[i].evidence}`));
    const wing=named.length?named:meals.filter(i=>explicit[i]==='nightly');
    const others=meals.filter(i=>!wing.includes(i));
    if(wing.length===1 && ['unknown','nightly'].includes(explicit[wing[0]]) && !others.some(nightText))
      return agree(meals.map(i=>i===wing[0]?'nightly':'all-day'));
  }
  if(heading==='nightly') {
    const capacity=capacityOf('nightly',weekday);
    if(!capacity) return null;
    // Repeats are recognized only by IDENTICAL facts (dish, description, price).
    const repeat=meals.map(i=>!p.issues.some(issue=>issue.index===i&&issue.reason!=='Service not established by evidence')
      && known.some(k=>sameMealIdentity(k,p.offers[i].content)));
    const repeats=meals.filter((_,k)=>repeat[k]);
    // A different price alone cannot establish a new Nightly offer.
    // Keep every other fact and the number and location of prices intact.
    // Compare the same closed set of dish-word permutations with amounts
    // masked only for conflict detection. Never publish the masked text.
    const sameDish=(a,b)=>sameMealIdentity(a.replace(pricePattern(),'$0'),b.replace(pricePattern(),'$0'));
    const changed=meals.filter((i,k)=>!repeat[k] && explicit[i]==='unknown'
      && hasPrintedPrice(p.offers[i].content) && known.some(value=>sameDish(value,p.offers[i].content)));
    const remaining=meals.length-repeats.length;
    const friday=weekday===5 && isExplicitToday && known.length && headingNames(p,/\bfriday\s+night\b/i);
    if(changed.length && (friday || remaining<=capacity)) {
      // Isolate one disagreement only when every other row is independently
      // accounted for. A different sandwich or multiple disputed prices hold.
      if(!friday || changed.length!==1 || remaining-1>capacity ||
        p.issues.some(v=>v.index===changed[0] && v.reason!=='Service not established by evidence')) return null;
      const dishes=meals.map(i=>p.offers[i].content);
      if(dishes.some((a,i)=>dishes.slice(i+1).some(b=>sameDish(a,b))) || !meals.every((i,k)=>explicit[i]==='unknown' ||
        explicit[i]===(repeat[k]?'all-day':'nightly'))) return null;
      if(remaining>capacity) {
        const day=known.filter((a,i)=>!known.slice(0,i).some(b=>sameDish(a,b)));
        if(meals.length!==4 || repeats.length!==1 || !known.every(hasPrintedPrice) || day.length!==2) return null;
      }
      return new Map(meals.map((i,k)=>[i,i===changed[0]?'held-night-price':repeat[k]?'all-day':'nightly']));
    }
    if((friday && remaining>0 && remaining<=capacity) || (repeats.length && remaining===capacity))
      return agree(meals.map((_,k)=>repeat[k]?'all-day':'nightly'));
    // A supported dated house layout can establish its Nightly prefix even if
    // a trailing All Day reading needs review. Never infer over an explicit
    // contradiction or a repeated/competing Nightly dish in that trailing pair.
    const name=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][weekday];
    const dish=s=>factKey(s).split(' with ')[0].replace(/\bprice\d+c\b/g,'')
      .replace(/\bon (rye|wheat|white|sourdough) bread\b/g,'on $1').trim();
    if([1,3,4].includes(weekday) && known.length && meals.length===capacity+2 && !p.joined_offers
      && headingNames(p,new RegExp(String.raw`\b${name}\s+night\b`,'i'))
      && meals.slice(0,capacity).every(i=>['unknown','nightly'].includes(explicit[i])&&!known.some(k=>dish(k)===dish(p.offers[i].content)))
      && meals.slice(capacity).every(i=>['unknown','all-day'].includes(explicit[i])
        && (explicit[i]==='all-day'||[p.offers[i].content,withoutService(withoutListMarker(p.offers[i].evidence??''))]
          .every(text=>known.some(k=>dish(text)===dish(k))))
        && !meals.slice(0,capacity).some(j=>[p.offers[i].content,withoutService(withoutListMarker(p.offers[i].evidence??''))]
          .some(text=>dish(text)===dish(p.offers[j].content))))) {
      return new Map(meals.flatMap((i,k)=>k<capacity?[[i,'nightly']]:repeat[k]?[[i,'all-day']]:[]));
    }
    // A four-row heading alone cannot establish which rows belong to All Day.
    if(!repeats.length && meals.length===capacity) return agree(meals.map(()=>'nightly'));
    return null;
  }
  // A single-service heading covering no more meals than that service holds.
  if(['lunch','all-day'].includes(heading) && meals.length<=capacityOf(heading,weekday)) return agree(meals.map(()=>heading));
  return null;
}

// One pizza printed in several sizes is ONE special (the house convention and
// the Thursday recurring default: one slot, one size per line). The model may
// read each size box as its own offer. Join only an adjacent run of complete,
// certain, singly priced "<size> <same pizza>" offers with distinct sizes and
// identical service fields, each price corroborated by its own evidence, on a
// night poster. Content and evidence are joined verbatim, one size per line,
// so every printed size and price survives and nothing is invented. Any other
// shape is left untouched for the ordinary checks.
// A complete, certain, singly priced offer whose printed text starts with a
// variant label: {variant, dish, service}, or null.
function variantOffer(o,pattern) {
  if(!o || typeof o.content!=='string' || typeof o.evidence!=='string' || typeof o.service_time!=='string'
    || (o.uncertainties?.length) || (o.date_evidence??'').trim()) return null;
  let cp,ep;
  try { cp=priceFacts(o.content);ep=priceFacts(o.evidence); } catch { return null; }
  if(cp.length!==1 || ep.length!==1 || cp[0].cents!==ep[0].cents) return null;
  const m=pattern.exec(clean(o.content).replace(pricePattern(),'').trim());
  return m?{variant:m[1].toLowerCase(),dish:factKey(m[2]),service:factKey(`${o.service_time}|${o.service_evidence??''}`)}:null;
}
function joinVariants(value,variantOf) {
  if(!value || !Array.isArray(value.offers) || serviceFromEvidence(`${value.day_evidence??''} ${value.poster_evidence??''}`)!=='nightly') return value;
  const offers=[];
  for(let i=0;i<value.offers.length;) {
    const first=variantOf(value.offers[i]);let j=i+1;
    while(first && j<value.offers.length) {
      const next=variantOf(value.offers[j]);
      if(!next || next.dish!==first.dish || next.service!==first.service
        || value.offers.slice(i,j).some(o=>variantOf(o).variant===next.variant)) break;
      j++;
    }
    if(j-i<2) {offers.push(value.offers[i]);i++;continue;}
    const run=value.offers.slice(i,j);
    offers.push({...run[0],content:run.map(o=>clean(o.content)).join('\n'),evidence:run.map(o=>o.evidence).join('\n'),uncertainties:[]});
    i=j;
  }
  return offers.length===value.offers.length?value:{...value,offers,joined_offers:true};
}
const SIZE=String.raw`(\d{1,2})\s*(?:-\s*)?(?:inch(?:es)?\b|in\.|"|”|″|'')`;
const pizzaSize=o=>{
  const v=variantOffer(o,new RegExp(String.raw`^\s*${SIZE}\s+(.+?)\s*$`,'iu'));
  return v && /\bpizza\b/.test(v.dish)?v:null;
};
export const joinPizzaSizes=value=>joinVariants(value,pizzaSize);
// The same dish printed once per protein ("Chicken Stir Fry $12.99", "Steak
// Stir Fry $13.99") is ONE special with its labelled prices, under the same
// rules. The shared dish name must be at least two words, so unrelated
// one-word dishes ("Chicken Wrap", "Steak Wrap") are not drawn together merely
// by a shared noun. Nothing is joined to fit capacity: unrelated offers stay apart.
const proteinVariant=o=>{
  const v=variantOffer(o,/^\s*(chicken|steak|beef|pork|shrimp)\s+(.+?)\s*$/iu);
  return v && v.dish.split(' ').length>=2?v:null;
};
export const joinProteinVariants=value=>joinVariants(value,proteinVariant);

// A complete daily reading that found nothing to publish: no offers, no
// delivery notice, no uncertainty, and no specials wording or printed price in
// the poster heading or the Facebook caption. Structural only, never a holiday
// or topic keyword list. Such posts (closures, greetings, announcements, photos)
// are non-actionable: they never block, alert or need staff, and keep their
// import history. Any offer, price or specials signal keeps a post actionable.
const SPECIALS_WORDING=/\bspecials?|menu|lunch|night|soup\b/i; // planner skip test below
export function noActionableSpecials(reading,caption='') {
  if (!reading || typeof reading!=='object' || Array.isArray(reading) || 'type' in reading) return false;
  if (!Array.isArray(reading.offers) || reading.offers.length) return false;
  if (typeof reading.day_evidence!=='string' || typeof reading.poster_evidence!=='string') return false;
  if (Array.isArray(reading.uncertainties) && reading.uncertainties.length) return false;
  const d=reading.delivery;
  if (d!==undefined && (!d || typeof d!=='object' || !['none',undefined].includes(d.status)
    || String(d.evidence??'').trim() || String(d.date_evidence??'').trim() || d.uncertainties?.length)) return false;
  const text=`${reading.day_evidence} ${reading.poster_evidence} ${typeof caption==='string' ? caption : ''}`;
  return !SPECIALS_WORDING.test(text) && !/\$\s*\.?\d|\d\s*¢/.test(text) && !/\bdeliver/i.test(text);
}

export function planDailyEvidence(candidates,weekday,{validateDay,canonicalize,today,existingAllDay=[],slotLayout=[],verifiedSameDaySources=new Set(),sourceTimes=[],sourceCaptions=[],sectionResults=[]}) {
  // Verified post times from the publisher. Equal or unknown times prove nothing.
  const newer=(a,b)=>Number.isFinite(sourceTimes[a]) && Number.isFinite(sourceTimes[b]) && sourceTimes[a]>sourceTimes[b];
  const rejectedSources=[],excludedSources=[],unresolvedTargets=[],blocked=new Set();
  const sources=[];
  for (let source=0;source<candidates.length;source++) {
    let p,isExplicitToday;
    try {
      const raw=candidates[source];
      if (['weekly-lunch','mexican-night'].includes(raw?.type) && !('offers' in raw)) continue;
      const proof=sectionResults[source];
      if(proof) {
        // Supplied only by the caller that verified the immutable readings.
        // Preserve original row order, missing slots and exact price labels.
        if(proof.kind!=='daily' || !verifiedSameDaySources.has(source) || proof.rows.length!==raw.offers.length)
          throw Error('Unproven daily destination');
        const issues=[];
        proof.rows.forEach((row,index)=>{
          const plan=proof.plan.find(p=>p.id===row.id);
          if(row.service==='event' || row.date!==today) throw Error('Ineligible section');
          if(!plan || raw.staff_confirmed_indices?.includes(index))
            issues.push({index,reason:'Withheld or manually resolved section'});
          else if(raw.offers[index].content!==plan.content) throw Error('Changed section projection');
        });
        p={...raw,issues};
      } else {
        const joined=joinProteinVariants(joinPizzaSizes(raw));
        p={...analyzeDailyEvidence(joined,{allowUnpriced:true}),joined_offers:joined.joined_offers===true};
      }
      if(!p.offers.length && !SPECIALS_WORDING.test(`${p.day_evidence} ${p.poster_evidence}`)) {
        // A non-specials announcement printed for another day (November 25: a
        // Thanksgiving 11/26 closure) is excluded like any other-day poster, so
        // its stored import failure cannot block or alert today's specials.
        try { validateDay(p,weekday,today); }
        catch(error) { if(OTHER_DAY_REASONS.has(error.message)) excludedSources.push({index:source,reason:error.message}); }
        continue;
      }
      isExplicitToday=validateDay(p,weekday,today);
      // Caption context comes only from verified same-day database sources,
      // never a model-supplied field. It fills missing scope; printed scope wins.
      const caption=sourceCaptions[source];
      if(verifiedSameDaySources.has(source) && typeof caption==='string' && caption.trim()) {
        try {
          validateDay({...p,poster_evidence:caption},weekday,today);
          const service=serviceFromEvidence(caption);
          if(!['unknown','conflict'].includes(service)) {
            p.verifiedCaptionService=service;
            if(service==='nightly')p.verifiedCaptionHeading=`${['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][weekday]} Night`;
          }
        } catch { /* Conflicting/future captions cannot supply missing scope. */ }
      }
    } catch(error) {
      if(OTHER_DAY_REASONS.has(error.message)) excludedSources.push({index:source,reason:error.message});
      else {rejectedSources.push({index:source,reason:error.message});blocked.add('*');}
      continue;
    }
    try {
      // An offer-level date may differ from a correct heading; that cannot be
      // proof the whole poster is elsewhere, so it blocks rather than excludes.
      if(!isExplicitToday && verifiedSameDaySources.has(source)) {
        // Check all printed fields before allowing the narrowly scoped fallback.
        validateDay({...p,poster_evidence:[p.poster_evidence,...p.offers.flatMap(o=>
          [o.content,o.evidence,o.service_time,o.service_evidence,o.date_evidence])].filter(Boolean).join(' ')},weekday,today);
      }
      for (const o of p.offers) if(o?.date_evidence) validateDay({...p,poster_evidence:`${p.poster_evidence} ${o.date_evidence}`},weekday,today);
    } catch(error) {rejectedSources.push({index:source,reason:error.message});blocked.add('*');continue;}
    sources.push({source,p,isExplicitToday,explicit:sectionResults[source]?.rows.map(row=>row.service)??p.offers.map(o=>isMeal(o)?offerService(o,p):'soup')});
  }
  const contentIssue=(p,i)=>p.issues.find(v=>v.index===i && v.reason!=='Service not established by evidence');
  const known=existingAllDay.map(e=>({content:e.content,source:-1}));
  // Only presentation differences can identify a section repeat. Retain
  // every ordered price and owner, including equal amounts on different lines.
  const displayKey=value=>{
    const text=value.toLowerCase().trim().replace(/[ \t]+/gu,' ');
    try {
      const {facts,rest}=scanSectionPrices(text,'display','addon',null);
      // The scanner leaves a placeholder at each original amount. Neither
      // the sequence nor duplicates may be lost when comparing two menus.
      return JSON.stringify([rest,facts.map(f=>f.cents)]);
    } catch { return JSON.stringify([text]); } // legacy display outside this grammar
  };
  const knownFrom=source=>known.filter(k=>k.source!==source).map(k=>k.content);
  const resolve=s=>{
    const own=known.filter(k=>k.source===s.source).map(k=>k.content);
    const prior=knownFrom(s.source);
    const explicit=s.explicit.map((service,i)=>!sectionResults[s.source] && service==='nightly' && !contentIssue(s.p,i)
      && prior.some(k=>sameMealIdentity(k,s.p.offers[i].content))?'all-day':service);
    const layout=houseLayout(s.p,s.isExplicitToday,weekday,[...prior,...own],explicit,verifiedSameDaySources.has(s.source));
    return explicit.map((service,i)=>{
      if(service==='soup') return 'soup';
      // A second printing on the very same poster is already represented
      // by its explicitly labelled All Day row. It consumes no extra slot.
      if((s.explicit[i]==='nightly' || (service==='unknown' && headingService(s.p)==='nightly'))
        && !contentIssue(s.p,i) && own.some(k=>sectionResults[s.source]
          ?displayKey(k)===displayKey(s.p.offers[i].content):sameMealIdentity(k,s.p.offers[i].content))) return null;
      if(sectionResults[s.source]){
        if(service==='nightly' && knownFrom(s.source).some(k=>displayKey(k)===displayKey(s.p.offers[i].content)))return 'all-day';
        return service;
      }
      if(service==='unknown' && layout?.get(i)==='held-night-price') {
        // One independently identified evening price differs. Audit that
        // source once, without proposing a price or contesting daytime slots.
        unresolvedTargets.push({source:s.source,service:'unknown',position:i+1,content:'',
          reason:'Evening price differs from verified All Day offer'});
        return null;
      }
      if(service==='unknown' && layout?.has(i)) return layout.get(i);
      // Established automation may identify an exact repeat; defaults never establish facts.
      if(service==='unknown' && !contentIssue(s.p,i) && knownFrom(s.source).some(k=>sameMealIdentity(k,s.p.offers[i].content))) return 'all-day';
      return service;
    });
  };
  // Gather independently identified All Day rows before routing evening
  // offers, including explicitly labelled rows on mixed-service posters.
  for(const s of sources) {
    if(headingService(s.p)!=='nightly' && !s.explicit.includes('nightly')) s.services=resolve(s);
    (s.services??s.explicit).forEach((service,i)=>{
      if(service==='all-day' && !contentIssue(s.p,i)) known.push({content:s.p.offers[i].content,source:s.source});
    });
  }
  for(const s of sources) if(!s.services) s.services=resolve(s);

  // Build per-source proposals with stable reading-order positions per service.
  // The dish named before its sides/price: similar-looking offers share it.
  const dishName=text=>factKey(text.replace(pricePattern(),'').split(/\s+(?:w\/\s*|with\s+)|\s+[-–—]\s*$/i)[0]);
  const proposals=new Map(),reserved=new Map(),pending=[],offered=[],heldBy=new Map();
  // When a section reading participates, textual similarity must not merge
  // owners across sources (e.g. swapped amounts on the same two sizes).
  const sameDisplayed=sectionResults.some(Boolean)?((a,b)=>displayKey(a)===displayKey(b)):sameOffer;
  for(const {source,p,services} of sources) {
    const positions=new Map(),sourceItems=new Map(),placedAt=[];
    services.forEach((service,i)=>{
      if(service===null || ['unknown','conflict'].includes(service)) return;
      const pos=(positions.get(service)??0)+1;positions.set(service,pos);placedAt[i]=pos;
    });
    const unresolved=services.flatMap((service,i)=>['unknown','conflict'].includes(service)?[i]:[]);
    // Every unpublishable meal on any post is evidence that could contradict a
    // similar-looking offer elsewhere (checked once all posts are planned).
    services.forEach((service,i)=>{if(service!=='soup' && (unresolved.includes(i)||contentIssue(p,i))) pending.push({source,service,content:p.offers[i]?.content??'',
      evidence:withoutService(withoutListMarker(p.offers[i]?.evidence??''))});});
    unresolved.forEach(i=>unresolvedTargets.push({source,service:'unknown',position:i+1,content:'',
      reason:contentIssue(p,i)?.reason??(services[i]==='conflict'?'Conflicting offer service evidence':'Service not established by evidence')}));
    for(let i=0;i<p.offers.length;i++) {
      const service=services[i];
      if(service===null || ['unknown','conflict'].includes(service)) continue;
      const o=p.offers[i],pos=placedAt[i],capacity=capacityOf(service,weekday);
      const hold=reason=>{
        const target={source,service,position:pos,content:'',reason};
        unresolvedTargets.push(target);heldBy.set(target,source);
        const r=reserved.get(service)??new Map();r.set(pos,source);reserved.set(service,r);
      };
      const issue=contentIssue(p,i);
      if(issue) {hold(issue.reason);continue;}
      // Keep equivalent displayed wording, but retain the repeat as ordering
      // evidence: silently dropping it could let an older conflicting post win.
      const exact=!!sectionResults[source];
      const covered=exact && service==='all-day' && sectionResults[source].rows[i].service==='nightly'
        && knownFrom(source).find(k=>displayKey(k)===displayKey(o.content));
      // The original All Day source owns the value. A nighttime repeat can
      // corroborate its date but must not propose another slot or rewrite it.
      if(covered){offered.push({service,content:covered,source,preserve:true});continue;}
      const repeated=!exact&&service==='all-day'&&headingService(p)==='nightly'&&knownFrom(source).some(k=>sameMealIdentity(k,o.content));
      const preserved=repeated?(slotLayout.find(s=>s.service==='all-day'&&!s.price&&!s.section_link&&s.content&&sameMealIdentity(s.content,o.content))
        ??existingAllDay.find(s=>sameMealIdentity(s.content,o.content))):null;
      if(pos>capacity) {blocked.add(service);unresolvedTargets.push({source,service,position:pos,content:'',reason:'Destination capacity exceeded'});continue;}
      if(service!=='soup') {
        // An unresolved meal competes for this offer's slot only if it could be
        // in the same service AHEAD of it while capacity remains. An identical
        // repeat of another post's verified All Day offer takes that post's slot,
        // so its own poster's layout cannot displace it.
        const repeat=service==='all-day' && knownFrom(source).some(k=>sameDisplayed(k,o.content));
        if(!repeat && unresolved.some(u=>u<i && (positions.get(service)??0)<capacity)) {hold('Unresolved sibling could compete for this slot');continue;}
      }
      if(exact && /\bsoup\s+coleslaw\b/i.test(o.content)){hold('Ambiguous side alternatives');continue;}
      const printedService=exact?serviceFromEvidence(o.content):'unknown';
      if(exact && service!=='soup' && printedService!=='unknown' && printedService!==service){
        hold('Conflicting offer service evidence');continue;
      }
      const labeled=/^\s*Soups?\s*:/i.test(o.content)?o.content:'Soup: '+o.content;
      let content=exact?(service==='soup'?standaloneSoup({content:labeled,evidence:labeled,service_time:''}):o.content):preserved?.content??(service==='soup'?readSoup(o):o.content);
      if(weekday===3 && service==='nightly' && isWingOffer(o)) content=validateWingNight(o.content,o.evidence);
      if(!content && service==='soup'){hold('Ambiguous standalone Soup evidence');continue;}
      if(!content) {hold('Missing, malformed or ambiguous Wing Night prices');continue;}
      const items=sourceItems.get(service)??[];
      if(!preserved&&!exact)content=canonicalize(content,weekday,service==='soup'?'custom':service);
      // An equivalent offer already displayed in canonical form keeps its
      // wording, whichever post is read first: a reprint with other punctuation
      // or dish-word order never rewrites it. A non-canonical display (such as
      // an uppercase reading) is still corrected to the canonical text.
      const svc=service==='soup'?'custom':service;
      const shown=exact||service==='soup'?null:slotLayout.find(s=>s.service===service && s.content && s.content!==content
        && canonicalize(s.content,weekday,svc)===s.content && sameDisplayed(s.content,content));
      items.push({position:pos,content:shown?.content??content,source});sourceItems.set(service,items);
      offered.push({service:service==='soup'?'custom':service,content:shown?.content??content,source,preserve:!!preserved});
    }
    // Separate posts must agree. Identical facts repeated on another post are
    // consistent; a subset is consistent; anything else (including the same dish
    // at another price) is a conflict for that service only.
    for(const [service,items] of sourceItems) {
      const existing=proposals.get(service);
      const within=(a,b)=>a.every(o=>b.some(e=>sameDisplayed(o.content,e.content)));
      if(!existing) proposals.set(service,items);
      else if(within(items,existing)) {
        // Corroboration does not change wording, but it advances authority for
        // precisely the matching offers. Keep that time for later conflicts.
        proposals.set(service,existing.map(e=>items.some(i=>sameDisplayed(i.content,e.content))&&newer(source,e.source)?{...e,source}:e));
        continue;
      }
      else if(within(existing,items)) proposals.set(service,items);
      // A newer verified poster supersedes an older conflicting one for this service.
      else if(existing.filter(e=>!items.some(i=>sameDisplayed(i.content,e.content))).every(e=>newer(e.source,source))) continue;
      else if(existing.filter(e=>!items.some(i=>sameDisplayed(i.content,e.content))).every(e=>newer(source,e.source))) proposals.set(service,items);
      else {blocked.add(service);unresolvedTargets.push({source_indices:[existing[0].source,source],service,position:1,content:'',reason:'Conflicting source offers'});}
    }
  }
  const targets=[];
  for(const [service,items] of proposals) {
    if(blocked.has('*')||blocked.has(service)) continue;
    // Never assume similar-looking offers match: an unresolved meal with the same
    // dish name but different facts (price, sides, wording) holds this service.
    const competing=pending.filter(u=>(u.service===service||['unknown','conflict'].includes(u.service))&&items.some(item=>!newer(item.source,u.source)
      && [u.content,u.evidence].some(text=>dishName(text)===dishName(item.content)&&factKey(text)!==factKey(item.content))));
    if(service!=='soup' && competing.length) {
      unresolvedTargets.push({source_indices:[...new Set([...items,...competing].map(i=>i.source))],service,position:1,content:'',reason:'Unresolved offer could contradict this offer'});continue;
    }
    if(new Set(items.map(o=>factKey(o.content))).size!==items.length) continue;
    // A slot held by another post's unresolved offer is contested: hold the service.
    // A hold left by an older poster does not outlive the newer poster replacing it.
    const holds=new Map([...(reserved.get(service)??new Map())].filter(([,held])=>!items.some(item=>newer(item.source,held))));
    if(items.some(item=>holds.has(item.position) && holds.get(item.position)!==item.source)) {
      unresolvedTargets.push({source_indices:[...new Set([...items.map(i=>i.source),...holds.values()])],service,position:1,content:'',reason:'Slot contested by another post'});continue;
    }
    // Soup has a single reserved destination and no identity anchors.
    const positioned=service==='soup'?items
      :assignPositions(items,service,capacityOf(service,weekday),slotLayout,new Set(holds.keys()));
    if(!positioned) {
      unresolvedTargets.push({source_indices:[...new Set(items.map(i=>i.source))],service,position:1,content:'',reason:'Ambiguous existing slot assignment'});continue;
    }
    targets.push({day_of_week:weekday,service:service==='soup'?'custom':service,...(service==='soup'?{role:'soup'}:{}),partial:true,
      items:positioned.map(({source:_source,...item})=>item)});
  }
  // Every post printing an offer: the newest of them decides whether it beats a staff edit.
  const offeredBy=(service,content)=>offered.filter(o=>o.service===service && sameDisplayed(o.content,content)).map(o=>o.source);
  const preservesPublication=(service,content)=>{
    const matches=offered.filter(o=>o.service===service&&sameDisplayed(o.content,content));
    const latest=Math.max(...matches.map(o=>sourceTimes[o.source]).filter(Number.isFinite));
    const newest=matches.filter(o=>sourceTimes[o.source]===latest);
    return newest.length>0&&newest.every(o=>o.preserve);
  };
  const stale=target=>heldBy.has(target) && proposals.get(target.service)?.some(item=>newer(item.source,heldBy.get(target)));
  return {targets,rejectedSources,excludedSources,unresolvedTargets:unresolvedTargets.filter(target=>!stale(target)),offeredBy,preservesPublication};
}

// A weekly row's verbatim evidence normally begins with its own weekday label
// (optionally with a date). Remove only a label naming THIS entry's day; any
// other weekday label is a day-association error and remains in the comparison.
// Posters may frame the label with decorative marks ("* MONDAY *", "— MONDAY —");
// only that fixed punctuation set is layout, never letters, digits or "$".
const WEEKDAY_LABELS=[null,'mon(?:day)?','tue(?:s(?:day)?)?','wed(?:nesday)?','thu(?:r(?:s(?:day)?)?)?','fri(?:day)?'];
const LABEL_MARK=String.raw`[*•·~=#_|–—-]`;
export function weeklyEntryEvidence(evidence,day) {
  const label=WEEKDAY_LABELS[day];
  if(!label) return evidence;
  return evidence.replace(new RegExp(String.raw`^\s*(?:${LABEL_MARK}+\s*)?${label}\.?(?:\s+\d{1,2}\/\d{1,2})?(?:\s*${LABEL_MARK}+(?=\s|$))?\s*(?:[:.–—-]\s*|\n\s*|\s+(?=\S))`,'i'),'');
}
// Same facts, ignoring service labels/windows and presentation punctuation.
// Word ORDER is significant: a reordered meal can change sides or alternatives.
export const sameMealFacts=(content,evidence)=>sameTokensAllowingBundleConnectors(withoutService(content),withoutService(evidence));

// Presentation only, after the caller establishes the meal/price association.
// Never reposition choices, modifiers, malformed prices or price ranges.
export function trailingDailyPrice(content) {
  const found=[...content.matchAll(pricePattern())];
  if(found.length!==1 || content.replace(pricePattern(),'').includes('$')
    || /[−+]\s*\$|[-–—]\$|\$\s*\d+(?:\.\d{2})?\s*[-–—/]\s*\d/.test(content)
    || /\b(?:add|extra|upcharge|substitut\w*|discount|upgrade|optional|modifier)\b/i.test(content)) return content;
  const price=found[0];
  if(/^\s*(?:each\b|per\b|\/)/i.test(content.slice(price.index+price[0].length))) return content;
  const meal=(content.slice(0,price.index)+content.slice(price.index+price[0].length)).replace(/\s+/g,' ').trim();
  return meal ? `${meal} ${price[0].replace(/\s/g,'')}` : content;
}

// Recover size labels and move their already-printed run out of the description.
// The raw item must pass factual comparison BEFORE this lossless presentation.
export function normalizeMexicanSizeItem(item) {
  const title=labelBareSizePrices(item.title,item.evidence??item.description);
  let description=item.description;
  const pairs=s=>[...String(s).matchAll(/\b(large|small|medium|mini)\s+(\$\s*(?:\d+(?:\.\d{2})?|\.\d{2}))/gi)];
  const a=pairs(title),b=pairs(description);
  if(a.length>1 && a.length===b.length && a.every((p,i)=>factKey(p[0])===factKey(b[i][0]))) {
    const suffix=description.slice(b[0].index);
    if(/^[\s|/•·,]*$/.test(suffix.replace(/\b(?:large|small|medium|mini)\s+\$\s*(?:\d+(?:\.\d{2})?|\.\d{2})/gi,'')))
      description=description.slice(0,b[0].index).trimEnd();
  }
  return {...item,title,description};
}
// A title that lists BARE size prices ("Taco Salad ... $9.00 | $8.50 | $6.00")
// while its own verbatim evidence prints exactly one LABELLED run with the same
// amounts in the same order ("Large $9.00 • Small $8.50 • Mini $6.00") gets
// those printed labels back. Labels and pairings come only from the evidence;
// any difference in count, order or amount, or more than one candidate run,
// leaves the title unchanged so the fact check still rejects it.
export function labelBareSizePrices(title,evidence) {
  if(typeof title!=='string' || typeof evidence!=='string') return title;
  const P=String.raw`\$\s*(?:\d+(?:\.\d{2})?|\.\d{2})`,SEP=String.raw`\s*[|/•,]\s*`;
  const cents=p=>Math.round(Number(p.replace(/[$\s]/g,''))*100);
  const bare=[...title.matchAll(new RegExp(`${P}(?:${SEP}${P})+`,'g'))];
  if(bare.length!==1) return title;
  const amounts=[...bare[0][0].matchAll(new RegExp(P,'g'))].map(m=>cents(m[0]));
  const pair=String.raw`([A-Za-z][A-Za-z-]*)\s+(${P})`;
  const runs=[...evidence.matchAll(new RegExp(`${pair}(?:${SEP}${pair})+`,'g'))].map(run=>
    [...run[0].matchAll(new RegExp(pair,'g'))].map(m=>({label:m[1],price:m[2].replace(/\s/g,'')})));
  const matches=runs.filter(run=>run.length===amounts.length && run.every((p,i)=>cents(p.price)===amounts[i]));
  if(matches.length!==1) return title;
  return title.replace(bare[0][0],matches[0].map(p=>`${p.label} ${p.price}`).join(' | '));
}

// Mexican Night titles deliberately gather separately printed size/price lines
// (prompt rule), so order can legitimately differ, and a poster may print the
// same amounts twice (unlabelled beside the dish, labelled on a size line).
// Require: the identical multiset of words; the identical SET of price amounts
// (none dropped or invented); and every label-to-price pairing in the item
// printed in the evidence (no swapped size prices). "+" before an add-on price
// is notation, not a word.
export function sameMenuItemFacts(title,description,evidence) {
  const isPrice=t=>/^price\d+c$/.test(t);
  const tokens=s=>factKey(s.replace(/\+\s*(?=\$)/g,'')).split(' ').filter(Boolean);
  const source=tokens(evidence);
  const words=list=>JSON.stringify(list.filter(t=>!isPrice(t)).sort());
  const amounts=list=>JSON.stringify([...new Set(list.filter(isPrice))].sort());
  const pairs=list=>new Set(list.flatMap((t,i)=>isPrice(t)?[`${list[i-1]??''}:${t}`]:[]));
  const printed=pairs(source);
  const matches=item=>words(item)===words(source) && amounts(item)===amounts(source) && [...pairs(item)].every(p=>printed.has(p));
  return matches(tokens(`${title}\n${description??''}`))
    || matches(tokens(`${labelBareSizePrices(title,evidence)}\n${description??''}`));
}

// Recover a printed overall weekly range without binding an old undated poster
// to whichever week happens to be current when a later cron executes.
// A printed range as M/D-M/D, from "10/12-10/16" or "OCT 12-16" forms.
export function printedWeeklyRanges(text) {
  const t=String(text??'').replace(/[–—]/g,'-');
  const slash=t.matchAll(/\b(\d{1,2})\/(\d{1,2})\s*-\s*(\d{1,2})\/(\d{1,2})\b/g);
  const names=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const named=t.matchAll(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})\s*-\s*(\d{1,2})\b/gi);
  return [...new Set([
    ...Array.from(slash, m => `${+m[1]}/${+m[2]}-${+m[3]}/${+m[4]}`),
    ...Array.from(named, m => {
      const month=names.indexOf(m[1].slice(0,3).toLowerCase())+1;
      return `${month}/${+m[2]}-${month}/${+m[3]}`;
    }),
  ])];
}
export function normalizeWeeklyRange(value) {
  const given=value.date_range?.trim()||null;
  const [printed=null]=printedWeeklyRanges(value.poster_evidence);
  // The model may copy the printed form ("OCT 12-16") instead of M/D-M/D. The
  // same range in another format is not a conflict; a different range is.
  const range=given?(printedWeeklyRanges(given)[0]??given):null;
  if(range && printed && range!==printed) throw Error('Conflicting printed weekly date range');
  return {...value,date_range:range??printed};
}
