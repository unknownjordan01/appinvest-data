'use strict';
const fs = require('node:fs');
const E = require('../evidence-core.js');
const D = require('../discovery-core.js');
const S = require('../discovery-snapshot.js');
const {saveRecord} = require('../collect_evidence.cjs');
const read = path => JSON.parse(fs.readFileSync(path, 'utf8'));
const write = (path, value) => fs.writeFileSync(path, JSON.stringify(value) + '\n');
const market = read('discovery-data.json');
const index = read('kinara-evidence-index.json');
const log = [];
const changed = new Set();
const reviewDate = '2026-11-30';
let lastQuery = 0;
async function query(name, token, retry = true) {
  const delay = Math.max(0, lastQuery + 350 - Date.now());
  if (delay) await new Promise(resolve => setTimeout(resolve, delay));
  lastQuery = Date.now();
  const params = new URLSearchParams({'query.spons':name, pageSize:'25', sort:'LastUpdatePostDate:desc'});
  if (token) params.set('pageToken',token);
  const response = await fetch('https://clinicaltrials.gov/api/v2/studies?' + params, {signal:AbortSignal.timeout(20000)});
  if ((response.status === 429 || response.status === 503) && retry) {
    const wait = Number(response.headers.get('retry-after')) || 4;
    await new Promise(resolve => setTimeout(resolve, Math.min(60, Math.max(1, wait)) * 1000));
    return query(name, token, false);
  }
  if (!response.ok) throw Error('ClinicalTrials.gov HTTP ' + response.status);
  const result = await response.json();
  if (!Array.isArray(result.studies)) throw Error('Réponse registre invalide');
  return result;
}
async function check(row) {
  const entry = index.entries[row.key];
  const detail = market.details[row.key];
  if (entry?.coverage.clinical.trials || detail?.clinical?.trials.length) return;
  const item = {key:row.key, studies:[], status:'à vérifier'};
  log.push(item);
  const current = entry ? read(entry.path) : E.empty(row);
  const now = new Date().toISOString();
  let token = '', pages = 0;
  const matches = [];
  do {
    const part = await query(D.sponsorName(row.name),token);
    for (const study of part.studies) {
      const protocol = study.protocolSection;
      const sponsor = protocol?.sponsorCollaboratorsModule?.leadSponsor?.name;
      if (!sponsor || E.legal(sponsor) !== E.legal(row.name)) continue;
      const id = protocol.identificationModule.nctId;
      if (matches.some(s => s.protocolSection.identificationModule.nctId === id)) continue;
      matches.push(study);
    }
    token = part.nextPageToken || '';
    pages++;
  } while (token && pages < 3);
  item.truncated = !!token;
  if (!matches.length) {item.status = token ? 'recherche partielle sans rapprochement' : 'aucun rapprochement par nom du promoteur'; return;}
  const raw = {studies:matches, nextPageToken:token};
  const record = E.parseTrials(raw,row,current,now);
  record.coverage = E.coverage(record);
  record.availability = E.availability(record);
  saveRecord(record,index);
  changed.add(index.entries[row.key].path);
  item.studies = record.trials.filter(t=>t.registryRetrieved).map(t=>({id:t.id,status:t.status}));
  item.status = 'registre confirmé';
  const clinical = D.parseClinical(raw,row,now);
  if (clinical.trials.length) market.details[row.key] = S.mergeDetail(detail,{key:row.key,checkedAt:now,errors:detail?.errors||[],clinical});
}
async function main() {
  if (new Date().toISOString().slice(0,10) !== reviewDate) throw Error('La revue datée doit être exécutée le 30 novembre UTC.');
  const rows = [...market.rows].sort((a,b) => Number(b.key === 'US:UNCY') - Number(a.key === 'US:UNCY'));
  for (const row of rows) {
    try {await check(row);} catch(e) {const entry = log.at(-1); if(entry?.key === row.key){entry.status = 'erreur';entry.error = e.message;} else throw e;}
  }
  const now = new Date().toISOString();
  if(changed.size) {
    index.generatedAt = now;
    index.issuerIndex = {};
    for (const [key, entry] of Object.entries(index.entries)) {
      const id = entry.issuer.id;
      const group = index.issuerIndex[id] ||= {issuerId:id,cik:entry.issuer.cik,recordKeys:[],listingKeys:[]};
      group.recordKeys.push(key);group.listingKeys = [...new Set([...group.listingKeys,...(entry.listingKeys||[key])])];
    }
    write('kinara-evidence-index.json',index);
    market.generatedAt = now;
    S.validateSnapshot(market);
    write('discovery-data.json',market);
  }
  fs.mkdirSync('revue-sortie', {recursive:true});
  write('revue-sortie/registre.json',log);
  write('revue-sortie/bilan.json',{reviewDate,catalogue:rows.length,recherches:log.length,avecEssais:changed.size,erreurs:log.filter(r=>r.status==='erreur').length});
  if(changed.size) {
    for(const path of ['discovery-data.json','kinara-evidence-index.json',...changed]) {
      fs.mkdirSync('revue-sortie/'+require('node:path').dirname(path),{recursive:true});
      fs.copyFileSync(path,'revue-sortie/'+path);
    }
  }
  console.log(fs.readFileSync('revue-sortie/bilan.json','utf8'));
}
main().catch(e=>{console.error(e);process.exitCode=1});
