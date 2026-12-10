import {describe,expect,it,vi} from 'vitest';
import {handleBranchLocationLookup} from '../src/modules/admin/branch-location-lookup';
import {branchCoordinates,formatCoordinates,validateBranch,emptyBranch} from '../src/modules/knowledge/questionnaire';

describe('branch coordinates in the dashboard',()=>{
  it('reads typed coordinates and Google Maps links that contain them',()=>{
    expect(branchCoordinates(' 30.0893, 31.3279 ')).toEqual({latitude:30.0893,longitude:31.3279});
    expect(branchCoordinates('https://maps.google.com/?q=30.008213,31.526344')).toEqual({latitude:30.008213,longitude:31.526344});
    expect(branchCoordinates('https://www.google.com/maps/place/X/@30.1,31.1,17z/data=!3m1!8m2!3d30.0893161!4d31.3279017')).toEqual({latitude:30.0893161,longitude:31.3279017});
    for(const text of ['','30.08','north 30, east 31','95, 31','https://www.google.com/maps/place/X/data=!4m2!3m1!1s0x1:0x2'])expect(branchCoordinates(text)).toBeNull();
    expect(formatCoordinates('30.1','31.2')).toBe('30.1, 31.2');expect(formatCoordinates('','')).toBe('');
  });
  it('explains how to enter an unreadable location when saving',()=>{
    expect(()=>validateBranch({...emptyBranch(),name:'Korba',latitude:'30.08 31.32',longitude:''},false)).toThrow('two numbers');
    expect(()=>validateBranch({...emptyBranch(),name:'Korba',latitude:'30.0893',longitude:'31.3279'},false)).not.toThrow();
  });
});

describe('reading a branch location from its link',()=>{
  const call=(body:unknown,token:string|null='good')=>{
    const pin=vi.fn(async(url:string)=>url.includes('pinned')?{latitude:30.1,longitude:31.3}:null);
    const response=handleBranchLocationLookup(new Request('https://example.test/api/dashboard/branch-location',{method:'POST',headers:token?{authorization:`Bearer ${token}`}:{},body:JSON.stringify(body)}),
      {authenticate:async t=>t==='good'?'user':null,pin});
    return {response,pin};
  };
  it('requires a signed-in user before fetching anything',async()=>{
    for(const token of [null,'forged']){const {response,pin}=call({url:'https://maps.app.goo.gl/pinned'},token);expect((await response).status).toBe(401);expect(pin).not.toHaveBeenCalled();}
  });
  it('returns the exact location, or says the link has none',async()=>{
    expect(await (await call({url:'https://maps.app.goo.gl/pinned'}).response).json()).toEqual({found:true,latitude:30.1,longitude:31.3});
    expect(await (await call({url:'https://maps.app.goo.gl/place-only'}).response).json()).toEqual({found:false});
    expect((await call({url:''}).response).status).toBe(400);
  });
});
