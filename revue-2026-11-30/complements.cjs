'use strict';
const fs=require('node:fs'), E=require('../evidence-core.js'), D=require('../discovery-core.js');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const index=read('kinara-evidence-index.json');
const succinct=t=>({id:t.id,title:t.name,sponsor:t.sponsor,status:t.status,phases:t.phases,updated:t.updated,url:'https://clinicaltrials.gov/study/'+t.id});
async function main(){
 const out={}, review='revue-2026-11-30/';
 for(const [key,entry] of Object.entries(index.entries)){
  if(!entry.coverage?.clinical?.trials)continue;
  const record=read(entry.path);
  out[key]={status:'dossier documentaire',trials:record.trials.filter(t=>t.registryRetrieved).map(succinct)};
 }
 for(const row of read(review+'cotations-complementaires.json')){
  if(out[row.key])continue;
  let token='',pages=0;
  const trials=new Map(),name=D.sponsorName(row.name);
  try{
   if(name.length<4)throw Error('Nom trop court pour une attribution automatique');
   do{
    await new Promise(resolve=>setTimeout(resolve,400));
    const params=new URLSearchParams({'query.spons':name,fields:'NCTId,BriefTitle,LeadSponsorName,Phase,OverallStatus,LastUpdatePostDate,StudyType',pageSize:'100',sort:'LastUpdatePostDate:desc'});
    if(token)params.set('pageToken',token);
    const url='https://clinicaltrials.gov/api/v2/studies?'+params;
    let res=await fetch(url,{signal:AbortSignal.timeout(20000)});
    if(res.status===429||res.status===503){
     await new Promise(resolve=>setTimeout(resolve,5000));
     res=await fetch(url,{signal:AbortSignal.timeout(20000)});
    }
    if(!res.ok)throw Error('ClinicalTrials.gov HTTP '+res.status);
    const page=await res.json();
    if(!Array.isArray(page.studies))throw Error('Réponse registre invalide');
    for(const study of page.studies){
     const p=study.protocolSection,id=p.identificationModule.nctId,sponsor=p.sponsorCollaboratorsModule?.leadSponsor?.name;
     if(!sponsor||E.legal(sponsor)!==E.legal(row.name)||p.designModule?.studyType!=='INTERVENTIONAL')continue;
     trials.set(id,{id,title:p.identificationModule.briefTitle,sponsor,status:p.statusModule.overallStatus,phases:p.designModule?.phases||[],updated:p.statusModule.lastUpdatePostDateStruct?.date,url:'https://clinicaltrials.gov/study/'+id});
    }
    token=page.nextPageToken||'';pages++;
   }while(token&&pages<3);
   out[row.key]={status:token?'recherche plafonnée':trials.size?'registre confirmé':'aucun rapprochement par nom de promoteur',trials:[...trials.values()]};
  }catch(e){out[row.key]={status:'erreur de collecte',error:e.message,trials:[...trials.values()]};}
 }
 fs.writeFileSync(review+'protocoles-catalogue.json',JSON.stringify(out)+'\n');
 console.log(Object.keys(out).length+' dossiers ou recherches.');
}
main().catch(e=>{console.error(e);process.exitCode=1});