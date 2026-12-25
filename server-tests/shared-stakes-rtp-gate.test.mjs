import test from'node:test';import assert from'node:assert/strict';import{readFile}from'node:fs/promises';import{fileURLToPath}from'node:url';
import{stakeInputs,provenInputs,sourceDigest,validateSharedStakeProof as validateStakeProof}from'../scripts/game-math/rtp-gate.mjs';
import{prepareManualStakeChecks}from'../scripts/game-math/manual-stakes.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),registry=JSON.parse(await readFile(new URL('../scripts/game-math/rtp-policy.json',import.meta.url),'utf8'));
test('all registered shared-stake games qualify every denomination and every declared paid-round choice',async()=>{
 assert(Object.keys(registry.stakePolicies).length>0);
 await prepareManualStakeChecks(Object.entries(registry.stakePolicies).filter(([,policy])=>policy.manualStakeRange).map(([game,policy])=>({game,policy})));
 for(const game of Object.keys(registry.stakePolicies)){
  const inputs=await stakeInputs(root,game),proof=JSON.parse(await readFile(new URL('../'+inputs.policy.proof,import.meta.url),'utf8'));Object.assign(inputs,await provenInputs(root,game,inputs,proof));
  assert.deepEqual(inputs.policy.stakes,[10,20,50,100,200,500,1000,2000,5000]);assert(validateStakeProof(game,inputs,proof));
  if(proof.evidence?.reference){const ref=proof.evidence.reference;assert.equal(ref.sha256,sourceDigest(await readFile(new URL('../'+ref.path,import.meta.url))),'Reference model fingerprints must be independent of checkout line endings');}
  for(const edit of [p=>p.results[0].stakeUnits=1,p=>p.precisionLaw.stopping='',p=>p.walletEvidence.clientVerified=false,p=>p.replay.coverage.pop()]){
   const bad=structuredClone(proof);edit(bad);assert.throws(()=>validateStakeProof(game,inputs,bad),game);
  }
  const changed=structuredClone(inputs);changed.sourceHashes['server/demoExpansion.ts']='0'.repeat(64);assert.throws(()=>validateStakeProof(game,changed,proof));
 }
});
