import {randomUUID} from 'node:crypto';
import {delegate,verifiedProbe,reviewAnswer} from '../worker.mjs';
import {coverageAnswer,coverageProbeFixture,logProbeFixture,sampleProbeFixture,probeNames} from '../probe-fixture.mjs';

export async function runProbe(onlyRoute,name,seed,beforeChatRequest) {
  const fixtures = {coverage:coverageProbeFixture, log:logProbeFixture, sample:sampleProbeFixture};
  const fixture = Object.hasOwn(fixtures, name) ? fixtures[name](seed) : null;
  const probe = fixture ? {check:probeNames[name],fixtureSeed:seed ?? null} : null;
  const code = fixture?.code ?? randomUUID();
  const task = fixture?.task ?? 'Read the terminal capture and return the verification code exactly.';
  const terminalOutput = fixture?.terminalOutput ?? 'Worker verification code: '+code;
  const result = await delegate({task,terminalOutput,nativeFallback:false,onlyRoute},{beforeChatRequest});
  const verified = verifiedProbe(result,code) && (!fixture || result.answer.trim() === code);
  const review=result.status==='completed'
    ? await reviewAnswer({delegationId:result.delegationId,turn:1,verdict:verified?'accepted':'incorrect'},probe)
    : null;
  return {...result,...(probe ? {probe,checkInput:terminalOutput} : {}),
    ...(fixture?.requestIds ? {coverageAnswer:coverageAnswer(fixture,result.answer)} : {}),...(onlyRoute?{onlyRoute}:{}),verified,review};
}
