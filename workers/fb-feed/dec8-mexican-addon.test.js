// December 8, 2026 Mexican Night: a dish's own priced add-on
// ("Add nacho cheese or salsa +$1.50" under "Chips & Salsa or Chips & Cheese $4.00")
// was published without its price beside the similar general add-on
// ("Add Nacho Cheese $1.50"), and staff got an "unconfirmed entries" alert.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mergeMexicanMenu} from './mexican-menu.js';
import {mexicanNightExtractionPrompt,extractionPrompt,buildReliableExtractionRequest} from './extraction.js';
import {validateExtraction} from './worker.js';

const NOV10=JSON.parse(readFileSync(new URL('../../tests/fixtures/nov10-mexican-night.json',import.meta.url),'utf8'));
const clean=menu=>({...menu,groups:menu.groups.map(g=>({...g,items:g.items.map(i=>({...i,uncertainties:[]}))}))});

// The production recurring template rows (price-free by contract).
const BASE=[
  {label:'Mexican Night Favorites',items:[{title:'Nacho Deluxe',description:'Meat, Lettuce, Onion, Tomato, Black Olives & Nacho Cheese Over Chips.'},
    {title:'Chips & Salsa or Chips & Cheese',description:'Add Nacho Cheese or Salsa'}]},
  {label:'Substitutions & Add-ons',items:[{title:'Substitute Chicken',description:''},{title:'Add Nacho Cheese',description:''},
    {title:'Substitute Queso',description:''},{title:'Substitute Shredded Cheese For Nacho Cheese',description:''}]}];
const GENERAL=[{title:'Substitute chicken $1.50',description:''},{title:'Add Nacho Cheese $1.50',description:''},
  {title:'Substitute Queso 50c',description:''},{title:'Substitute Shredded Cheese for Nacho Cheese 50c',description:''}];
const chips=(description='')=>({label:'Entrees',items:[{title:'Chips & Salsa or Chips & Cheese ... $4.00',description}]});
const find=(groups,prefix)=>groups.flatMap(g=>g.items).filter(i=>i.title.startsWith(prefix));

test('December 8: the existing merge keeps the poster’s own placement and text; history never moves or prices an entry',()=>{
  // Dish add-on printed under the dish: the poster's description and price win.
  assert.deepEqual(find(mergeMexicanMenu([chips('Add nacho cheese or salsa +$2.00'),{label:'Substitutions & Add-ons',items:GENERAL}],BASE),'Chips'),
    [{title:'Chips & Salsa or Chips & Cheese ... $4.00',description:'Add nacho cheese or salsa +$2.00'}]);
  // Printed in the general list: it stays general and the stored dish line is dropped.
  const general=mergeMexicanMenu([chips(),{label:'Substitutions & Add-ons',items:[{title:'Add nacho cheese or salsa +$1.50',description:''}]}],BASE);
  assert.equal(find(general,'Chips')[0].description,'');
  assert.deepEqual(find(general,'Add nacho cheese or salsa'),[{title:'Add nacho cheese or salsa +$1.50',description:''}]);
  // Not printed at all: the stored line stays without a price (the unconfirmed-entry alert reports it).
  assert.equal(find(mergeMexicanMenu([chips(),{label:'Substitutions & Add-ons',items:GENERAL}],BASE),'Chips')[0].description,'Add Nacho Cheese or Salsa');
  // The similar general add-on is a different identity and is never merged with it.
  assert.deepEqual(find(mergeMexicanMenu([chips(),{label:'Substitutions & Add-ons',items:GENERAL}],BASE),'Add Nacho Cheese'),[{title:'Add Nacho Cheese $1.50',description:''}]);
});

test('December 8: duplicate add-on identities stop the merge in any order, with conflicting or identical prices',()=>{
  for(const prices of [['$1.50','$2.50'],['$2.50','$1.50'],['$1.50','$1.50']])
    assert.throws(()=>mergeMexicanMenu([chips(),{label:'Substitutions & Add-ons',items:prices.map(p=>({title:`Add nacho cheese or salsa +${p}`,description:''}))}],BASE),
      /^Error: Duplicate Mexican Night item$/);
  // The production signature: no association option exists.
  assert.equal(mergeMexicanMenu.length,2);
});

test('December 8: every Mexican Night prompt keeps a dish add-on with its dish and its printed price',()=>{
  const shapeRepair=buildReliableExtractionRequest('Mexican Night','data:image/png;base64,AA==',{shape:'mexican-night',first:true})?.messages?.[1]?.content?.[0]?.text;
  for(const prompt of [mexicanNightExtractionPrompt(''),extractionPrompt(''),shapeRepair].filter(Boolean)) {
    assert.match(prompt,/printed directly under or beside one specific item/);
    assert.match(prompt,/with its printed price \(including any "\+"\) as its own line of that item's description/);
    assert.match(prompt,/do not omit it or combine it with a general add-on because the wording is similar/);
    assert.match(prompt,/group labeled exactly "Substitutions & Add-ons"/);
    assert.doesNotMatch(prompt,/[Nn]acho [Cc]heese or [Ss]alsa/); // no poster-specific text
  }
});

test('December 8: a reading with the dish add-on in its description validates; a missing, uncertain or contradicted price does not',()=>{
  const ctx={today:'2026-12-08',weekday:2};
  const withAddOn=()=>{const m=clean(NOV10);const item=m.groups[1].items[2];
    Object.assign(item,{description:'Add nacho cheese or salsa +$1.50',evidence:'Chips & Salsa or Chips & Cheese ... $4.00  Add nacho cheese or salsa +$1.50'});return m;};
  const ok=validateExtraction(JSON.stringify(withAddOn()),true,ctx);
  assert.equal(ok.validationResult,'ok',ok.validationReason);
  const candidate=JSON.parse(ok.candidateJson);
  assert.equal(candidate.groups.flatMap(g=>g.items).find(i=>i.title.startsWith('Chips')).description,'Add nacho cheese or salsa +$1.50');
  // The printed general add-on remains its own entry with its own price.
  assert.ok(candidate.groups.flatMap(g=>g.items).some(i=>i.title==='Add Nacho Cheese $1.50'));
  // Description claims a price the evidence does not print.
  const invented=withAddOn();invented.groups[1].items[2].evidence='Chips & Salsa or Chips & Cheese ... $4.00  Add nacho cheese or salsa';
  assert.match(validateExtraction(JSON.stringify(invented),true,ctx).validationReason,/^Mexican Night item facts differ from original evidence: "Chips/);
  // A different printed amount.
  const wrong=withAddOn();wrong.groups[1].items[2].description='Add nacho cheese or salsa +$1.00';
  assert.match(validateExtraction(JSON.stringify(wrong),true,ctx).validationReason,/^Mexican Night item facts differ/);
  // An unreadable add-on price stays a review item.
  const unsure=withAddOn();unsure.groups[1].items[2].uncertainties=['add-on price partly unreadable'];
  assert.match(validateExtraction(JSON.stringify(unsure),true,ctx).validationReason,/^Uncertain Mexican Night item: "Chips/);
});

// ---- Actual December 8 production evidence (tests/fixtures/dec8-mexican-night.json) ----
const DEC8=JSON.parse(readFileSync(new URL('../../tests/fixtures/dec8-mexican-night.json',import.meta.url),'utf8'));
const CTX={today:'2026-12-08',weekday:2};
// Every entry and price printed on the December 8 poster (image hash 865c2f5267fb0de5),
// checked by eye against the downloaded poster.
const POSTER_DISHES=[['2 Soft Shell ... $7.75'],['Enchilada ... $9.25'],['Burrito ... $10.25'],['Nacho Deluxe ... $9.75'],
  ['Chimichanga ... $12.25'],['Taco Salad ... Large $9.00 | Small $8.50 | Mini $6.00'],['Chips & Salsa or Chips & Cheese ... $4.00']];
const POSTER_GENERAL=['Substitute chicken $1.50','Add Nacho Cheese $1.50','Substitute Queso 50c','Substitute Shredded Cheese for Nacho Cheese 50c'];
const items=reading=>reading.groups.flatMap(g=>g.items.map(i=>({...i,group:g.label})));

test('December 8 evidence: attempt 0 read the dish add-on but gave title-only evidence for every dish, so it is held',()=>{
  const chips=items(DEC8.attempt0).find(i=>i.title.startsWith('Chips'));
  assert.equal(chips.description,'Add nacho cheese or salsa +$1.50');
  assert.equal(chips.evidence,'Chips & Salsa or Chips & Cheese ... $4.00');
  const result=validateExtraction(JSON.stringify(DEC8.attempt0),true,CTX);
  assert.equal(result.validationResult,'rejected');assert.equal(result.repairShape,'mexican-night');
  assert.equal(result.validationReason,'Mexican Night item facts differ from original evidence: "2 Soft Shell ... $7.75"');
});

test('December 8 evidence: the published reading has every poster price right but dropped the dish add-on',()=>{
  const result=validateExtraction(JSON.stringify(DEC8.attempt1),true,CTX);
  assert.equal(result.validationResult,'ok',result.validationReason);
  const candidate=JSON.parse(result.candidateJson),all=items(candidate);
  for(const [title] of POSTER_DISHES) assert.ok(all.some(i=>i.title===title),title);
  assert.deepEqual(all.filter(i=>/add-ons/i.test(i.group)).map(i=>i.title),POSTER_GENERAL);
  // The omission: Chips has no description, and the add-on appears nowhere else.
  assert.equal(all.find(i=>i.title.startsWith('Chips')).description,'');
  assert.ok(!all.some(i=>/or salsa/i.test(`${i.title} ${i.description}`)));
  // The general add-on was read correctly and separately: no conflict in the reading.
  assert.equal(all.filter(i=>/^add nacho cheese/i.test(i.title)).length,1);
});

test('December 8 evidence: the repair for that rejection completes evidence instead of deleting printed add-ons',()=>{
  const reason=validateExtraction(JSON.stringify(DEC8.attempt0),true,CTX).validationReason;
  const repair=buildReliableExtractionRequest('','data:image/png;base64,AA==',{reason,shape:'mexican-night'}).messages[1].content[0].text;
  assert.ok(repair.includes(JSON.stringify(reason)));
  assert.match(repair,/copying the missing printed text into the evidence; never delete printed text or a printed price from the item/);
  assert.match(repair,/keep only ingredients and that item's own add-on lines in the description/);
  assert.doesNotMatch(repair,/keep only ingredients in the description/);
  // The weekly repair (December 7 corrections) is unchanged by this rule.
  const weekly=buildReliableExtractionRequest('','data:image/png;base64,AA==',{reason:'x',shape:'weekly-lunch'}).messages[1].content[0].text;
  assert.doesNotMatch(weekly,/never delete printed text or a printed price/);
});

test('December 8 evidence: the reading the corrected prompts require validates with the add-on under Chips',()=>{
  // Attempt 1's actual evidence for every entry, with Chips read as printed.
  const fixed=structuredClone(DEC8.attempt1);
  Object.assign(fixed.groups.flatMap(g=>g.items).find(i=>i.title.startsWith('Chips')),
    {description:'Add nacho cheese or salsa +$1.50',evidence:'Chips & Salsa or Chips & Cheese ... $4.00 Add nacho cheese or salsa +$1.50'});
  const result=validateExtraction(JSON.stringify(fixed),true,CTX);
  assert.equal(result.validationResult,'ok',result.validationReason);
  const all=items(JSON.parse(result.candidateJson));
  assert.equal(all.find(i=>i.title.startsWith('Chips')).description,'Add nacho cheese or salsa +$1.50');
  assert.deepEqual(all.filter(i=>/add-ons/i.test(i.group)).map(i=>i.title),POSTER_GENERAL);
});
